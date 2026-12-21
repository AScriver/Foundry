import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { Operations, userTask } from '../server/operations.mjs';
import { byId, allNodes, validateConfig, validateStart } from '../shared/blueprint.mjs';
import { edgesFor } from '../shared/graph.mjs';
import { forkVersion, saveBlock, insertBlock } from '../shared/library.mjs';
import { putProject } from '../shared/projects.mjs';

async function fixture(t, resolve) {
  const base = await realpath(tmpdir()),
    root = await mkdtemp(join(base, 'foundry-operations-'));
  const engine = new FactoryEngine(root, {
    delay: 1,
    runCodex: async () => {
      throw Error('No inference in queue tests');
    },
  });
  t.after(async () => {
    if (engine.active) {
      const job = engine.active;
      engine.action(job.r.id, 'stop');
      await job.done;
    }
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { force: true, recursive: true, maxRetries: 3 });
  });
  const ops = new Operations(engine, resolve),
    { revision, factories } = engine.config;
  const task = {
    factoryId: factories[0].id,
    revision,
    mode: 'preview',
    brief: 'Do the work',
    criteria: 'Check output',
  };
  return { ops, engine, task };
}
async function decide(engine) {
  const job = engine.active;
  const end = Date.now() + 4000;
  while (job.r.status === 'running' && Date.now() < end) await delay(4);
  assert.equal(job.r.status, 'waiting');
  engine.action(job.r.id, 'approve', job.r.gate);
  await job.done;
  assert.equal(job.r.status, 'completed');
}
test('a paused queue survives restart and pins settings; a gate holds dispatch while a draft changes', async (t) => {
  const { ops, task, engine } = await fixture(t);
  const old = structuredClone(engine.config);
  await ops.enqueue(task);
  await assert.rejects(() => ops.enqueue(task), /already queued/);
  await ops.enqueue({ ...task, brief: 'Second' });
  const resumed = new Operations(engine);
  assert.equal(resumed.state().running, false);
  const first = resumed.state().items.at(-1);
  resumed.command({ action: 'first', id: first.id });
  resumed.command({ action: 'start' });
  assert.equal(engine.active.r.brief, 'Second');
  const edit = structuredClone(old);
  edit.agents[0].prompt = 'Changed for later';
  resumed.saveConfig(edit);
  assert.equal(engine.active.r.agents[0].prompt, old.agents[0].prompt);
  resumed.tick();
  assert.equal(resumed.state().items.length, 1);
  await decide(engine);
  resumed.tick();
  assert.equal(engine.active.r.brief, task.brief);
  assert.equal(engine.active.r.revision, old.revision);
  assert.equal(engine.active.r.agents[0].prompt, old.agents[0].prompt);
  await decide(engine);
  assert.equal(resumed.state().items.length, 0);
  assert.equal(resumed.running, false);
});
test('future jobs do not dispatch prematurely; resume or remove is explicit', async (t) => {
  const { ops, task, engine } = await fixture(t);
  await ops.enqueue({ ...task, notBefore: new Date(Date.now() + 60000).toISOString() });
  ops.command({ action: 'start' });
  ops.tick();
  assert.ok(!engine.active);
  const id = ops.state().items[0].id;
  const restored = new Operations(engine);
  assert.equal(restored.running, false);
  restored.command({ action: 'remove', id });
  assert.equal(restored.state().items.length, 0);
});
test('saved versions restore privately, label without rewriting config and preserve tasks', async (t) => {
  const { ops, task, engine } = await fixture(t);
  const next = structuredClone(engine.config);
  next.agents[0].prompt = 'Edited';
  next.cases = [{ id: 'example', name: 'Replay', brief: task.brief, criteria: task.criteria }];
  ops.saveConfig(next);
  const versions = ops.publish({ revision: task.revision, label: 'Before edits' });
  assert.equal(versions.length, 2);
  assert.equal(versions[1].label, 'Before edits');
  const copy = forkVersion(engine.config, ops.version(task.revision).config, task.factoryId);
  const saved = ops.saveConfig(copy.next),
    factory = byId(saved.factories, copy.id);
  const role = byId(saved.agents, allNodes(factory).find((n) => n.type === 'agent').agentId);
  assert.notEqual(role.id, next.agents[0].id);
  assert.notEqual(role.prompt, 'Edited');
  assert.deepEqual(saved.cases, next.cases);
  assert.equal(saved.agents[0].prompt, 'Edited');
  assert.throws(() => ops.saveConfig(next), /another tab/);
});
test('manual blocks remap node, context, repair and edge IDs on insertion', async (t) => {
  const { engine } = await fixture(t);
  const config = structuredClone(engine.config),
    f = config.factories[0];
  f.edges = edgesFor(f);
  const tests = byId(allNodes(f), 'tests');
  tests.repairTo = 'code';
  tests.contextIds = ['code', 'planJob'];
  const saved = saveBlock(config, f, 'Build & verify', 2, 3);
  const result = insertBlock(saved, f.id, saved.blocks[0].id, f.layers.at(-2).id);
  validateConfig(result);
  const updated = result.factories[0],
    writer = updated.layers[4].nodes[0],
    check = updated.layers[5].nodes[0];
  assert.notEqual(writer.id, 'code');
  assert.deepEqual(check.contextIds, [writer.id]);
  assert.equal(check.repairTo, writer.id);
  assert.ok(updated.edges.some((e) => e.from === writer.id && e.to === check.id));
  assert.throws(() => validateStart(updated, 'A', 'B', result.agents), /unreachable|no path/);
});
test('paired queue is atomic, paused and uses exactly the two immutable versions', async (t) => {
  const { ops, task, engine } = await fixture(t);
  const edited = structuredClone(engine.config);
  edited.factories[0].lessons = ['Test boundaries.'];
  ops.saveConfig(edited);
  const payload = { ...task, revisions: [task.revision, engine.config.revision] };
  const state = await ops.pair(payload);
  assert.ok(!engine.active);
  assert.equal(state.running, false);
  assert.deepEqual(
    state.items.map((i) => i.revision),
    payload.revisions,
  );
  await assert.rejects(() => ops.pair(payload), /already queued/);
  assert.equal(ops.items.length, 2);
  assert.deepEqual(ops.items[1].snapshot.factory.lessons, edited.factories[0].lessons);
  assert.equal(ops.items[0].snapshot.factory.lessons, undefined);
});
test('unpinned client snapshots are stripped; source changes block pairs and single live submissions', async (t) => {
  const { ops, task, engine } = await fixture(t, async (_, ref) =>
    ref === 'HEAD' ? 'a'.repeat(40) : 'b'.repeat(40),
  );
  const edit = structuredClone(engine.config);
  edit.factories[0].ref = 'other';
  ops.saveConfig(edit);
  await assert.rejects(
    () => ops.pair({ ...task, revisions: [task.revision, engine.config.revision], mode: 'live' }),
    /different commits/,
  );
  await assert.rejects(
    () => ops.enqueue({ ...task, mode: 'live', revision: engine.config.revision, sourceRevision: 'a'.repeat(40) }),
    /changed after/,
  );
  assert.equal(ops.items.length, 0);
  assert.equal(userTask({ ...task, snapshot: 'hidden' }).snapshot, undefined);
});
test('waiting reviews release the queue for other projects, not for the same project', async (t) => {
  const { ops, engine, task } = await fixture(t);
  const { next, id } = forkVersion(engine.config, engine.config, task.factoryId);
  const other = byId(next.factories, id);
  other.source = join(engine.root, 'another-project');
  byId(allNodes(other), 'tests').checks = ['changes'];
  const { revision } = ops.saveConfig(next);
  await ops.enqueue({ ...task, revision });
  await ops.enqueue({ ...task, revision, brief: 'Also first project' });
  await ops.enqueue({ ...task, revision, factoryId: id });
  ops.command({ action: 'start' });
  const first = engine.active;
  const end = Date.now() + 4000;
  while (first.r.status === 'running' && Date.now() < end) await delay(4);
  assert.equal(first.r.status, 'waiting');
  ops.tick();
  assert.ok(engine.parked.has(first.r.id));
  assert.equal(engine.active.r.factory.id, id);
  await decide(engine);
  ops.tick();
  assert.ok(!engine.active);
  assert.equal(ops.state().items.length, 1);
  engine.action(first.r.id, 'approve', first.r.gate);
  await first.done;
  ops.tick();
  assert.equal(engine.active.r.brief, 'Also first project');
  await decide(engine);
  assert.equal(engine.parked.size, 0);
  assert.equal(engine.history.filter((r) => r.status === 'completed').length, 3);
});
test('queue review cannot silently start a changed list', async (t) => {
  const { task, ops } = await fixture(t);
  await ops.enqueue(task);
  assert.throws(() => ops.command({ action: 'start', entries: [] }), /queue changed/);
  assert.equal(ops.running, false);
});
test('an unchanged baseline failure blocks without paying for a repair', async (t) => {
  const { task, engine, ops } = await fixture(t);
  const baseline = {
    status: 'failed',
    results: [{ nodeId: 'tests', check: 'tests', ok: false, output: 'old failure' }],
  };
  const { root } = engine;
  let writes = 0;
  const runner = new FactoryEngine(root, {
    prepareWorkspace: async () => ({ cwd: root, revision: 'starter-v1' }),
    runCodex: async ({ access }) => {
      if (access === 'workspace-write') writes++;
      return { text: 'PASS' };
    },
    runCheck: async (_, check) => {
      if (check === 'tests') throw Error('old failure');
      return 'Passed';
    },
    createPatch: async () => 'fixture patch',
  });
  const queue = new Operations(runner);
  await queue.enqueue({ ...task, mode: 'live' }, baseline);
  queue.command({ action: 'start' });
  const job = runner.active;
  await job.done;
  assert.equal(job.r.status, 'failed');
  assert.equal(job.r.results.tests.failureClass, 'existing');
  assert.equal(writes, 1);
  assert.equal(job.r.repairs, 0);
});

