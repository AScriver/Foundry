import { existsSync } from 'node:fs';
import { mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { allNodes, checks, programs, validateProjectOptions } from '../shared/blueprint.mjs';
import { verificationPlan } from '../shared/verification.mjs';
import { verifyProject } from './verification.mjs';
import { runRuntime } from './runtime-checks.mjs';
import { isSelfProject } from './self-project.mjs';
import {
  inspectWorkspace,
  prepareWorkspace,
  requireOutsideSource,
  runCheck,
  workspaceLimits,
} from './workspace.mjs';

// No probing project tools with --version here. Even a version command can
// load project configuration. Report only the local executable lookup.
function tool(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name;
  const dirs = (process.env.PATH || '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  const found = dirs.find((dir) => existsSync(path.join(dir, exe)));
  const alias = name === 'python' && /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(found || '');
  return { name, available: !!found && !alias, version: name === 'node' ? process.version : '' };
}

const dependencyFiles = [
  ['Node', /^package\.json$/i, /^(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i],
  ['Python', /^(?:pyproject\.toml|requirements.*\.txt|Pipfile|setup\.py|setup\.cfg)$/i, /^(?:Pipfile|poetry|uv|pdm)\.lock$/i],
  ['.NET', /^(?:.+\.(?:cs|fs|vb)proj|Directory\.Packages\.props|packages\.config)$/i, /^packages\.lock\.json$/i],
  ['Go', /^go\.(mod|work)$/, null, /^go\.(work\.)?sum$/],
  ['Rust', /^Cargo\.toml$/, /^Cargo\.lock$/],
  ['Java', /^(?:pom\.xml|build\.gradle(?:\.kts)?|libs\.versions\.toml)$/, /^(?:buildscript-)?gradle\.lockfile$/],
];

function inventory(files) {
  const result = { manifests: 0, lockfiles: 0, checksums: 0, entries: [], overflow: 0, declared: null };
  for (const file of files) {
    const name = path.posix.basename(file);
    for (const [ecosystem, manifest, lock, checksum] of dependencyFiles) {
      const kind = manifest.test(name) ? 'manifest' : lock?.test(name) ? 'lockfile'
        : checksum?.test(name) ? 'checksum' : null;
      if (!kind) continue;
      result[kind + 's']++;
      if (result.entries.length < 32 && file.length <= 512)
        result.entries.push({ ecosystem, kind, file });
      else result.overflow++;
      break;
    }
  }
  return result;
}

function declarations(text) {
  const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
  try {
    const pkg = JSON.parse(text);
    if (!record(pkg)) return null;
    const counts = {};
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const group = Object.hasOwn(pkg, section) ? pkg[section] : {};
      if (!record(group) || Object.values(group).some(value => typeof value !== 'string')) return null;
      counts[section] = Object.keys(group).length;
    }
    return counts;
  } catch {
    return null;
  }
}

async function sample(cwd, name, dependencies) {
  const file = await open(path.join(cwd, name), 'r');
  try {
    const limit = 64 * 1024;
    const data = Buffer.alloc(limit + (dependencies ? 1 : 0));
    const { bytesRead } = await file.read(data);
    const text = data.toString('utf8', 0, Math.min(limit, bytesRead));
    if (dependencies && bytesRead <= limit) dependencies.declared = declarations(text);
    return text;
  } finally {
    await file.close();
  }
}

function detect(files) {
  const has = (pattern) => files.some((file) => pattern.test(file));
  const stacks = [];
  const runtimes = new Set(['git', 'node']);
  for (const [name, program, pattern] of [
    ['JavaScript', 'node', /\.(?:[cm]?js|jsx)$|(?:^|\/)package\.json$/i],
    ['TypeScript', 'node', /\.(?:[cm]?ts|tsx)$|(?:^|\/)tsconfig\.json$/i],
    ['Python', 'python', /\.py$|(?:^|\/)(?:pyproject\.toml|requirements[^/]*\.txt|Pipfile)$/i],
    ['.NET', 'dotnet', /\.(?:cs|fs|vb|[cf]sproj|vbproj|slnx?)$/i],
    ['Go', 'go', /\.go$|(?:^|\/)go\.mod$/i],
    ['Rust', 'cargo', /\.rs$|(?:^|\/)Cargo\.toml$/i],
    ['Java', 'java', /\.java$|(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/i],
    ['C/C++', null, /\.(?:c|cc|cpp|hpp|h)$|(?:^|\/)CMakeLists\.txt$/i],
  ]) {
    if (!has(pattern)) continue;
    stacks.push(name);
    if (program) runtimes.add(program);
  }
  if (!stacks.length) stacks.push(has(/\.(md|rst|txt)$/i) ? 'Documentation' : 'Other');
  return { stacks, runtimes, has };
}

async function profile(cwd, files, has, warnings, dependencies) {
  const js = has(/\.[cm]?js$/i);
  const nodeSuites = files.filter((name) =>
    /(?:^|\/)(?:test(?:[-.][^/]*)?|[^/]+[.-]test|test\/.+)\.[cm]?[jt]s$/i.test(name),
  );
  const pythonSuites = files.filter((name) => /(?:^|\/)(?:test[^/]*|[^/]+_test)\.py$/i.test(name));
  let node = nodeSuites.length > 0;
  if (files.includes('package.json')) {
    const manifest = await sample(cwd, 'package.json', dependencies);
    if (/"(?:dev|peer|optional)?dependencies"\s*:\s*\{\s*"/i.test(manifest))
      warnings.push(
        'Dependencies are not installed in the snapshot. Only committed files and local tools are available.',
      );
    if (node && /"test"\s*:\s*"[^"]*\b(?:jest|vitest|mocha|playwright|ava)\b/i.test(manifest)) {
      const tests = await Promise.all(nodeSuites.slice(0, 5).map((name) => sample(cwd, name)));
      if (!tests.some((text) => text.includes('node:test'))) {
        node = false;
        warnings.push(
          'The package test script appears to use an external runner. Node tests do not invoke npm scripts.',
        );
      }
    }
  }
  let python;
  if (pythonSuites.length) {
    const tests = await Promise.all(pythonSuites.slice(0, 5).map((name) => sample(cwd, name)));
    const pytest =
      !tests.some((text) => /\bunittest\b/.test(text)) &&
      (has(/(?:^|\/)pytest\.ini$/i) || tests.some((text) => /\b(?:import|from) pytest\b/.test(text)));
    if (pytest) {
      python = ['python', '-B', '-m', 'pytest', '-p', 'no:cacheprovider'];
      warnings.push('pytest must already be available to the selected Python interpreter.');
    } else {
      python = ['python', '-B', '-m', 'unittest', 'discover'];
      const dirs = new Set(pythonSuites.map((name) => path.posix.dirname(name)));
      if (dirs.size === 1 && !dirs.has('.')) python.push('-s', [...dirs][0]);
      if (pythonSuites.every((name) => name.endsWith('_test.py'))) python.push('-p', '*_test.py');
      if (dirs.size > 1)
        warnings.push(
          'Python tests span multiple directories. Confirm discovery coverage with a baseline run.',
        );
    }
  }
  // A solution inventory uses the installed SDK without restoring or building.
  // Do not advertise it as a substitute for compilation or tests.
  const solutions = files.filter((name) => /\.slnx?$/i.test(name));
  const solution = solutions.length === 1 ? ['dotnet', 'sln', './' + solutions[0], 'list'] : undefined;
  return { js, node, command: python || solution, has };
}

function wrongStack(argv, has) {
  if (!Array.isArray(argv)) return false;
  if (argv[0] === 'python' && argv.includes('-m') && (argv.includes('unittest') || argv.includes('pytest')))
    return !has(/\.py$/i);
  if (argv[0] === 'node' && argv.includes('--test')) return !has(/\.[cm]?[jt]s$/i);
  if (argv[0] === 'dotnet' && argv[1] === 'sln' && argv.at(-1) === 'list') return !has(/\.slnx?$/i);
  return false;
}

function checkProfile(nodes, report, detected, source, verification) {
  const { js, node, command, has } = detected;
  const applicable = (n) => n.checks.filter((id) => id !== 'command' || !wrongStack(n.argv, has));
  const selected = new Set(nodes.flatMap(applicable));
  const recommended = ['changes'];
  if (js) recommended.push('syntax');
  // Host restore happens in a different copy. Do not add a duplicate Node suite
  // to the read-only checkout, or confuse solution inventory with .NET tests.
  if (node && verification?.kind !== 'node') recommended.push('tests');
  if (command && command[0] !== verification?.kind) recommended.push('command');
  if (!source) recommended.push('scenario');
  report.suggested = { checks: recommended, argv: recommended.includes('command') ? command : undefined };
  const incompatible = new Set();
  function block(id, message) {
    incompatible.add(id);
    if (selected.has(id)) report.errors.push(message);
  }
  if (!js) block('syntax', 'JavaScript syntax needs JS, MJS or CJS source files.');
  if (!node) block('tests', 'No compatible Node test files detected. Replace the Node tests check.');
  if (source) block('scenario', 'Shipping scenarios apply only to the bundled example.');
  const existingCommand = selected.has('command');
  for (const [index, n] of nodes.entries()) {
    const effective = applicable(n);
    const next = effective.filter((id) => !incompatible.has(id));
    if (index === 0 && !existingCommand) {
      for (const id of recommended) {
        if (!selected.has(id) && id !== 'changes') next.push(id);
      }
    }
    if (!next.length) next.push('changes');
    if (next.join() !== n.checks.join())
      report.updates.push({
        id: n.id,
        name: n.name,
        checks: next,
        argv: next.includes('command') ? (effective.includes('command') ? n.argv : command) : undefined,
      });
  }
}

function inspectCommand(argv, has, report) {
  if (
    !Array.isArray(argv) ||
    !programs.includes(argv[0]) ||
    argv.length > 33 ||
    argv.some((arg) => typeof arg !== 'string' || !arg.length || arg.length > 500 || arg.includes('\0'))
  ) {
    report.errors.push('Choose a supported project command with valid arguments.');
    return;
  }
  const [program, action] = argv;
  if (process.platform !== 'win32') report.errors.push('Project commands require the Windows Codex sandbox.');
  if (wrongStack(argv, has))
    report.errors.push(
      'No matching source files for ' + program + ' verification. Replace the project command.',
    );
  if (program === 'dotnet' && ['test', 'build', 'publish', 'run'].includes(action)) {
    if (!has(/\.(?:[cf]sproj|vbproj|slnx?)$/i)) report.errors.push('No .NET project or solution detected.');
    else if (!argv.includes('--no-build') || !has(/(?:^|\/)bin\/.+\.dll$/i))
      report.errors.push(
        'A .NET build needs writable outputs. Use a check against committed binaries or an external build.',
      );
  }
}

function emptyReport() {
  return {
    ok: false,
    errors: [],
    warnings: [],
    stacks: [],
    revision: '',
    tools: [],
    updates: [],
    limits: workspaceLimits,
    baseline: { status: 'not-run', results: [] },
    baselineChecks: [],
  };
}

/** Static checks only. Also called by the live scheduler, before the first agent. */
export async function preflightWorkspace(cwd, factory, signal) {
  signal?.throwIfAborted();
  const report = emptyReport();
  const { files, size } = await inspectWorkspace(cwd, signal);
  const { stacks, runtimes, has } = detect(files);
  report.revision = await readFile(path.join(path.dirname(cwd), 'revision'), 'utf8');
  Object.assign(report, { stacks, files: files.length, bytes: size });
  report.inventory = inventory(files);
  const detected = await profile(cwd, files, has, report.warnings, report.inventory);
  const graph = allNodes(factory);
  const nodes = graph.filter((n) => n.type === 'check');
  if (
    !nodes.length &&
    !graph.some((n) => n.type === 'scenario') &&
    graph.some((n) => n.type === 'output' && n.patch)
  )
    report.warnings.push('No verification node. Add a check to validate the work before delivery.');
  checkProfile(nodes, report, detected, factory.source, factory.verification);
  if (stacks.includes('Python') && detected.command?.[0] !== 'python')
    report.warnings.push('No Python tests detected. Add a project command when a test suite is available.');
  const verification = factory.verification;
  report.scope = factory.scope || [];
  if (verification) {
    const required = [verification.project, verification.tests].filter(Boolean);
    for (const target of required)
      if (!files.includes(target)) report.errors.push('Selected project file is missing from this snapshot: ' + target);
    runtimes.add(verification.kind);
    report.baselineChecks.push({ node: 'Trusted project verification', check: 'profile',
      plan: verificationPlan(verification) });
  }
  if (stacks.includes('.NET') && verification?.kind !== 'dotnet')
    report.warnings.push(
      'No restore or build runs automatically. .NET test/build usually needs writable bin and obj directories.',
    );
  if (detected.command?.[0] === 'dotnet' && (verification?.kind !== 'dotnet' ||
      nodes.some(n => n.checks.includes('command') && n.argv?.[1] === 'sln')))
    report.warnings.push(
      'The solution list checks project structure only. It does not compile or execute tests.',
    );
  if (stacks.some((stack) => ['Go', 'Rust', 'Java', 'C/C++'].includes(stack)))
    report.warnings.push(
      'No automatic build profile. Use a read-only project command or verify builds separately.',
    );
  if (has(/(?:^|\/)(?:requirements[^/]*\.txt|Pipfile|pyproject\.toml)$/i))
    report.warnings.push(
      'Python uses the server’s interpreter. No virtual environment or packages are installed.',
    );
  for (const n of nodes) {
    for (const id of n.checks) {
      if (!Object.hasOwn(checks, id)) report.errors.push('Unknown check in ' + n.name + '.');
      if (id === 'command') {
        inspectCommand(n.argv, has, report);
        if (!programs.includes(n.argv?.[0])) continue;
        runtimes.add(n.argv[0]);
      }
      // Diff, changed-file syntax and the starter holdout target the new behavior.
      if (id === 'tests' || id === 'command')
        report.baselineChecks.push({
          nodeId: n.id,
          node: n.name,
          check: id,
          argv: id === 'command' ? n.argv : undefined,
        });
    }
  }
  if (nodes.length && !report.baselineChecks.length)
    report.warnings.push(
      'No test suite or project command selected. Patch and syntax checks do not verify behavior.',
    );
  report.tools = [...runtimes].map(tool);
  for (const runtime of report.tools) {
    if (runtime.available) continue;
    const required = runtime.name === verification?.kind ||
      nodes.some((n) => n.checks.includes('command') && n.argv?.[0] === runtime.name);
    (required ? report.errors : report.warnings).push(runtime.name + ' not found on the server’s PATH.');
  }
  signal?.throwIfAborted();
  report.ok = !report.errors.length;
  return report;
}

async function runBaseline(cwd, report, signal, profile, trustHost) {
  const { baseline, baselineChecks } = report;
  baseline.status = 'skipped';
  if (!report.ok || !baselineChecks.length) return;
  if (profile && trustHost !== true)
    throw new Error('Review the project commands and confirm trusted host verification.');
  for (const item of baselineChecks) {
    signal?.throwIfAborted();
    try {
      if (item.check === 'profile') {
        const verified = await verifyProject(cwd, profile, signal, {
          runtime: profile.runtime ? (dir, env, s) => runRuntime(dir, env, s, profile, {}) : undefined
        });
        if (!verified.ok || !(verified.tests > 0)) throw new Error('No passing project tests.');
        baseline.projectVerification = { ...verified, passed: true, sourceRevision: report.revision };
        baseline.results.push({ ...item, ok: true, output: verified.output, tests: verified.tests });
        continue;
      }
      const output = await runCheck(cwd, item.check, signal, item.argv);
      baseline.results.push({ ...item, ok: true, output });
    } catch (error) {
      signal?.throwIfAborted();
      const setup = error.repairable === false;
      baseline.results.push({ ...item, ok: false, setup, output: error.message });
      if (setup) report.errors.push(item.node + ': fix the baseline environment before starting.');
      else report.warnings.push(item.node + ': a test already fails on this commit.');
    }
  }
  baseline.status = baseline.results.every((item) => item.ok) ? 'passed' : 'failed';
  report.ok = !report.errors.length;
}

/** Scan a disposable checkout, never a developer's working tree. */
export async function preflight(factory, { baseline = false, signal, expectedRevision, installation, runRoot, trustHost = false, repairMemory, agents } = {}) {
  signal?.throwIfAborted();
  const root = await realpath(tmpdir());
  let dir;
  try {
    validateProjectOptions(factory);
    if (factory.verification && baseline && !expectedRevision)
      throw new Error('Scan and confirm the source revision before running a trusted baseline.');
    if (factory.source) {
      if (!path.isAbsolute(factory.source) || /^[\\/]{2}/.test(factory.source))
        throw new Error('Use an absolute local Git repository path.');
      const source = await realpath(factory.source);
      requireOutsideSource(source, root);
      if (runRoot) requireOutsideSource(source, await realpath(runRoot));
    }
    if (factory.fullVerification && !await isSelfProject({ installation, source: factory.source }))
      throw new Error('Full verification requires a linked worktree of this Foundry installation.');
    dir = await mkdtemp(path.join(root, 'foundry-preflight-'));
    const { cwd, checkout, revision } = await prepareWorkspace(dir, factory.source, signal, factory.ref, expectedRevision, factory.scope);
    const report = await preflightWorkspace(cwd, factory, signal);
    if (report.ok && repairMemory) report.repairMemory = repairMemory.snapshot({ factory, agents, checkout, sourceRevision: revision });
    if (baseline === true) await runBaseline(cwd, report, signal, factory.verification, trustHost);
    return report;
  } catch (error) {
    signal?.throwIfAborted();
    return { ...emptyReport(), errors: [error.message] };
  } finally {
    if (dir) {
      const target = await realpath(dir);
      if (target !== dir || path.dirname(target) !== root)
        throw new Error('Temporary directory moved; cleanup stopped.');
      await rm(target, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
