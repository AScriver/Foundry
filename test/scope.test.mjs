import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Delivery } from '../server/delivery.mjs';
import {
  changedPaths, createPatch, git, inspectWorkspace, prepareWorkspace, resolveSource, runCheck,
} from '../server/workspace.mjs';
import { allNodes, defaultConfig } from '../shared/blueprint.mjs';
import { inScope, normalizeScope } from '../shared/scope.mjs';

const selected = ['Projects/WWW/', 'Shared models/', 'global.json'];
const page = 'Projects/WWW/Home.cs';
const other = 'Projects/WWW-other/Home.cs';
const settings = ['-c', 'user.name=Test', '-c', 'user.email=scope@foundry.invalid'];

async function project(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'foundry scope '));
  t.after(async () => {
    const dir = await realpath(root);
    assert.equal(dirname(dir), temp);
    assert.equal(root, dir);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = join(root, 'CurrentSprint');
  await mkdir(source);
  const run = git(source);
  await run(['init', '--quiet', '--initial-branch=main', '--template=']);
  const commit = () => run([...settings, 'commit', '-qm', 'source']);
  for (const [file, content] of [
    [page, 'initial\n'], [other, 'unrelated\n'], ['Shared models/Item.cs', 'model\n'],
    ['global.json', '{}\n'], ['global.json.bak', 'other\n'], ['.gitignore', '*.tmp\n'],
  ]) {
    await mkdir(dirname(join(source, file)), { recursive: true });
    await writeFile(join(source, file), content);
  }
  await run(['add', '--all']);
  await commit();
  return { root, source, run, commit };
}

test('project scope paths are bounded, literal, case sensitive and repository relative', () => {
  assert.deepEqual(normalizeScope(), []);
  assert.deepEqual(normalizeScope([...selected].reverse()), selected);
  assert.equal(inScope(page, selected), true);
  assert.equal(inScope(other, selected), false);
  assert.equal(inScope('global.json.bak', selected), false);
  assert.equal(inScope('projects/WWW/Home.cs', selected), false);
  assert.equal(inScope('Projects/WWW/../Other/Hidden.cs', selected), false);
  for (const value of [null, false, 'src/', 1, ['src/', 'src/'], [''], [{}], [false], ['..'],
    ['.GIT/config'], ['src/../other'], ['/root'], ['C:/apps/'], ['*.js'], [':!src'], ['src//'],
    ['src/CON.txt'], ['foo.'], ['a\\b'], ['a\nb'], ['a'.repeat(501)], Array(33).fill('a'),
    Array.from({ length: 10 }, (_, i) => 'a'.repeat(450) + i)])
    assert.throws(() => normalizeScope(value), /scope/i);
});

test('scope reads the named commit only, omitting unrelated heavy trees and unsupported siblings', async t => {
  const { root, source, run, commit } = await project(t);
  // Git counts all paths even when they share a packed blob. Construct the
  // source in the index to avoid writing a 513 MiB working tree.
  const oid = (await run(['hash-object', '-w', '--stdin'], { input: Buffer.alloc(1024 * 1024) })).trim();
  const rows = Array.from({ length: 513 }, (_, i) => '100644 ' + oid + '\tlarge/' + i + '.bin\n');
  await run(['update-index', '--index-info'], { input: rows.slice(0, 65).join('') });
  await commit();
  const medium = await prepareWorkspace(join(root, 'whole'), source);
  assert.equal((await inspectWorkspace(medium.cwd)).size > 64 * 1024 * 1024, true);
  await run(['update-index', '--index-info'], { input: rows.slice(65).join('') });
  await commit();
  await assert.rejects(prepareWorkspace(join(root, 'too large'), source), /512 MiB/);
  await run(['update-index', '--add', '--cacheinfo', '120000,' + oid + ',unrelated-link']);
  await commit();
  const revision = await resolveSource(source);
  await writeFile(join(source, page), 'local change');
  await run(['add', '--', page]);
  const snapshot = (scope) => prepareWorkspace(join(root, randomUUID()), source, undefined, 'main', revision, scope);
  for (const paths of [['Projects/WWW'], ['Projects/WWW/', 'missing'], ['global.json/'], ['projects/www/']])
    await assert.rejects(snapshot(paths), /scope/);
  await assert.rejects(snapshot(['unrelated-link']), /regular files/);
  const { cwd } = await snapshot(selected);
  assert.equal(await readFile(join(cwd, page), 'utf8'), 'initial\n');
  assert.deepEqual((await inspectWorkspace(cwd)).files.sort(), [page, 'Shared models/Item.cs', 'global.json']);
  assert.equal(await createPatch(cwd), '');
  assert.equal((await git(cwd)(['rev-list', '--count', 'HEAD'])).trim(), '1');
  await assert.rejects(git(cwd)(['cat-file', '-e', oid]));
  assert.equal(await run(['show', ':' + page]), 'local change');
});

test('scope enforces new and ignored files, both rename sides and recorded selection during recovery', async t => {
  const { root, source } = await project(t);
  const dir = join(root, 'scoped');
  const scope = [...selected, '.gitignore'];
  const { cwd } = await prepareWorkspace(dir, source, undefined, 'main', undefined, scope);
  const moved = 'Projects/WWW/Next.cs';
  await rename(join(cwd, page), join(cwd, moved));
  assert.deepEqual(await changedPaths(cwd), [page, moved]);
  await writeFile(join(cwd, 'scratch.tmp'), 'ignored');
  await assert.rejects(createPatch(cwd), /outside project scope/);
  await rm(join(cwd, 'scratch.tmp'));
  await writeFile(join(cwd, 'global.json.bak'), 'would shadow a tracked sibling');
  await assert.rejects(runCheck(cwd, 'changes'), /outside project scope/);
  await assert.rejects(changedPaths(cwd), /outside project scope/);
  await rm(join(cwd, 'global.json.bak'));
  await assert.rejects(createPatch(cwd, undefined, ['Projects/WWW/']), /scope does not match/);
  await rm(join(dir, 'scope.json'));
  await assert.rejects(createPatch(cwd, undefined, scope), /scope does not match/);
});

function deliveryFixture({ root, source, id, cwd, revision, patch, workspace, verification, proof }) {
  const patchId = createHash('sha256').update(patch).digest('hex');
  const { agents, factories: [factory] } = defaultConfig();
  Object.assign(factory, { source, scope: selected, verification });
  const decision = { action: 'approve', nodeId: 'signoff', attempt: 1 };
  const results = Object.fromEntries(allNodes(factory).map(n => [n.id, { status: 'completed', attempt: 1 }]));
  Object.assign(results.signoff, { patchId, decision, projectVerification: proof });
  const run = {
    id, mode: 'live', status: 'completed', factory, agents, results,
    approval: { ...decision, patchId }, workspace: cwd, sourceRevision: revision,
  };
  const delivery = new Delivery({ root, get: () => run, artifact: () => ({ data: patch }) }, workspace);
  return () => delivery.perform({ id, action: 'branch', branch: 'foundry/scope', title: 'Scoped edit', patchId });
}

test('delivery rechecks project verification for this gate, revision, patch and requested steps', async t => {
  const { root, source, run } = await project(t);
  const id = randomUUID();
  const { cwd, revision } = await prepareWorkspace(join(root, 'runs', id), source, undefined, 'HEAD', undefined, selected);
  await writeFile(join(cwd, 'Projects/WWW/package.json'), '{}\n');
  const patch = await createPatch(cwd);
  const verification = {
    kind: 'node', project: 'Projects/WWW/package.json', build: true, restore: true,
    runtime: { entry: 'Projects/WWW/app.mjs', checks: [{ path: '/', status: 200 }] },
  };
  const good = {
    patchId: createHash('sha256').update(patch).digest('hex'), sourceRevision: revision,
    passed: true, tests: 3, skipped: 0, built: true, restored: true, runtime: { ok: true, tests: 1 },
  };
  const deliver = proof => deliveryFixture({ root, source, id, cwd, revision, patch, verification, proof })();
  await assert.rejects(deliver(undefined), /project verification/);
  for (const change of [
    { tests: 0 }, { tests: '3' }, { passed: false }, { built: false }, { restored: false },
    { skipped: undefined }, { skipped: -1 }, { runtime: { ok: true, tests: '1' } },
    { patchId: 'bad' }, { sourceRevision: 'moved' }, { runtime: null },
    { runtime: { ok: false, tests: 1 } }, { runtime: { ok: true, tests: 0 } },
  ]) await assert.rejects(deliver({ ...good, ...change }), /project verification/);
  assert.equal(await run(['branch', '--list', 'foundry/*']), '');
  assert.equal((await deliver(good)).patchId, good.patchId);
});

test('promotion preserves excluded trees and the developer checkout; independently rejects omitted-path deltas', async t => {
  const { root, source, run } = await project(t);
  const id = randomUUID();
  const { cwd, revision } = await prepareWorkspace(join(root, 'runs', id), source, undefined, 'HEAD', undefined, selected);
  const full = await prepareWorkspace(join(root, 'unfiltered'), source);
  await rm(join(full.cwd, other));
  const malicious = await createPatch(full.cwd);
  // Simulate a faulty legacy verifier. Final tree comparison must still reject
  // the omitted path even with a matching patch receipt from the previous step.
  await assert.rejects(deliveryFixture({
    root, source, id, cwd, revision, patch: malicious,
    workspace: { resolveSource, createPatch: async () => malicious },
  }), /outside project scope/);
  assert.equal(await run(['branch', '--list', 'foundry/*']), '');
  await writeFile(join(source, page), 'staged edit\n');
  await run(['add', '--', page]);
  await writeFile(join(source, page), 'local work\n');
  await writeFile(join(cwd, page), 'approved\n');
  const patch = await createPatch(cwd);
  const { commit } = await deliveryFixture({ root, source, id, cwd, revision, patch })();
  assert.equal((await run(['rev-parse', commit + '^'])).trim(), revision);
  assert.equal(await run(['show', commit + ':' + page]), 'approved\n');
  assert.equal(await run(['show', commit + ':' + other]), 'unrelated\n');
  assert.equal(await run(['show', ':' + page]), 'staged edit\n');
  assert.equal(await readFile(join(source, page), 'utf8'), 'local work\n');
  assert.equal((await run(['rev-parse', 'HEAD'])).trim(), revision);
});
