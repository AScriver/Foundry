import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { verifyFoundry } from '../server/host-check.mjs';
import { createPatch, prepareWorkspace } from '../server/workspace.mjs';

const execute = promisify(execFile);
async function fixture(t) {
  const tmp = await realpath(tmpdir());
  const root = await mkdtemp(join(tmp, 'foundry-host-test-'));
  t.after(async () => {
    const checked = await realpath(root);
    assert.equal(checked, root);
    assert.equal(dirname(checked), tmp);
    await rm(checked, { recursive: true, force: true, maxRetries: 3 });
  });
  const installation = join(root, 'app');
  const source = join(root, 'linked');
  const git = async (...args) => (await execute('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@foundry.invalid', '-c', 'commit.gpgSign=false',
    '-c', 'core.autocrlf=false', ...args,
  ], { cwd: installation, windowsHide: true })).stdout.trim();
  const write = async (name, text) => {
    const file = join(installation, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const pkg = { name: 'fake', version: '1.2.3' };
  const packages = { 'node_modules/fake': pkg };
  await write('package.json', JSON.stringify({ name: 'foundry-local',
    scripts: { build: 'node build.mjs', test: 'node --test test/*.test.mjs' } }));
  await write('package-lock.json', JSON.stringify({ packages }));
  await write('mode', 'old\n');
  await write('build.mjs', [
    "import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';",
    "mkdirSync('dist');",
    "if(readFileSync('mode','utf8').trim()==='build-error')throw Error('private detail');",
    "for(const name of ['app.js','app.css','index.html'])writeFileSync('dist/'+name,'new');",
  ].join('\n') + '\n');
  await write('test/change.test.mjs', [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {readFileSync, writeFileSync} from 'node:fs';",
    "const mode=readFileSync('mode','utf8').trim();",
    "test('candidate', {skip:mode==='skip', todo:mode==='todo'},()=>{",
    "  assert.equal(process.env.FOUNDRY_TEST_SANDBOX,'1');",
    "  assert.equal(mode,'changed','private detail');",
    "  assert.equal(readFileSync('dist/app.js','utf8'),'new');",
    "  assert.equal(JSON.parse(readFileSync('node_modules/fake/package.json','utf8')).version,'1.2.3');",
    "  writeFileSync('node_modules/fake/package.json','mutated copy');",
    '});',
  ].join('\n') + '\n');
  await git('init', '--quiet', '--template=');
  await git('add', '--all');
  await git('commit', '-qm', 'base');
  const sourceRevision = await git('rev-parse', 'HEAD');
  await git('worktree', 'add', '--detach', '--quiet', source, sourceRevision);
  await write('node_modules/fake/package.json', JSON.stringify(pkg));
  await write('node_modules/.package-lock.json', JSON.stringify({ packages }));
  await writeFile(join(source, 'mode'), 'uncommitted');
  const { cwd } = await prepareWorkspace(join(root, 'job'), source, undefined, sourceRevision);
  await writeFile(join(cwd, 'mode'), 'changed\n');
  const patch = await createPatch(cwd);
  const input = { installation, source, sourceRevision, patch };
  return { input, cwd, write };
}

test('trusted verification rebuilds the reviewed commit and patch with private dependency copies', async (t) => {
  const { input, write } = await fixture(t);
  const evidence = await verifyFoundry(input);
  assert.equal(evidence.passed, true);
  assert.equal(evidence.tests, 1);
  assert.equal(evidence.built, true);
  assert.equal(evidence.sourceRevision, input.sourceRevision);
  assert.equal(evidence.patchId, createHash('sha256').update(input.patch).digest('hex'));
  assert.equal(await readFile(join(input.source, 'mode'), 'utf8'), 'uncommitted');
  assert.equal(await readFile(join(input.installation, 'mode'), 'utf8'), 'old\n');
  const path = 'node_modules/fake/package.json';
  assert.equal(JSON.parse(await readFile(join(input.installation, path), 'utf8')).version, '1.2.3');
  await write(path, JSON.stringify({ version: '0.0.0' }));
  await assert.rejects(verifyFoundry(input), /matching installed dependencies/);
});

test('verification refuses another repository, a stale patch, changed tooling and cancellation', async (t) => {
  const { input, cwd } = await fixture(t);
  await assert.rejects(verifyFoundry({ ...input, source: cwd }), /linked worktree/);
  await assert.rejects(verifyFoundry({ ...input, patch: input.patch + '\n' }), /exact reviewed patch/);
  await writeFile(join(cwd, 'build.mjs'), "throw Error('untrusted');\n");
  await assert.rejects(verifyFoundry({ ...input, patch: await createPatch(cwd) }), /Build script/);
  await assert.rejects(verifyFoundry({ ...input, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('a build failure, failed test or partial suite is not evidence; errors exclude process output', async (t) => {
  const { input, cwd } = await fixture(t);
  for (const mode of ['build-error', 'failed', 'skip', 'todo']) {
    await writeFile(join(cwd, 'mode'), mode + '\n');
    const patch = await createPatch(cwd);
    await assert.rejects(verifyFoundry({ ...input, patch }), (err) => {
      assert.match(err.message, mode === 'build-error' ? /build failed/ : /Full local tests failed/);
      assert.doesNotMatch(err.message, /private detail|node_modules|\.mjs|[\\/]/);
      return true;
    });
  }
});
