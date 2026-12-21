import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, mkdir, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { validateVerification, verificationPlan } from '../shared/verification.mjs';
import { dotnetResults, verifyCandidate, verifyProject } from '../server/verification.mjs';
import { createPatch, prepareWorkspace } from '../server/workspace.mjs';

const node = { kind: 'node', project: 'package.json', restore: false, build: false };
const dotnet = { kind: 'dotnet', project: 'Projects/WWW/App.csproj', tests: 'Tests/My Tests.csproj',
  restore: true, build: true };
const runtime = { entry: 'app.js', checks: [{ path: '/', status: 200 }] };

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, 'foundry-verify-test-'));
  t.after(async () => {
    assert.equal(await realpath(dir), dir);
    assert.equal(dirname(dir), parent);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = join(dir, 'source');
  const put = async (path, value) => {
    const file = join(source, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, value);
  };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    ...args], { cwd: source, windowsHide: true, encoding: 'utf8' }).trim();
  return { dir, source, put, git };
}

test('verification plan accepts only structured profiles, with literal project paths and tests', () => {
  assert.equal(validateVerification(node), node);
  assert.deepEqual(verificationPlan(node), ['Working directory: ./', 'node --test']);
  const plan = verificationPlan(dotnet);
  assert.equal(plan.length, 4);
  assert.match(plan[2], /dotnet build .\/Projects\/WWW\/App.csproj --no-restore/);
  assert.match(plan[3], /dotnet test "\.\/Tests\/My Tests.csproj" --no-restore .* --logger trx/);
  assert.ok(verificationPlan({ ...node, runtime }).some(step => step.includes('loopback')));
  for (const project of ['../package.json', '/package.json', '.git/package.json', 'C:/package.json',
    'src\\package.json', 'project;echo/package.json', 'x\n/package.json', 'package-lock.json'])
    assert.throws(() => validateVerification({ ...node, project }));
  for (const bad of [undefined, { ...node, build: 'false' }, { ...node, command: 'anything' },
    { ...node, runtime: { ...runtime, entry: '../app.js' } }, { ...dotnet, tests: 'app.sln' },
    { ...dotnet, restore: false }, { ...dotnet, tests: undefined }]) assert.throws(() => validateVerification(bad));
});

test('VSTest requires actual passing counters in every TRX, not a successful process or skipped suite', async t => {
  const { source, put } = await fixture(t);
  const summary = (passed, total = passed, failed = 0) => [
    '<TestRun><ResultSummary outcome="Completed">',
    '<Counters total="' + total + '" executed="' + (passed + failed) + '" passed="' + passed + '" failed="' + failed + '" />',
    '</ResultSummary></TestRun>',
  ].join('\n');
  await put('console.txt', 'Build succeeded.');
  await assert.rejects(dotnetResults(source), /nonempty/);
  await put('first.trx', summary(2, 3));
  await put('second.trx', summary(4));
  assert.deepEqual(await dotnetResults(source), { tests: 6, skipped: 1 });
  for (const invalid of [summary(0), summary(0, 3), summary(1, 2, 1), summary(2, 1),
      summary(1).replace('Completed', 'Aborted'), summary(1) + summary(1), '<TestRun/>']) {
    await put('second.trx', invalid);
    await assert.rejects(dotnetResults(source), /nonempty/);
  }
});