test('live comparisons bind each trusted baseline to its saved factory and commit before appending either task', async t => {
  const { Baselines } = await import('../server/baselines.mjs');
  const { setWorkspace } = await import('../shared/blueprint.mjs');
  const revision = 'a'.repeat(40);
  let head = revision;
  const { engine, ops, task } = await fixture(t, async () => head);
  const source = join(engine.root, 'project');
  const start = setWorkspace(engine.config.factories[0], source, 'main');
  start.requireApproval = true;
  const normal = ops.saveConfig({ ...engine.config, factories: [start] }).revision;
  const project = engine.config.projects[0];
  const saved = settings => ops.saveConfig(putProject(engine.config, { ...project, ...settings }));
  const verification = { kind: 'node', project: 'package.json', restore: false, build: false };
  const { revision: leftVersion, factories: [left] } = saved({ verification });
  const { revision: rightVersion, factories: [right] } = saved({ verification: { ...verification, build: true } });
  saved({}); // Removing verification must not replace either frozen snapshot.
  const registry = new Baselines();
  const record = (factory, tests, status = 'passed') => registry.remember(factory, {
    revision,
    baseline: {
      status,
      results: [{ check: 'profile', ok: status === 'passed', tests }],
      projectVerification: { passed: true, tests, skipped: 0, built: factory.verification.build, sourceRevision: revision },
    },
  });
  const ids = [record(left, 2), record(right, 4)];
  const resolve = proof => registry.resolve(proof);
  const payload = { ...task, revisions: [leftVersion, rightVersion], mode: 'live' };
  const submit = baselineIds => ops.pair({ ...payload, baselineIds }, resolve);
  await assert.rejects(submit(undefined), /separate trusted baseline/);
  await assert.rejects(submit([ids[0], 'unregistered']), /expired or not found/);
  await assert.rejects(submit([ids[0], ids[0]]), /separate trusted baseline/);
  await assert.rejects(submit([...ids].reverse()), /Factory or checks changed/);
  await assert.rejects(submit([ids[0], record(right, 4, 'failed')]), /trusted project baseline/);
  head = 'b'.repeat(40);
  await assert.rejects(submit(ids), /Source revision does not match/);
  assert.equal(ops.items.length, 0);
  head = revision;
  await submit(ids);
  assert.deepEqual(ops.items.map(i => i.baseline.projectVerification.tests), [2, 4]);
  assert.equal(ops.running, false);
  await ops.pair({ ...payload, mode: 'preview' });
  await ops.pair({
    ...payload, brief: 'Mixed pair', revisions: [normal, rightVersion], baselineIds: [null, ids[1]],
  }, resolve);
  assert.deepEqual(ops.items.slice(2).map(i => i.baseline?.projectVerification.tests), [undefined, undefined, undefined, 4]);
  assert.equal(engine.active, null);
});
