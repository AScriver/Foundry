import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { verificationSteps } from '../shared/verification.mjs';
import { createPatch, inspectWorkspace, prepareWorkspace, requireOutsideSource, workspaceLimits } from './workspace.mjs';

const windows = process.platform === 'win32';
const paths = (process.env.PATH || '').split(delimiter).filter(isAbsolute);
const executable = name => paths.map(dir => join(dir, windows ? name + '.exe' : name)).find(existsSync);
const git = executable('git');
export const dotnetPath = executable('dotnet');
const bin = dirname(process.execPath);
const npm = [join(bin, 'node_modules/npm/bin/npm-cli.js'), join(bin, '../lib/node_modules/npm/bin/npm-cli.js')]
  .find(existsSync);

class VerificationError extends Error {
  constructor(message, repairable = false) {
    super(message);
    this.repairable = repairable;
  }
}

async function environment(root) {
  const home = join(root, 'home'), temp = join(root, 'temp'), data = join(root, 'data');
  const env = {
    PATH: [bin, ...paths].join(delimiter), HOME: home, USERPROFILE: home, TEMP: temp, TMP: temp, TMPDIR: temp,
    APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'), FOUNDRY_TEST_DATA: data,
    DOTNET_CLI_HOME: home, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', MSBUILDDISABLENODEREUSE: '1',
    DOTNET_ENVIRONMENT: 'Testing', ASPNETCORE_ENVIRONMENT: 'Testing', NUGET_PACKAGES: join(home, 'packages'),
    NPM_CONFIG_CACHE: join(home, 'npm-cache'), NPM_CONFIG_USERCONFIG: join(home, '.npmrc'),
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: 'none',
  };
  for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)'])
    if (process.env[key]) env[key] = process.env[key];
  for (const dir of [home, temp, data, env.APPDATA, env.LOCALAPPDATA]) await mkdir(dir);
  return env;
}