test('Node modules are restored and built privately, with isolated test data and runtime evidence', async t => {
  const { source, put } = await fixture(t);
  await put('app/package.json', JSON.stringify({ name: 'app', version: '1.0.0',
    scripts: { build: 'node build.mjs', test: 'exit 2', postinstall: 'exit 2' } }));
  await put('app/package-lock.json', JSON.stringify({ name: 'app', version: '1.0.0',
    lockfileVersion: 3, packages: { '': { name: 'app', version: '1.0.0' } } }));
  await put('app/build.mjs', "import {writeFileSync} from 'node:fs';writeFileSync('app.js','built');");
  await put('app/test/app.test.mjs', [
    "import test from 'node:test';import assert from 'node:assert/strict';",
    "import {writeFileSync, readFileSync} from 'node:fs';import {join} from 'node:path';",
    "test('build',()=>{ assert.equal(readFileSync('app.js','utf8'),'built');console.log('private output');",
    "writeFileSync(join(process.env.FOUNDRY_TEST_DATA,'test.sqlite'),'fixture'); });",
    "test.skip('not counted',()=>{});test.todo('also not counted');",
  ].join('\n'));
  const profile = { ...node, project: 'app/package.json', restore: true, build: true,
    runtime: { ...runtime, entry: 'app/app.js' } };
  let copied;
  const result = await verifyProject(source, profile, undefined, {
    runtime: async (cwd, env, signal) => {
      copied = cwd;
      signal.throwIfAborted();
      assert.notEqual(source, cwd);
      assert.equal(env.ASPNETCORE_ENVIRONMENT, 'Testing');
      assert.equal(env.NODE_OPTIONS, undefined);
      assert.equal(await readFile(join(env.FOUNDRY_TEST_DATA, 'test.sqlite'), 'utf8'), 'fixture');
      assert.equal(await readFile(join(cwd, 'app/app.js'), 'utf8'), 'built');
      return { ok: true, artifacts: ['capture.png'] };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.built, true);
  assert.equal(result.restored, true);
  assert.equal(result.tests, 1);
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.runtime.artifacts, ['capture.png']);
  assert.doesNotMatch(JSON.stringify(result), /private output/);
  assert.equal(existsSync(copied), false);
  assert.equal(existsSync(join(source, 'app/app.js')), false);
  assert.equal(existsSync(join(source, 'app/node_modules')), false);
});

test('no discovery, empty files, only skipped, failed checks or missing runtime never count as a pass', async t => {
  const { source, put } = await fixture(t);
  await put('package.json', '{}');
  await assert.rejects(verifyProject(source, node), /No passing/);
  await put('proof.test.mjs', "console.log('# tests 1\\n# pass 1')");
  await assert.rejects(verifyProject(source, node), /No passing/);
  await put('proof.test.mjs', "import test from 'node:test';test.skip('case',()=>{});");
  await assert.rejects(verifyProject(source, node), /No passing/);
  await put('proof.test.mjs', "import test from 'node:test';test('case',()=>{throw Error('confidential')});");
  await assert.rejects(verifyProject(source, node), error =>
    /node --test failed/.test(error.message) && !error.message.includes('confidential'));
  await assert.rejects(verifyProject(source, { ...node, runtime }), /Runtime verifier unavailable/);
  await assert.rejects(verifyProject(source, node, AbortSignal.abort()), { name: 'AbortError' });
});

test('candidate evidence follows the exact committed scope and patch, not extra worker or untracked files', async t => {
  const { dir, source, put, git } = await fixture(t);
  await put('app/package.json', '{}\n');
  await put('app/message', 'baseline\n');
  await put('app/check.test.mjs', [
    "import test from 'node:test';import assert from 'node:assert/strict';",
    "import {readFileSync,existsSync} from 'node:fs';",
    "test('patch',()=>{assert.equal(readFileSync('message','utf8').trim(),'candidate');",
    "for(const name of ['untracked','scratch','../unrelated','../.git'])assert(!existsSync(name));});",
  ].join('\n'));
  await put('unrelated', 'outside the selected project');
  git('init', '-q', '--template=');
  git('add', '--all');
  git('commit', '-qm', 'base');
  const sourceRevision = git('rev-parse', 'HEAD');
  await put('app/untracked', 'should not transfer');
  const scope = ['app/'];
  const { cwd } = await prepareWorkspace(join(dir, 'run'), source, undefined, 'HEAD', sourceRevision, scope);
  const profile = { ...node, project: 'app/package.json' };
  await writeFile(join(cwd, 'app/message'), 'candidate\n');
  const patch = await createPatch(cwd);
  await writeFile(join(cwd, 'app/scratch'), 'should not transfer');
  const request = { source, sourceRevision, profile, scope, patch };
  const result = await verifyCandidate(request);
  assert.equal(result.tests, 1);
  assert.equal(result.patchId, createHash('sha256').update(patch).digest('hex'));
  assert.equal(result.sourceRevision, sourceRevision);
  assert.equal(await readFile(join(source, 'app/message'), 'utf8'), 'baseline\n');
  await assert.rejects(verifyCandidate({ ...request, patch: patch + '\n' }), /match review/);
  await assert.rejects(verifyCandidate({ ...request, sourceRevision: 'HEAD' }), /pinned/);
});
