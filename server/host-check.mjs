import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, lstat, mkdtemp, readFile, realpath, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { createPatch, prepareWorkspace, requireOutsideSource, workspaceLimits } from './workspace.mjs';

const execute = promisify(execFile);
const windows = process.platform === 'win32';
const paths = process.env.PATH.split(delimiter).filter(isAbsolute);
const gitPath = paths.map((p) => join(p, windows ? 'git.exe' : 'git')).find(existsSync);
const env = { PATH: paths.join(delimiter), NO_COLOR: '1' };
for (const key of [
  'SystemRoot', 'SystemDrive', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
]) if (process.env[key]) env[key] = process.env[key];
const gitEnv = {
  ...env,
  GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'none',
  GIT_NO_REPLACE_OBJECTS: '1',
};
const hash = (data) => createHash('sha256').update(data).digest('hex');
const read = async (file) => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');

async function git(cwd, args, signal, patch) {
  const task = execute(gitPath, ['-c', 'core.fsmonitor=false', ...args], {
    cwd, signal, windowsHide: true, env: gitEnv, timeout: 30000,
  });
  task.child.stdin.on('error', () => {});
  task.child.stdin.end(patch);
  return (await task).stdout.trim();
}

async function common(root, signal) {
  const [top, dir] = (await git(root, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], signal)).split(/\r?\n/);
  if (!dir || relative(root, await realpath(top))) throw Error();
  return realpath(dir);
}

// Use the installed npm tree as trusted input. Check its lock metadata and
// package versions, not just the candidate's declared dependency ranges.
async function dependencies(installation, cwd, lock, signal) {
  const modules = join(installation, 'node_modules');
  const target = join(cwd, 'node_modules');
  if (existsSync(target) || !(await lstat(modules)).isDirectory()) throw Error();
  const installed = JSON.parse(await read(join(modules, '.package-lock.json'))).packages;
  for (const [name, expected] of Object.entries(lock.packages)) {
    if (name && !expected.optional && !Object.hasOwn(installed, name)) throw Error();
  }
  for (const [name, actual] of Object.entries(installed)) {
    const expected = lock.packages[name];
    if (!expected || expected.version !== actual.version || expected.integrity !== actual.integrity) throw Error();
    if (JSON.parse(await read(join(installation, name, 'package.json'))).version !== actual.version) throw Error();
  }
  await cp(modules, target, {
    recursive: true, force: false, errorOnExist: true,
    filter: async (file) => {
      signal.throwIfAborted();
      const stat = await lstat(file);
      if (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1)) throw Error();
      return true;
    },
  });
}

// Never expose the test process's stdout/stderr. Keep only a bounded tail
// for the TAP footer, and wait for the process tree before cleanup.
function node(cwd, args, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...env, FOUNDRY_TEST_SANDBOX: '1' },
      windowsHide: true, shell: false, detached: !windows, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (windows) {
        execFile(join(env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, timeout: 5000, env }, (err) => { if (err) child.kill('SIGKILL'); });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output = (output + chunk).slice(-4096); });
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted || code !== 0) reject(Error());
      else resolve(output.replaceAll('\r\n', '\n'));
    });
  });
}

// Only the installed server supplies installation. Caller must have asked
// the operator to trust this exact patch for unsandboxed local execution.
export async function verifyFoundry({ installation, source, sourceRevision, patch, signal }) {
  const started = Date.now();
  const deadline = AbortSignal.timeout(180000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let temp, root;
  let reason = 'Select this Foundry installation or its linked worktree and a pinned source commit.';
  try {
    cancel.throwIfAborted();
    if (!isAbsolute(installation) || !isAbsolute(source) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sourceRevision)) throw Error();
    installation = await realpath(installation);
    source = await realpath(source);
    if (relative(await common(installation, cancel), await common(source, cancel))) throw Error();
    const manifest = JSON.parse(await read(join(installation, 'package.json')));
    if (manifest.name !== 'foundry-local' || manifest.scripts?.build !== 'node build.mjs' ||
        manifest.scripts?.test !== 'node --test test/*.test.mjs') throw Error();
    reason = 'Could not reproduce the exact reviewed patch from the pinned source.';
    if (typeof patch !== 'string' || !patch || Buffer.byteLength(patch) > workspaceLimits.patch) throw Error();
    root = await realpath(tmpdir());
    requireOutsideSource(installation, root);
    requireOutsideSource(source, root);
    temp = await mkdtemp(join(root, 'foundry-verify-'));
    const { cwd } = await prepareWorkspace(temp, source, cancel, sourceRevision, sourceRevision);
    await git(cwd, ['apply', '--whitespace=error-all', '-'], cancel, patch);
    if (await createPatch(cwd, cancel) !== patch) throw Error();

    reason = 'Build script or dependency manifests differ from the trusted installation.';
    for (const name of ['build.mjs', 'package.json', 'package-lock.json']) {
      if (await read(join(installation, name)) !== await read(join(cwd, name))) throw Error();
    }
    reason = 'Use matching installed dependencies with no linked files or candidate node_modules.';
    await dependencies(installation, cwd, JSON.parse(await read(join(cwd, 'package-lock.json'))), cancel);
    reason = 'The isolated Foundry build failed or did not produce the UI bundle.';
    const outputs = ['app.js', 'app.css', 'index.html'].map((name) => join(cwd, 'dist', name));
    for (const file of outputs) if (existsSync(file)) await unlink(file);
    await node(cwd, ['build.mjs'], cancel);
    for (const file of outputs) {
      const stat = await lstat(file);
      if (!stat.isFile() || !stat.size) throw Error();
    }
    reason = 'Full local tests failed. A non-empty suite with no skips or todos is required.';
    const tap = await node(cwd, ['--test', '--test-reporter=tap', 'test/*.test.mjs'], cancel);
    const footer = tap.trim().match(/\n# tests (\d+)\n# suites \d+\n# pass (\d+)\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+$/);
    if (!footer || !Number(footer[1]) || footer[1] !== footer[2]) throw Error();
    cancel.throwIfAborted();
    return { passed: true, tests: Number(footer[1]), durationMs: Date.now() - started,
      patchId: hash(patch), sourceRevision, built: true, skipped: 0 };
  } catch {
    if (signal?.aborted) throw new DOMException('Local verification cancelled.', 'AbortError');
    if (deadline.aborted) throw Error('Local verification timed out after 180 seconds.');
    throw Error(reason);
  } finally {
    if (temp) {
      const actual = await realpath(temp).catch(() => '');
      if (actual !== temp || dirname(actual) !== root) throw Error('Temporary checkout moved; cleanup stopped.');
      await rm(actual, { recursive: true, force: true, maxRetries: 4 }).catch(() => {
        throw Error('Could not remove the temporary verification checkout.');
      });
    }
  }
}
