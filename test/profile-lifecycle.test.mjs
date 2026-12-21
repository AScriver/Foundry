import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FactoryEngine } from '../server/engine.mjs';
import { Operations } from '../server/operations.mjs';
import { allNodes, byId, defaultConfig, setWorkspace, validateStart } from '../shared/blueprint.mjs';
import { forkVersion, saveBlock, insertBlock } from '../shared/library.mjs';
import { factoryHealth } from '../shared/health.mjs';
import { putProject, removeProject, switchProject } from '../shared/projects.mjs';

async function temporaryRoot(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'foundry-profiles-'));
  t.after(async () => {
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

function open(root) {
  const engine = new FactoryEngine(root, {
    runCodex: async () => assert.fail('Profile tests must not run Codex'),
  });
  return new Operations(engine, async () => assert.fail('Preview must not resolve Git'));
}

const node = (factory, id) => byId(allNodes(factory), id);

function sharedDraft(ops) {
  const draft = structuredClone(ops.engine.config);
  draft.factories.push({ ...structuredClone(draft.factories[0]), id: 'release', name: 'Release' });
  let next = putProject(draft, {
    id: 'store',
    name: 'Store',
    source: join(ops.engine.root, 'store'),
    ref: 'main',
    lessons: ['Cover returns.'],
  });
  for (const factory of draft.factories) next = switchProject(next, factory.id, 'store');
  const delivery = next.factories[0];
  next.agents.push({
    ...byId(next.agents, node(delivery, 'code').agentId),
    id: 'checkout',
    name: 'Checkout developer',
    prompt: 'Use the Store checkout adapter.',
  });
  Object.assign(node(delivery, 'code'), { agentId: 'checkout', instructions: 'Update checkout.' });
  Object.assign(node(delivery, 'brief'), { brief: 'Support returns.', criteria: 'Test refunds.' });
  Object.assign(node(delivery, 'tests'), { checks: ['changes', 'command'], argv: ['node', 'refunds.mjs'] });
  return ops.saveConfig(next);
}

test('shared project edits propagate but role, task and command bindings survive independently', async (t) => {
  const root = await temporaryRoot(t);
  const ops = open(root);
  const saved = sharedDraft(ops);
  assert.throws(() => removeProject(saved, 'store'));
  const update = { ...byId(saved.projects, 'store'), name: 'Shop', ref: 'stable', lessons: ['Test tax.'] };
  const edited = ops.saveConfig(putProject(saved, update));
  assert.throws(() => ops.saveConfig(saved), /another tab/);
  for (const factory of edited.factories) {
    assert.equal(factory.projectId, update.id);
    assert.equal(factory.projectName, update.name);
    assert.equal(factory.ref, update.ref);
    assert.deepEqual(factory.lessons, update.lessons);
  }
  const [delivery, release] = edited.factories;
  assert.equal(node(delivery, 'code').agentId, 'checkout');
  assert.deepEqual(node(delivery, 'tests').argv, ['node', 'refunds.mjs']);
  assert.notEqual(node(release, 'code').agentId, 'checkout');
  assert.deepEqual(node(release, 'tests').checks, ['changes']);
  const second = putProject(edited, { id: 'lab', name: 'Lab', source: join(root, 'lab'), ref: 'main' });
  const detached = ops.saveConfig(switchProject(second, delivery.id, 'lab'));
  const lab = byId(detached.factories, delivery.id);
  const writer = byId(detached.agents, node(lab, 'code').agentId);
  assert.equal(writer.access, 'workspace-write');
  assert.notEqual(writer.id, 'checkout');
  assert.notEqual(writer.prompt, byId(detached.agents, 'checkout').prompt);
  assert.equal(node(lab, 'code').instructions, '');
  assert.equal(node(lab, 'brief').brief, '');
  assert.equal(node(lab, 'brief').criteria, '');
  assert.deepEqual(node(lab, 'tests').checks, ['changes']);
  assert.equal(node(lab, 'tests').argv, undefined);
  assert.deepEqual(byId(detached.factories, release.id), release);

  const resumed = open(root);
  const restored = resumed.saveConfig(switchProject(resumed.engine.config, delivery.id, 'store'));
  for (const id of ['code', 'brief', 'tests'])
    assert.deepEqual(node(byId(restored.factories, delivery.id), id), node(delivery, id));
});

test('a shared edit and restart preserve the queued snapshot and version; a restore is private', async (t) => {
  const root = await temporaryRoot(t);
  const ops = open(root);
  const saved = sharedDraft(ops);
  const { revision } = saved;
  const factoryId = saved.factories[0].id;
  await ops.enqueue({ revision, factoryId, mode: 'preview', brief: 'Review returns.', criteria: 'Test refunds.' });
  const queued = structuredClone(ops.items[0].snapshot);
  const version = ops.version(revision);
  assert.equal(queued.factory.projectId, 'store');
  assert.equal(queued.factory.ref, 'main');
  const edit = putProject(saved, { ...byId(saved.projects, 'store'), ref: 'next', lessons: ['Require a receipt.'] });
  byId(edit.agents, 'checkout').prompt = 'New checkout rules.';
  ops.saveConfig(edit);
  assert.deepEqual(ops.items[0].snapshot, queued);

  const resumed = open(root);
  assert.equal(resumed.running, false);
  assert.deepEqual(resumed.items[0].snapshot, JSON.parse(JSON.stringify(queued)));
  assert.deepEqual(resumed.version(revision), version);
  const { next, id } = forkVersion(resumed.engine.config, resumed.version(revision).config, factoryId);
  const restored = resumed.saveConfig(next);
  const copy = byId(restored.factories, id);
  assert.notEqual(copy.projectId, 'store');
  assert.equal(byId(restored.projects, copy.projectId).ref, 'main');
  assert.deepEqual(copy.lessons, ['Cover returns.']);
  const role = byId(restored.agents, node(copy, 'code').agentId);
  assert.notEqual(role.id, 'checkout');
  assert.equal(role.prompt, 'Use the Store checkout adapter.');
  assert.equal(byId(restored.agents, 'checkout').prompt, 'New checkout rules.');
  const privateEdit = putProject(restored, { ...byId(restored.projects, copy.projectId), ref: 'experimental' });
  const latest = resumed.saveConfig(privateEdit);
  assert.equal(byId(latest.factories, id).ref, 'experimental');
  for (const factory of saved.factories) assert.equal(byId(latest.factories, factory.id).ref, 'next');
  assert.deepEqual(resumed.version(revision), version);
});

test('legacy Git factories on the same root migrate independently without rewriting history', async (t) => {
  const root = await temporaryRoot(t);
  const { agents, factories } = defaultConfig();
  const sample = factories[0];
  const legacy = { revision: 7, agents, factories: [sample] };
  for (const id of ['red', 'blue']) {
    const factory = { ...structuredClone(sample), id, name: id, source: join(root, 'repo'), lessons: [id] };
    delete factory.projectId;
    delete factory.projectName;
    node(factory, 'tests').checks = ['changes'];
    legacy.factories.push(factory);
  }
  const record = { time: '2026-01-01T00:00:00.000Z', label: 'Legacy', config: legacy };
  await mkdir(join(root, 'versions'));
  await writeFile(join(root, 'versions', '7.json'), JSON.stringify(record));
  await writeFile(join(root, 'config.json'), JSON.stringify(legacy));

  const ops = open(root);
  const config = ops.engine.config;
  assert.equal(config.projects.length, 2);
  const [example, red, blue] = config.factories;
  assert.ok(!example.projectId);
  assert.notEqual(red.projectId, blue.projectId);
  assert.deepEqual(byId(config.projects, red.projectId).lessons, ['red']);
  assert.deepEqual(byId(config.projects, blue.projectId).lessons, ['blue']);
  assert.deepEqual(ops.version(7), record);
  ops.saveConfig(putProject(config, { ...byId(config.projects, red.projectId), lessons: ['updated'] }));
  const reopened = open(root);
  assert.deepEqual(byId(reopened.engine.config.factories, 'blue').lessons, ['blue']);
  assert.deepEqual(byId(reopened.engine.config.factories, 'red').lessons, ['updated']);
  assert.deepEqual(reopened.version(7), record);
});

test('same-root profiles isolate dispatch, checks, lessons and undo, even on a raw configuration save', async t => {
  const ops = open(await temporaryRoot(t));
  const config = sharedDraft(ops);
  const original = config.factories[0];
  const lab = { id: 'lab', name: 'Lab', source: original.source, ref: 'main' };
  const draft = putProject(config, lab);
  const invalid = structuredClone(draft);
  invalid.factories[0].projectId = lab.id;
  assert.throws(() => ops.saveConfig(invalid), /picker/);
  assert.throws(() => putProject(draft, { ...lab, source: lab.source + '-other' }), /new project/);
  assert.throws(() => putProject(draft, { ...lab, name: 'stORE' }), /in use/);
  assert.throws(() => putProject(draft, { ...lab, ref: '--unsafe' }), /reference|local branch/);
  assert.throws(() => putProject(draft, { ...lab, tokenBudget: 0 }), /Unknown project/);
  assert.throws(() => ops.saveConfig({ ...draft, projects: [lab] }), /Missing/);
  assert.equal(ops.engine.config.revision, config.revision);
  const switched = switchProject(draft, original.id, lab.id);
  switched.factories[0].lessons = ['Stale duplicate field'];
  const saved = ops.saveConfig(switched);
  const factory = saved.factories[0];
  assert.equal(factory.lessons, undefined);
  assert.equal(node(factory, 'tests').argv, undefined);
  assert.equal(node(factory, 'brief').brief, '');
  await ops.enqueue({ revision: saved.revision, factoryId: factory.id, mode: 'preview', brief: 'New', criteria: 'Done' });
  const frozen = ops.items[0].snapshot;
  assert.doesNotMatch(JSON.stringify(frozen), /checkout adapter|Support returns|refunds.mjs|Cover returns|Stale duplicate/);
  const undo = ops.saveConfig({ revision: saved.revision, restoreRevision: config.revision, factories: [] });
  assert.deepEqual(undo.factories[0], original);
  const redo = ops.saveConfig({ revision: undo.revision, restoreRevision: saved.revision });
  assert.deepEqual(redo.factories[0], factory);
  assert.deepEqual(ops.items[0].snapshot.factory, factory);
});

test('reused workflows never execute old file rules or increase agent limits', async t => {
  const ops = open(await temporaryRoot(t));
  const draft = structuredClone(sharedDraft(ops));
  const original = draft.factories[0];
  Object.assign(byId(draft.agents, 'checkout'), { timeout: 40, maxCommands: 2 });
  const rule = { id: 'verifyStore', type: 'scenario', name: 'Contract',
    assertions: [{ operator: 'exists', path: 'store-only.json' }] };
  original.layers[3].nodes.push(rule);
  const saved = ops.saveConfig(saveBlock(draft, original, 'Writer and checks', 2, 3));
  const target = { source: join(ops.engine.root, 'other'), ref: 'main' };
  const next = ops.saveConfig(switchProject(saved, original.id, target));
  const f = next.factories[0];
  const writer = byId(next.agents, node(f, 'code').agentId);
  assert.equal(writer.timeout, 40);
  assert.equal(writer.maxCommands, 2);
  assert.equal(node(f, rule.id).needsProjectRule, true);
  assert.doesNotMatch(JSON.stringify(f), /store-only|refunds.mjs/);
  assert.throws(() => validateStart(f, 'New', 'Done', next.agents), /Contract/);
  assert(factoryHealth({ factory: f, agents: next.agents }).rows.some(row =>
    row.gap && row.action?.node?.id === rule.id));
  const copied = insertBlock(next, f.id, saved.blocks[0].id, f.layers.at(-2).id);
  assert.doesNotMatch(JSON.stringify(copied.factories[0]), /store-only|refunds.mjs|checkout/);
  const back = ops.saveConfig(switchProject(next, f.id, 'store'));
  assert.deepEqual(node(back.factories[0], rule.id), rule);
  validateStart(back.factories[0], 'Existing', 'Done', back.agents);
});

test('the bundled workflow is separate, and direct workspace changes clear private defaults', async t => {
  const ops = open(await temporaryRoot(t));
  const config = sharedDraft(ops);
  const f = config.factories[0];
  const draft = setWorkspace(f, join(ops.engine.root, 'new'), 'next');
  assert.equal(draft.projectId, undefined);
  assert.equal(draft.lessons, undefined);
  assert.equal(node(draft, 'brief').criteria, '');
  assert.deepEqual(node(draft, 'tests').checks, ['changes']);
  assert.equal(node(draft, 'tests').argv, undefined);
  const sample = ops.saveConfig(switchProject(config, f.id, ''));
  assert.deepEqual(sample.factories[0].layers, defaultConfig().factories[0].layers);
  assert.equal(sample.factories[0].lessons, undefined);
  const back = ops.saveConfig(switchProject(sample, f.id, 'store'));
  assert.deepEqual(back.factories[0], f);
});

test('relative paths saved by an older editor cannot prevent startup or become shared profiles', async t => {
  const root = await temporaryRoot(t);
  const legacy = defaultConfig();
  legacy.factories[0].source = 'unfinished-path';
  await writeFile(join(root, 'config.json'), JSON.stringify(legacy));
  const { config } = open(root).engine;
  assert.equal(config.factories[0].source, 'unfinished-path');
  assert.deepEqual(config.projects, []);
  assert.throws(() => putProject(config, { id: 'bad', name: 'Bad', source: 'unfinished-path' }), /absolute/);
});
