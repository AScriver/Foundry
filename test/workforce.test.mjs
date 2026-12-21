import test from 'node:test';
import assert from 'node:assert/strict';
import { workforce } from '../shared/workforce.mjs';

const agents = [
  { id: 'a', name: 'Builder', access: 'workspace-write', maxCommands: 20, timeout: 600 },
  { id: 'b', name: 'Reviewer', access: 'read-only', model: '', effort: '' },
  { id: 'unused' },
];
const factory = {
  tokenBudget: 100, reviewReserve: 15,
  layers: [
    { id: 'one', name: 'Create', nodes: [
      { id: 'build', type: 'agent', agentId: 'a' },
      { id: 'check', type: 'check' },
    ] },
    { id: 'two', name: 'Refine', nodes: [
      { id: 'polish', type: 'agent', agentId: 'a' },
      { id: 'review', type: 'agent', agentId: 'b', review: true },
    ] },
  ],
};
const live = (results, extra) => ({ mode: 'live', factory, agents, results, ...extra });
const measured = (n) => ({
  status: 'completed', usage: { input_tokens: n, cached_input_tokens: n, output_tokens: 1 },
});

test('groups by assigned profile, preserving individual layer and review roles', () => {
  const plan = workforce({ factory, agents });
  assert.equal(plan.profiles, 2);
  assert.equal(plan.assignments, 3);
  assert.equal(plan.reserve, 15);
  const [builder, reviewer] = plan.lanes;
  assert.deepEqual(builder.tasks.map(t => [t.layerId, t.node.id]), [['one', 'build'], ['two', 'polish']]);
  assert.equal(builder.agent.maxCommands, 20);
  assert.equal(builder.agent.access, 'workspace-write');
  assert.equal(reviewer.tasks[0].node.review, true);
  assert.equal(reviewer.agent.access, 'read-only');
  assert.equal(plan.usage.tokens, null);
});

test('empty, uncapped and unresolved assignments do not create profiles', () => {
  const empty = workforce({ factory: { layers: [], tokenBudget: 0 } });
  assert.deepEqual(empty.lanes, []);
  assert.equal(empty.limit, null);
  const missing = workforce({ factory, agents: [] });
  assert.equal(missing.profiles, 0);
  assert.equal(missing.assignments, 0);
  assert.equal(missing.unassigned, 3);
  assert.equal(missing.lanes[0].tasks.length, 3);
});

test('live and historical snapshots never borrow current profiles or layers', () => {
  const run = live({ build: { status: 'running' } }, { agents: [agents[0]] });
  const project = () => workforce({ run, factory: { layers: [] }, agents: [{ id: 'a', name: 'Changed' }, agents[1]] });
  const first = project();
  assert.equal(first.lanes[0].agent.name, 'Builder');
  assert.equal(first.unassigned, 1);
  assert.equal(first.lanes[0].tasks[0].status, 'running');
  run.results.build = measured(5);
  assert.equal(project().lanes[0].tasks[0].status, 'completed');
  assert.equal(project().balance, 94);
});

test('undispatched steps are queued only while the run can still advance', () => {
  const run = live({ build: measured(1) }, { invalidated: { polish: measured(2) } });
  for (const status of ['running', 'paused', 'waiting', 'failed', 'stopped', 'rejected', 'interrupted', 'completed']) {
    run.status = status;
    const [builder, reviewer] = workforce({ run }).lanes;
    assert.deepEqual(builder.tasks.map(task => task.status), ['completed', 'invalidated'], status);
    const active = ['running', 'paused', 'waiting'].includes(status);
    assert.equal(reviewer.tasks[0].status, active ? 'queued' : 'Not run', status);
  }
});

test('reconciles failures, retries and invalidations, ignoring skipped and refused dispatches', () => {
  const run = live({
    build: { ...measured(9), previous: { status: 'skipped', previous: { ...measured(19), status: 'failed' } } },
    check: measured(500),
    review: { budgetRejected: true, previous: { error: 'Token budget reached. Stop', previous: measured(4) } },
  }, { invalidated: { build: measured(500), polish: measured(29) }, budgetLimit: 120 });
  const plan = workforce({ run });
  assert.equal(plan.lanes[0].tasks[1].status, 'invalidated');
  assert.deepEqual(plan.lanes.map(l => l.usage.tokens), [60, 5]);
  assert.equal(plan.usage.attempts, 4);
  assert.equal(plan.usage.tokens, 65);
  assert.equal(plan.balance, 55);
  assert.equal(workforce({ run: live({ build: measured(99) }) }).balance, 0);
  assert.equal(workforce({ run: live({ build: measured(101) }) }).balance, -2);
});

test('missing, partial, invalid and pending usage never yield an exact balance', () => {
  for (const build of [
    { status: 'failed' }, { usage: { input_tokens: 3, output_tokens: -1 } },
    { ...measured(1), meterPending: true }, { ...measured(1), usagePartial: true },
    { ...measured(1), status: 'running' },
  ]) {
    const plan = workforce({ run: live({ build, polish: measured(4) }) });
    assert.equal(plan.balance, null);
    assert.ok(plan.lanes[0].usage.partial || plan.lanes[0].usage.pending);
    assert.equal(plan.usage.tokens, build.usage?.output_tokens === 1 ? 7 : 5);
  }
  assert.equal(workforce({ run: live({ build: {} }) }).usage.tokens, null);
  assert.equal(workforce({ run: live({ build: measured(3) }, { usagePartial: true }) }).balance, null);
});

test('run-only partial flags qualify failed and interrupted profile totals across retries', () => {
  const run = live({
    build: { ...measured(11), status: 'failed' },
    review: measured(3),
  }, { usagePartial: true, status: 'failed' });
  const plan = workforce({ run });
  assert.equal(plan.usage.partial, true);
  assert.equal(plan.balance, null);
  assert.equal(plan.lanes[0].usage.tokens, 12);
  assert.deepEqual(plan.lanes.map(l => l.usage.partial), [true, false]);

  run.results.review.previous = { ...measured(2), status: 'interrupted' };
  assert.deepEqual(workforce({ run }).lanes.map(l => l.usage.partial), [true, true]);
  run.results.review.previous.usagePartial = true;
  assert.deepEqual(workforce({ run }).lanes.map(l => l.usage.partial), [false, true]);
});

test('unattributed run-only uncertainty qualifies measured lanes but not idle ones', () => {
  const run = live({ build: measured(3) }, { usagePartial: true });
  assert.deepEqual(workforce({ run }).lanes.map(l => l.usage.partial), [true, false]);
});

test('previews expose simulated statuses but no measurements', () => {
  const plan = workforce({ run: live({ build: measured(9) }, { mode: 'preview' }) });
  assert.equal(plan.simulated, true);
  assert.equal(plan.lanes[0].tasks[0].status, 'completed');
  assert.equal(plan.lanes[0].usage.tokens, null);
  assert.equal(plan.usage.tokens, null);
  assert.equal(plan.balance, null);
});
