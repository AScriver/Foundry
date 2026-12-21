import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { runProjectCommand } from './codex.mjs';

const execute = promisify(execFile);
const MiB = 1024 * 1024;
const maxFiles = 10_000;
const maxBytes = 64 * MiB;
const maxPatch = 2 * MiB;
const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

// Resolve the executable before switching to a project-controlled working directory.
const gitPath = (process.env.PATH || '')
  .split(path.delimiter)
  .filter((entry) => path.isAbsolute(entry))
  .map((entry) => path.join(entry, process.platform === 'win32' ? 'git.exe' : 'git'))
  .find((entry) => existsSync(entry));
const baseEnv = Object.fromEntries(
  ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG']
    .filter((key) => process.env[key])
    .map((key) => [key, process.env[key]]),
);
const gitEnv = {
  ...baseEnv,
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'none',
  GIT_NO_REPLACE_OBJECTS: '1',
};

async function command(file, args, cwd, signal, { env, input, limit = MiB, binary = false } = {}) {
  signal?.throwIfAborted();
  const task = execute(file, args, {
    cwd,
    env,
    signal,
    windowsHide: true,
    timeout: 30_000,
    killSignal: 'SIGKILL',
    encoding: 'buffer',
    maxBuffer: limit,
  });
  task.child.stdin?.on('error', () => {}); // Early child exits surface via the exit status.
  task.child.stdin?.end(input);
  try {
    const { stdout } = await task;
    return binary ? stdout : decode(stdout);
  } catch (err) {
    signal?.throwIfAborted();
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error('Output exceeds the ' + limit / MiB + ' MiB limit. Try a smaller change.');
    }
    if (err.killed) throw new Error('Command stopped after 30 seconds.');
    if (err.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')
      throw new Error('Git paths and text changes must use UTF-8.');
    const detail = [err.stderr?.toString().trim(), !binary && err.stdout?.toString().trim()]
      .filter(Boolean)
      .join('\n');
    throw new Error(detail ? detail.slice(-3500) : err.message);
  }
}

function git(cwd, signal, index) {
  if (!gitPath) throw new Error('Install Git and restart Foundry to run a factory.');
  const env = index ? { ...gitEnv, GIT_INDEX_FILE: index } : gitEnv;
  return (args, options) =>
    command(gitPath, ['-c', 'core.fsmonitor=false', ...args], cwd, signal, { env, ...options });
}

function checkLimits(files, bytes) {
  if (files > maxFiles || bytes > maxBytes)
    throw new Error('Choose a smaller project (10,000 files, 64 MiB maximum).');
}

function checkName(name) {
  if (
    name
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /^[.]git$/i.test(part) ||
          /[<>:"\\|?*\x00-\x1f]|[ .]$/.test(part) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
      )
  )
    throw new Error('Unsupported project path: ' + name);
}

export const workspaceLimits = { files: maxFiles, bytes: maxBytes, patch: maxPatch };

async function sourceRoot(source, signal) {
  if (!path.isAbsolute(source) || /^[\\/]{2}/.test(source))
    throw new Error('Use an absolute local Git repository path.');
  const root = await realpath(source);
  if (/^[\\/]{2}/.test(root)) throw new Error('Select a local repository, not a network share.');
  const read = git(root, signal);
  const top = (await read(['rev-parse', '--show-toplevel'])).trim();
  if (!top || path.relative(await realpath(top), root)) throw new Error('Select the root of the Git repository.');
  return root;
}

async function revisionOf(root, ref, signal) {
  if (!ref) ref = 'HEAD';
  if (
    typeof ref !== 'string' ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_./+#-]{0,255}$/.test(ref) ||
    ref.includes('..') ||
    ref.includes('//')
  )
    throw new Error('Use a local branch, tag or commit ID.');
  const result = await git(
    root,
    signal,
  )(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).catch((error) => {
    signal?.throwIfAborted();
    throw new Error('Cannot resolve ' + ref + ' to a local commit. ' + error.message);
  });
  return result.trim();
}

export async function resolveSource(source, ref = 'HEAD', signal) {
  signal?.throwIfAborted();
  return source ? revisionOf(await sourceRoot(source, signal), ref, signal) : 'starter-v1';
}

