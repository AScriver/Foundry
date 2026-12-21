import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';
import { selfProject, isSelfProject } from '../server/self-project.mjs';

const execute = promisify(execFile);
async function git(cwd, ...args) {
  const { stdout } = await execute('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@foundry.invalid', '-c', 'commit.gpgSign=false', ...args,
  ], { cwd, windowsHide: true });
  return stdout.trim();
}

async function fixture(t, commit = true) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'foundry self-'));
  t.after(async () => {
    assert.equal(await realpath(root), root);
    assert.equal(dirname(root), temp);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const installation = join(root, 'Foundry');
  await mkdir(installation);
  await git(installation, 'init', '--quiet', '--template=', '--initial-branch=main');
  if (commit) {
    await writeFile(join(installation, 'file.txt'), 'base');
    await git(installation, 'add', '--all');
    await git(installation, 'commit', '-qm', 'base');
  }
  return installation;
}

test('self setup creates one detached checkout without hooks, and preserves both dirty trees', async (t) => {
  const installation = await fixture(t);
  const source = installation + '-worktree';
  const hooks = join(installation, '.git', 'hooks');
  await mkdir(hooks, { recursive: true });
  await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await writeFile(join(installation, 'file.txt'), 'local');
  const input = { installation, source: installation };
  const [first, second] = await Promise.all([selfProject(input), selfProject(input)]);
  assert.deepEqual(first, { source, ref: 'main' });
  assert.deepEqual(second, first);
  assert.equal(await git(source, 'branch', '--show-current'), '');
  assert.equal(await git(installation, 'branch', '--show-current'), 'main');
  assert.equal(await readFile(join(source, 'file.txt'), 'utf8'), 'base');
  await writeFile(join(source, 'file.txt'), 'worktree change');
  assert.deepEqual(await selfProject({ installation, source }), first);
  assert(await isSelfProject({ installation, source }));
  assert.equal(await readFile(join(source, 'file.txt'), 'utf8'), 'worktree change');
  assert.equal(await readFile(join(installation, 'file.txt'), 'utf8'), 'local');
});

test('unowned sibling paths are never reused; a selected valid external worktree wins', async (t) => {
  const installation = await fixture(t);
  const other = await fixture(t);
  const target = installation + '-worktree';
  await mkdir(target);
  assert.equal(await isSelfProject({ installation, source: other }), false);
  await assert.rejects(selfProject({ installation, source: other }), /occupied/);
  assert.deepEqual(await readdir(target), []);
  const source = join(dirname(installation), 'custom');
  await git(installation, 'worktree', 'add', '--detach', source, 'HEAD');
  assert.deepEqual(await selfProject({ installation, source }), { source, ref: 'main' });
});

test('uncommitted and detached installations cannot select an implicit branch', async (t) => {
  await assert.rejects(selfProject({ installation: await fixture(t, false) }), /committed local branch/);
  const installation = await fixture(t);
  await git(installation, 'switch', '--detach');
  await assert.rejects(selfProject({ installation }), /committed local branch/);
});