// A fresh writable checkout isolates build products. This is trusted host execution,
// not a sandbox. Do not pass application output to models or retain it in history.
function run(file, args, cwd, env, signal, label, input, capture = false) {
  signal.throwIfAborted();
  if (!file) throw new VerificationError(label + ': tool not installed. Check PATH and restart Foundry.');
  return new Promise((resolve, reject) => {
    let tail = '';
    const child = spawn(file, args, {
      cwd, env, shell: false, windowsHide: true, detached: !windows,
      stdio: [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'ignore', 'ignore'],
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
    child.stdout?.setEncoding('utf8').on('data', chunk => { tail = (tail + chunk).slice(-4096); });
    const stop = () => {
      child.stdout?.destroy();
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (windows) {
        execFile(join(env.SystemRoot, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, timeout: 5000, env }, error => { if (error) child.kill('SIGKILL'); });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', () => reject(new VerificationError(label + ': process could not start.')));
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted || code !== 0)
        reject(new VerificationError(label + ' failed. Run the displayed command in a trusted checkout for details.',
          ['node --test', 'dotnet test', 'dotnet build', 'npm run'].includes(label)));
      else resolve(tail);
    });
  });
}

// Node treats an empty test file as a successful process. Count only the
// individual file summaries emitted by node:test, excluding that fallback.
export default async function* reporter(stream) {
  let tests = 0, skipped = 0;
  for await (const { type, data } of stream) {
    if (type !== 'test:summary' || !data.file) continue;
    tests += data.counts.passed;
    skipped += data.counts.skipped + data.counts.todo;
  }
  yield JSON.stringify({ tests, skipped });
}

export async function dotnetResults(dir) {
  const invalid = new VerificationError('Expected nonempty .NET test results in VSTest TRX format.');
  if (!(await lstat(dir)).isDirectory()) throw invalid;
  const files = (await readdir(dir)).filter(file => file.endsWith('.trx'));
  if (!files.length || files.length > 64) throw invalid;
  let tests = 0, skipped = 0, size = 0;
  for (const file of files) {
    const path = join(dir, file);
    const stat = await lstat(path);
    size += stat.size;
    if (!stat.isFile() || stat.nlink !== 1 || size > 64 * 1024 * 1024) throw invalid;
    const xml = await readFile(path, 'utf8');
    const summary = xml.match(/<ResultSummary\b[^>]*outcome="Completed"[^>]*>\s*<Counters\b([^>]*)\/>/g);
    if (!/<TestRun\b/.test(xml) || summary?.length !== 1 || !/<\/ResultSummary>\s*<\/TestRun>\s*$/.test(xml)) throw invalid;
    const counters = Object.fromEntries([...summary[0].matchAll(/ (\w+)="(\d+)"/g)].map(m => [m[1], Number(m[2])]));
    const { passed, executed, total, failed } = counters;
    if (![passed, executed, total].every(Number.isSafeInteger) || !passed || executed !== passed ||
        failed !== 0 || total < passed) throw invalid;
    tests += passed;
    skipped += total - executed;
  }
  return { tests, skipped };
}

async function copySources(cwd, dest, profile, signal) {
  const { files } = await inspectWorkspace(cwd, signal);
  const projects = new Set(files.filter(f => /\.(?:cs|fs|vb)proj$/i.test(f)).map(f => f.slice(0, f.lastIndexOf('/') + 1)));
  const names = new Set(files);
  if (!names.has(profile.project) || (profile.kind === 'dotnet' && !names.has(profile.tests)))
    throw new VerificationError('Project or test target missing. Check the committed paths and selected scope.');
  const dirs = new Set();
  for (const file of files) {
    signal.throwIfAborted();
    if (/(^|\/)node_modules\//i.test(file)) continue;
    const generated = file.match(/^(.*\/)?(?:obj|bin)\//i);
    if (generated && projects.has(generated[1] || '')) continue;
    const target = join(dest, file);
    const dir = dirname(target);
    if (!dirs.has(dir)) {
      await mkdir(dir, { recursive: true });
      dirs.add(dir);
    }
    await copyFile(join(cwd, file), target);
  }
}

async function verify(cwd, root, env, profile, signal, runtime) {
  const dir = join(root, 'project');
  const steps = verificationSteps(profile);
  if (profile.runtime && typeof runtime !== 'function') throw new VerificationError('Runtime verifier unavailable.');
  await copySources(cwd, dir, profile, signal);
  let counts;
  for (const [tool, ...args] of steps) {
    const label = tool + ' ' + args[0];
    if (tool === 'dotnet') {
      const results = join(root, 'reports');
      if (args[0] === 'test') {
        await mkdir(results);
        args.push('--results-directory', results);
      }
      await run(dotnetPath, args, dir, env, signal, label);
      if (args[0] === 'test') counts = await dotnetResults(results);
    } else {
      const packageDir = dirname(join(dir, profile.project));
      if (tool === 'npm') {
        if (!npm) throw new VerificationError('npm CLI is missing from the Node.js installation.');
        await run(process.execPath, [npm, ...args], packageDir, env, signal, label);
      } else {
        const text = await run(process.execPath, [...args, '--test-reporter=' + import.meta.url],
          packageDir, env, signal, label, null, true);
        counts = JSON.parse(text);
      }
    }
  }
  if (!Number.isSafeInteger(counts?.tests) || counts.tests < 1 ||
      !Number.isSafeInteger(counts.skipped) || counts.skipped < 0)
    throw new VerificationError('No passing behavioral tests. Check test discovery and skipped tests.');
  const result = { ok: true, tests: counts.tests, skipped: counts.skipped, built: profile.build, restored: profile.restore };
  result.output = [profile.restore && 'Restore passed', profile.build && 'Build passed',
    counts.tests + (counts.tests === 1 ? ' test passed' : ' tests passed'),
    counts.skipped + ' skipped or pending'].filter(Boolean).join(' · ');
  if (profile.runtime) {
    signal.throwIfAborted();
    try {
      result.runtime = await runtime(dir, env, signal);
    } catch (error) {
      // The installed runtime verifier returns sanitized feedback only.
      throw new VerificationError(error.message, error.repairable !== false);
    }
    if (result.runtime?.ok !== true) throw new VerificationError('Runtime checks did not pass.');
  }
  return result;
}

async function temporary(source, signal, action) {
  const start = Date.now();
  const deadline = AbortSignal.timeout(300000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const parent = await realpath(tmpdir());
  requireOutsideSource(await realpath(source), parent);
  cancel.throwIfAborted();
  const root = await mkdtemp(join(parent, 'foundry-project-'));
  try {
    const result = await action(root, await environment(root), cancel);
    cancel.throwIfAborted();
    return { ...result, durationMs: Date.now() - start };
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Project verification cancelled.', 'AbortError');
    if (deadline.aborted) throw new VerificationError('Project verification timed out after five minutes.');
    if (error instanceof VerificationError) throw error;
    throw new VerificationError('Could not reproduce and verify the selected source. Check scope, links and project files.');
  } finally {
    const actual = await realpath(root).catch(() => '');
    if (actual !== root || dirname(actual) !== parent) throw new VerificationError('Verification folder moved; cleanup stopped.');
    await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {
      throw new VerificationError('Could not clean up the temporary verification workspace.');
    });
  }
}

// Baselines receive a pristine snapshot from preflight.
export function verifyProject(cwd, profile, signal, options = {}) {
  return temporary(cwd, signal, (root, env, cancel) => verify(cwd, root, env, profile, cancel, options.runtime));
}

// A candidate is reconstructed from immutable inputs, never from worker files.
export async function verifyCandidate({ source, sourceRevision, patch, scope, profile, signal, runtime }) {
  if (!source || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sourceRevision) ||
    typeof patch !== 'string' || !patch || Buffer.byteLength(patch) > workspaceLimits.patch)
    throw new VerificationError('Verification requires the reviewed patch and pinned source commit.');
  return temporary(source, signal, async (root, env, cancel) => {
    const { cwd } = await prepareWorkspace(join(root, 'input'), source, cancel, sourceRevision, sourceRevision, scope);
    await run(git, ['apply', '--whitespace=error-all', '-'], cwd, env, cancel, 'Reviewed patch', patch);
    if ((await createPatch(cwd, cancel, scope)) !== patch) throw new VerificationError('The reproduced patch does not match review.');
    const result = await verify(cwd, root, env, profile, cancel, runtime);
    return { ...result, sourceRevision, patchId: createHash('sha256').update(patch).digest('hex') };
  });
}