// Unlike HEAD, this stays stable across normal commits but changes when a
// different clone takes over the same directory. Never send it to a worker.
export async function checkoutIdentity(source) {
  const root = await realpath(source);
  const { dev, ino, birthtimeNs } = await lstat(path.join(root, '.git'), { bigint: true });
  return createHash('sha256').update([root, dev, ino, birthtimeNs].join('\0')).digest('hex');
}

// The linked checkout may be on a different branch or have untracked files.
export async function committedTests({ source, ref }) {
  const revision = await resolveSource(source, ref);
  const listing = await git(source)(['ls-tree', '-rz', revision, '--', 'test'], { limit: 4 * MiB });
  return listing.split('\0').filter((row) => /^100(?:644|755) blob /.test(row))
    .map((row) => row.slice(row.indexOf('\t') + 1)).filter((name) => name.endsWith('.test.mjs'));
}

export function requireOutsideSource(root, target) {
  const relative = path.relative(root, target);
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    throw new Error('Keep run directories outside the source project.');
  }
}

// Resolve existing parent junctions too: a new run directory may not exist yet.
async function futurePath(dir) {
  if (existsSync(dir)) return realpath(dir);
  if (path.dirname(dir) === dir) throw new Error('Run directory is unavailable.');
  return path.join(await futurePath(path.dirname(dir)), path.basename(dir));
}

// Transfer only the selected commit's blobs. No history, checkout hooks, working
// tree changes, remotes, Git configuration or credentials are cloned.
async function snapshot(root, revision, signal) {
  const read = git(root, signal);
  const listing = await read(['ls-tree', '-rlz', '--full-tree', revision], { limit: 4 * MiB });
  const paths = new Set();
  const ids = new Set();
  let bytes = 0,
    index = '';
  for (const row of listing.split('\0').filter(Boolean)) {
    const entry = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(row);
    if (!entry)
      throw new Error(
        'Snapshots require regular files only. Links, submodules and missing blobs are unsupported.',
      );
    const [, mode, oid, size, name] = entry;
    checkName(name);
    const key = name.toLowerCase();
    if (paths.has(key)) throw new Error('Project paths differ only by case: ' + name);
    paths.add(key);
    bytes += Number(size);
    checkLimits(paths.size, bytes);
    ids.add(oid);
    index += mode + ' ' + oid + '\t' + name + '\0';
  }
  const pack = await read(['pack-objects', '--stdout', '--quiet', '--window=0', '--no-reuse-delta'], {
    input: Array.from(ids, (id) => id + '\n').join(''),
    limit: maxBytes + 2 * MiB,
    binary: true,
  });
  return { index, pack };
}

/** Make a fresh, local run checkout. The supplied run directory belongs to Foundry. */
export async function prepareWorkspace(runDir, source = '', signal, ref = 'HEAD', expectedRevision) {
  signal?.throwIfAborted();
  if (!path.isAbsolute(runDir)) throw new Error('Run directory must be absolute.');
  const root = source ? await sourceRoot(source, signal) : null;
  if (root) requireOutsideSource(root, await futurePath(path.resolve(runDir)));
  const revision = root ? await revisionOf(root, ref, signal) : 'starter-v1';
  if (expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== revision)
    throw new Error('Source revision changed since preflight. Scan again or select the original commit.');
  const checkout = root ? await checkoutIdentity(root) : undefined;
  const project = root ? await snapshot(root, revision, signal) : null;
  const cwd = path.join(runDir, 'workspace');
  const repo = path.join(runDir, 'repository');
  await mkdir(runDir, { recursive: true });
  if (existsSync(repo)) throw new Error('Run directory already in use.');
  await mkdir(cwd);
  const run = git(cwd, signal);
  const format = revision.length === 64 ? 'sha256' : 'sha1';
  await run(['init', '--quiet', '--template=', '--object-format=' + format, '--separate-git-dir=' + repo]);
  await run(['config', 'core.autocrlf', 'false']);
  if (project) {
    await run(['index-pack', '--stdin'], { input: project.pack });
    await run(['update-index', '-z', '--index-info'], { input: project.index });
    await run(['checkout-index', '--all']);
  } else {
    for (const name of ['shipping.mjs', 'shipping.test.mjs']) {
      await copyFile(new URL('../example/' + name, import.meta.url), path.join(cwd, name));
    }
    await run(['add', '--all']);
  }
  // This commit exists only in the fresh run repository. Retain the original
  // comparison point even if an agent stages or commits its own changes.
  await run([
    '-c',
    'user.name=Foundry',
    '-c',
    'user.email=local@foundry.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Run baseline',
  ]);
  const baseline = (await run(['rev-parse', 'HEAD'])).trim();
  await writeFile(path.join(runDir, 'baseline'), baseline, { flag: 'wx' });
  await writeFile(path.join(runDir, 'revision'), revision, { flag: 'wx' });
  return { cwd, revision, checkout };
}

