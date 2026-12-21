import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { requireOutsideSource } from './workspace.mjs';

const execute = promisify(execFile);
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: 'none',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_TERMINAL_PROMPT: '0',
};
for (const key of ['SystemRoot', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
const git = env.PATH.split(delimiter).filter(isAbsolute)
  .map((dir) => join(dir, process.platform === 'win32' ? 'git.exe' : 'git')).find(existsSync);
const pending = new Map();

async function run(cwd, ...args) {
  const options = ['-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false',
    '-c', 'core.hooksPath=' + join(cwd, 'no-hooks-' + randomUUID())];
  const { stdout } = await execute(git, [...options, ...args], {
    cwd, env, windowsHide: true, timeout: 30000, shell: false,
  });
  return stdout.trim();
}

async function rootInfo(path) {
  if (!git || !isAbsolute(path) || /^[\\/]{2}/.test(path)) throw Error();
  const root = await realpath(path);
  if (/^[\\/]{2}/.test(root)) throw Error();
  const [top, common] = (await run(root, 'rev-parse', '--path-format=absolute',
    '--show-toplevel', '--git-common-dir')).split(/\r?\n/);
  if (!common || relative(root, await realpath(top))) throw Error();
  return { root, common: await realpath(common) };
}

async function external(app, candidate) {
  try {
    const other = await rootInfo(candidate);
    requireOutsideSource(app.root, other.root);
    requireOutsideSource(other.root, app.root);
    if (relative(app.common, other.common)) return null;
    const list = await run(app.root, 'worktree', 'list', '--porcelain', '-z');
    if (!list.split('\0').some((line) =>
      line.startsWith('worktree ') && !relative(other.root, line.slice(9)))) return null;
    await run(other.root, 'rev-parse', '--verify', 'HEAD^{commit}');
    return other.root;
  } catch {
    return null;
  }
}

export async function isSelfProject({ installation, source }) {
  const app = await rootInfo(installation).catch(() => null);
  return Boolean(app && source && await external(app, source));
}

async function setup(app, source) {
  let ref, revision;
  try {
    const full = await run(app.root, 'symbolic-ref', '--quiet', 'HEAD');
    if (!full.startsWith('refs/heads/')) throw Error();
    ref = full.slice(11);
    if (!/^[\w][\w./+#-]{0,255}$/.test(ref)) throw Error();
    revision = await run(app.root, 'rev-parse', '--verify', full + '^{commit}');
    if (await run(app.root, 'rev-parse', '--verify', ref + '^{commit}') !== revision) throw Error();
  } catch {
    throw Error('Foundry needs a committed local branch with an unambiguous supported name.');
  }
  const selected = source && await external(app, source);
  if (selected) return { source: selected, ref };
  const target = join(dirname(app.root), basename(app.root) + '-worktree');
  if (!existsSync(target)) {
    // Never invoke project-defined clean/smudge programs during setup.
    const keys = await run(app.root, 'config', '--name-only', '--list');
    if (keys.split(/\r?\n/).some((key) => /^filter\./i.test(key)))
      throw Error('Select an existing linked worktree for an installation with local Git filters.');
  }
  // Reserve the directory atomically. Git itself would accept an unowned empty directory.
  try {
    await mkdir(target);
  } catch (error) {
    if (error.code === 'EEXIST' && (await lstat(target)).isDirectory()) {
      const existing = await external(app, target);
      if (existing) return { source: existing, ref };
    }
    throw Error('The sibling worktree path is unavailable or occupied. Nothing was overwritten.');
  }
  try {
    await run(app.root, 'worktree', 'add', '--quiet', '--detach', target, revision);
    const created = await external(app, target);
    if (!created || await run(created, 'rev-parse', 'HEAD') !== revision) throw Error();
    return { source: created, ref };
  } catch {
    throw Error('Could not prepare the local sibling checkout. Inspect the worktree path and Git filters.');
  }
}

// A reused worktree is only a Git handle. The app branch, not a potentially
// dirty or stale detached HEAD there, selects each committed run snapshot.
export async function selfProject({ installation, source }) {
  const app = await rootInfo(installation).catch(() => {
    throw Error('Foundry must be installed at the root of a local Git repository.');
  });
  const key = app.root;
  const prior = pending.get(key);
  const request = (prior || Promise.resolve()).catch(() => {}).then(() => setup(app, source));
  pending.set(key, request);
  try {
    return await request;
  } finally {
    if (pending.get(key) === request) pending.delete(key);
  }
}
