import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { checkoutIdentity, createPatch, prepareWorkspace, runCheck } from '../server/workspace.mjs';

const execute = promisify(execFile);
async function git(cwd, ...args) {
  const { stdout } = await execute(
    'git',
    ['-c', 'user.email=test@foundry.invalid', '-c', 'user.name=Test', '-c', 'commit.gpgSign=false', ...args],
    { cwd, windowsHide: true },
  );
  return stdout.trim();
}

async function fixture(t) {
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(root, 'foundry test '));
  t.after(async () => {
    const absolute = await realpath(dir);
    assert.equal(path.dirname(absolute), root);
    assert.equal(absolute, dir);
    await rm(absolute, { recursive: true, force: true, maxRetries: 3 });
  });
  const starter = await prepareWorkspace(path.join(dir, 'starter'));
  return { dir, ...starter };
}

test('checkout identity follows commits but not a replacement clone with the same head', async (t) => {
  const { dir } = await fixture(t);
  const cwd = path.join(dir, 'source');
  await mkdir(cwd);
  await git(cwd, 'init', '--quiet', '--template=', '--initial-branch=main');
  const identity = await checkoutIdentity(cwd);
  await git(cwd, 'commit', '--allow-empty', '-qm', 'next');
  assert.equal(await checkoutIdentity(cwd), identity);
  const old = path.join(dir, 'original');
  await rename(cwd, old);
  await cp(old, cwd, { recursive: true, force: false, errorOnExist: true });
  assert.equal(await git(cwd, 'rev-parse', 'HEAD'), await git(old, 'rev-parse', 'HEAD'));
  assert.notEqual(await checkoutIdentity(cwd), identity);
});

test('starter passes its original tests but must change to pass the external scenarios', async (t) => {
  const { cwd, revision } = await fixture(t);
  assert.equal(revision, 'starter-v1');
  assert.match(await runCheck(cwd, 'tests'), /3 Node test/);
  await assert.rejects(runCheck(cwd, 'scenario'), /Standard shipping at 5000/);
  await assert.rejects(runCheck(cwd, 'changes'), /No changes/);
  assert.match(await runCheck(cwd, 'syntax'), /Skipped: no changed JavaScript/);
  const file = path.join(cwd, 'shipping.mjs');
  const original = await readFile(file, 'utf8');
  await writeFile(file, original.replace('1500 : 500;', '1500 : subtotalCents >= 5000 ? 0 : 500;'));
  await writeFile(path.join(cwd, 'new file.mjs'), 'export const flag = true;\n');
  const [scenario, syntax, checks, patch] = await Promise.all([
    runCheck(cwd, 'scenario'),
    runCheck(cwd, 'syntax'),
    runCheck(cwd, 'changes'),
    createPatch(cwd),
  ]);
  assert.match(scenario, /21 rate checks/);
  assert.match(syntax, /2 changed/);
  assert.match(checks, /2 files changed/);
  assert.match(patch, /diff --git a\/new file.mjs/);
  assert.match(patch, /subtotalCents >= 5000/);
  assert.equal(await git(cwd, 'diff', '--cached'), '');
  assert.deepEqual(
    (await readdir(path.dirname(cwd))).filter((name) => name.startsWith('index-')),
    [],
  );
});

test('snapshot reads committed HEAD only and exports an applicable patch despite scratch commits', async (t) => {
  const { cwd: source, dir } = await fixture(t);
  await mkdir(path.join(source, 'deep dir'));
  await writeFile(path.join(source, 'deep dir', 'note.md'), 'example\n');
  await writeFile(path.join(source, 'data.bin'), Buffer.from([0, 1, 255]));
  await git(source, 'add', '--all');
  await git(source, 'commit', '-m', 'Fixture');
  const head = await git(source, 'rev-parse', 'HEAD');
  await git(source, 'remote', 'add', 'origin', 'https://example.invalid/should-not-be-copied');
  await writeFile(path.join(source, 'shipping.mjs'), 'staged');
  await git(source, 'add', 'shipping.mjs');
  await writeFile(path.join(source, 'shipping.mjs'), 'unstaged');
  await writeFile(path.join(source, 'extra.txt'), 'untracked');
  const before = await git(source, 'status', '--porcelain');
  const { cwd, revision } = await prepareWorkspace(path.join(dir, 'copy'), source);
  assert.equal(revision, head);
  assert.equal(await git(cwd, 'remote'), '');
  assert.equal(await git(cwd, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(await createPatch(cwd), '');
  assert.equal(await readFile(path.join(cwd, 'deep dir', 'note.md'), 'utf8'), 'example\n');
  assert.deepEqual(await readFile(path.join(cwd, 'data.bin')), Buffer.from([0, 1, 255]));
  assert.match(await readFile(path.join(cwd, 'shipping.mjs'), 'utf8'), /shippingCents/);
  assert.equal((await readdir(cwd)).includes('extra.txt'), false);
  await writeFile(path.join(cwd, 'data.bin'), Buffer.from([0, 255, 4]));
  await git(cwd, 'commit', '-am', 'Local scratch change');
  await writeFile(path.join(cwd, 'new.js'), 'const answer = 42;\n');
  const patch = await createPatch(cwd);
  assert.match(patch, /GIT binary patch/);
  assert.match(patch, /new.js/);
  const patchFile = path.join(dir, 'changes.patch');
  await writeFile(patchFile, patch);
  const fresh = await prepareWorkspace(path.join(dir, 'fresh'), source);
  await git(fresh.cwd, 'apply', '--check', patchFile);
  assert.equal(await git(source, 'status', '--porcelain'), before);
  assert.equal(await git(source, 'rev-parse', 'HEAD'), head);
  assert.equal(await readFile(path.join(source, 'shipping.mjs'), 'utf8'), 'unstaged');
});

test('rejects non-root sources, linked files and workspaces inside the source', async (t) => {
  const { dir, cwd } = await fixture(t);
  const subdir = path.join(cwd, 'sub');
  await mkdir(subdir);
  await assert.rejects(prepareWorkspace(path.join(dir, 'copy'), subdir), /root of the Git/);
  await assert.rejects(prepareWorkspace(path.join(cwd, 'run'), cwd), /outside the source/);
  const oid = await git(cwd, 'rev-parse', 'HEAD:shipping.mjs');
  await git(cwd, 'update-index', '--add', '--cacheinfo', '120000,' + oid + ',link');
  await git(cwd, 'commit', '-m', 'Linked file');
  await assert.rejects(prepareWorkspace(path.join(dir, 'copy'), cwd), /regular files only/);
});

test('bad checks, failing tests, empty suites, whitespace, syntax and cancellation fail closed', async (t) => {
  const { cwd } = await fixture(t);
  await assert.rejects(runCheck(cwd, 'other'), /Unknown/);
  const file = path.join(cwd, 'shipping.test.mjs');
  await writeFile(file, 'throw new Error("example failure");\n');
  await assert.rejects(runCheck(cwd, 'tests'), /example failure/);
  await rename(file, path.join(cwd, 'not-a-suite.mjs'));
  await assert.rejects(runCheck(cwd, 'tests'), /No passing/);
  await writeFile(file, 'const valid = true;  \n');
  await assert.rejects(runCheck(cwd, 'changes'), /trailing whitespace/);
  await writeFile(file, 'const invalid = ;\n');
  await assert.rejects(runCheck(cwd, 'syntax'), /SyntaxError/);
  await assert.rejects(createPatch(cwd, AbortSignal.abort()), { name: 'AbortError' });
});