export async function inspectWorkspace(cwd, signal) {
  const files = [];
  let size = 0;
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted();
      const file = path.join(dir, entry.name);
      if (dir === cwd && entry.name === '.git' && entry.isFile()) continue;
      checkName(entry.name);
      if (entry.isDirectory()) {
        await visit(file);
      } else {
        const stat = await lstat(file);
        if (!stat.isFile() || stat.nlink > 1) throw new Error('Unexpected link or special file: ' + entry.name);
        size += stat.size;
        files.push(path.relative(cwd, file).split(path.sep).join('/'));
        checkLimits(files.length, size);
      }
    }
  }
  await visit(cwd);
  return { files, size };
}

// A private, short-lived index includes new, non-ignored files without touching
// the agent's index, including when checks run concurrently with each other.
async function withDiff(cwd, signal, action) {
  await inspectWorkspace(cwd, signal);
  const dir = path.dirname(cwd);
  const index = path.join(dir, 'index-' + randomUUID());
  const run = git(cwd, signal, index);
  const source = ['--git-dir=' + path.join(dir, 'repository'), '--work-tree=' + cwd];
  const base = await readFile(path.join(dir, 'baseline'), 'utf8');
  const diff = (...flags) =>
    run([...source, 'diff', '--cached', '--no-ext-diff', '--no-textconv', ...flags, base, '--'], {
      limit: maxPatch,
    });
  try {
    await run([...source, 'read-tree', base]);
    await run([...source, 'add', '--all', '--', '.']);
    return await action(diff);
  } finally {
    await rm(index, { force: true });
    await rm(index + '.lock', { force: true });
  }
}

export async function changedPaths(cwd, signal) {
  // Include deletions and both sides of renames. A JS file renamed to .md
  // must never cause compilation and tests to be skipped.
  const names = await withDiff(cwd, signal, (diff) => diff('--name-only', '--no-renames', '-z'));
  return names.split('\0').filter(Boolean);
}

export async function createPatch(cwd, signal) {
  return withDiff(cwd, signal, (diff) => diff('--binary'));
}

// The holdout is supplied over stdin, outside the writer's editable checkout.
const scenario = [
  "import assert from 'node:assert/strict';",
  "import { shippingCents } from './shipping.mjs';",
  'for (const amount of [0, 1, 4999, 5000, 5001, 12000, Number.MAX_SAFE_INTEGER]) {',
  '  const rate = amount < 5000 ? 500 : 0;',
  "  assert.equal(shippingCents(amount), rate, 'Standard shipping at ' + amount + ' cents');",
  "  assert.equal(shippingCents(amount, false), rate, 'Explicit standard at ' + amount + ' cents');",
  "  assert.equal(shippingCents(amount, true), 1500, 'Express shipping at ' + amount + ' cents');",
  '}',
  "for (const amount of [-1, 1.5, '5000', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {",
  '  assert.throws(() => shippingCents(amount), RangeError);',
  '}',
  "console.log('Shipping scenarios passed');",
].join('\n');

function setupError(message) {
  return Object.assign(new Error(message), { repairable: false });
}

// A repair should target code, not a missing runtime, denied permission or a
// test discovery problem. Keep the command's original diagnostic for operators.
function classifyCheckError(error) {
  if (typeof error.repairable === 'boolean' || error.name === 'AbortError') return error;
  const setup = [
    /ERR_ACCESS_DENIED|EACCES|EPERM|read-only file system|permission denied|access is denied|not permitted/i,
    /Codex sandbox|sandbox (?:failed|error)|\.exe was not found|not recognized as|timed out|after 30 seconds/i,
    /requires? Codex|Codex CLI not found|No module named|ModuleNotFoundError|Cannot find package|Cannot find module '[^./\\]/i,
    /NETSDK\d+|NuGet.*failed|unable to load the service index|exceeds the .*limit|Unsupported project path/i,
    /unexpected link|smaller project|not a git repository|fatal: |install git|^Git paths and text changes/i,
  ];
  return Object.assign(error, { repairable: !setup.some((pattern) => pattern.test(error.message)) });
}

export async function verifyProjectCommand(cwd, argv, signal, run = runProjectCommand) {
  try {
    const report = await run(cwd, argv, signal);
    if (argv[0] === 'node' && argv.includes('--test')) {
      // Both Node's default and TAP reporters can exit 0 when every test
      // was skipped. Only use the final recognized summary, not test output.
      const summaries = report.matchAll(/^([#ℹ]) tests \d+\r?\n\1 suites \d+\r?\n\1 pass (\d+)\r?$/gm);
      if ([...summaries].at(-1)?.[2] === '0')
        throw setupError('No passing Node tests. Check discovery, filters and skipped tests.\n' + report);
    }
    if (argv[0] === 'python' && argv.some((arg, i) => arg === '-m' && argv[i + 1] === 'unittest')) {
      // Older Python versions return success for an empty discovery result.
      const total = Number(/^Ran (\d+) tests?\b/m.exec(report)?.[1]);
      const skipped = Number(/skipped=(\d+)/.exec(report)?.[1] || 0);
      if (!total || skipped >= total)
        throw setupError('No runnable Python tests confirmed. Check unittest discovery (-s, -p).\n' + report);
    }
    if (
      argv.includes('test') &&
      /No test is available|Total tests:\s*0\b|No tests (?:found|were run)/i.test(report)
    )
      throw setupError('The selected command found no tests.\n' + report);
    return report;
  } catch (error) {
    if (/\bRan 0 tests\b|\bno tests ran\b/i.test(error.message))
      throw setupError('No tests discovered. Check the test directory and pattern.\n' + error.message);
    throw classifyCheckError(error);
  }
}

export async function runCheck(cwd, check, signal, argv) {
  try {
    if (check === 'command') {
      await inspectWorkspace(cwd, signal);
      return await verifyProjectCommand(cwd, argv, signal);
    }
    return await builtInCheck(cwd, check, signal);
  } catch (error) {
    throw classifyCheckError(error);
  }
}

/** Node permissions reduce accidental access, not a sandbox for untrusted code. */
async function builtInCheck(cwd, check, signal) {
  const node = (args, input) =>
    command(
      process.execPath,
      ['--permission', '--allow-fs-read=' + cwd, '--max-old-space-size=256', ...args],
      cwd,
      signal,
      { input, env: { ...baseEnv, NO_COLOR: '1' } },
    );
  switch (check) {
    case 'scenario': {
      await inspectWorkspace(cwd, signal);
      const output = await node(['--input-type=module', '-'], scenario);
      if (!output.includes('Shipping scenarios passed')) throw new Error('Shipping checks did not complete.');
      return 'Shipping scenarios passed: 21 rate checks and 6 invalid inputs.';
    }
    case 'tests': {
      await inspectWorkspace(cwd, signal);
      const output = await node(['--test-isolation=none', '--test-reporter=tap', '--test']);
      const count = Number(/^# pass (\d+)/m.exec(output)?.[1]);
      if (!count) throw setupError('No passing Node tests found in this workspace.');
      return count + ' Node test(s) passed.\n' + output.slice(-3000);
    }
    case 'changes':
      return withDiff(cwd, signal, async (diff) => {
        if (!(await diff('--binary'))) throw new Error('No changes to hand off.');
        await diff('--check');
        return 'Patch is non-empty and passed git diff --check.' + (await diff('--shortstat'));
      });
    case 'syntax': {
      const names = await withDiff(cwd, signal, (diff) => diff('--name-only', '-z', '--diff-filter=ACMRT'));
      const files = names.split('\0').filter((name) => /\.[cm]?js$/i.test(name));
      if (!files.length) return 'Skipped: no changed JavaScript files to check.';
      if (files.length > 100) throw setupError('Syntax check supports up to 100 changed JavaScript files.');
      for (const name of files) await node(['--check', path.join(cwd, name)]);
      return 'Syntax passed for ' + files.length + ' changed JavaScript file(s).';
    }
    default:
      throw setupError('Unknown workspace check: ' + check);
  }
}
