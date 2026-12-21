import assert from 'node:assert/strict';
import test from 'node:test';
import { allNodes, byId, routedTemplate, starterAgents, validateConfig } from '../shared/blueprint.mjs';
import { RepairMemory, repairContext } from '../server/repair-memory.mjs';
import { chooseStrategy } from '../server/repair-strategy.mjs';

const time = seconds => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const patch = 'a'.repeat(64);

function example(i, kinds = ['targeted', 'replan'], check = '') {
  const factory = { ...routedTemplate(), source: 'project', ref: 'main', scope: ['src/', 'tests/'] };
  const results = {}, agents = structuredClone(starterAgents);
  const decision = { action: 'approve', nodeId: 'signoff', attempt: 1, patchId: patch, time: time(4) };
  const run = {
    factory, agents, id: 'run-' + i, checkout: 'physical-project', sourceRevision: 'revision-' + i,
    brief: 'Private job ' + i, criteria: 'Private criteria', mode: 'live', status: 'completed',
    started: time(0), finished: time(6 + i), checkpoint: patch, results, repairs: 0,
    feedback: [], approval: decision, decisions: [decision], repairMemory: { runs: 0, groups: [] },
  };
  for (const node of allNodes(factory)) {
    results[node.id] = {
      status: node.id === 'docsPatch' ? 'skipped' : 'completed',
      started: time(2), finished: time(3), attempt: 1,
      matchedEdges: factory.edges.filter(edge => edge.to === node.id && edge.from !== 'docsPatch'),
    };
  }
  Object.assign(results.code, {
    started: time(0), finished: time(1), inputs: [{ id: 'planJob' }],
    usage: { input_tokens: 18, output_tokens: 2 },
  });
  results.planJob.usage = { input_tokens: 8, output_tokens: 2 };
  results.tests.testCounts = { tests: 3 };
  results.review.text = 'PASS';
  results.review.verdict = 'PASS';
  Object.assign(results.signoff, { started: time(3), finished: time(5), decision, patchId: patch });
  results.handoff.patchId = patch;
  const fromId = check ? 'tests' : 'review';
  if (check === 'command') {
    const tests = byId(allNodes(factory), 'tests');
    tests.checks.push('command');
    tests.argv = ['node', '--test', 'test/pricing.test.mjs'];
    results.tests.testCounts.command = 1;
  }
  for (const kind of kinds) {
    const entry = { to: 'code', fromIds: [fromId], message: 'Private review', attempt: ++results.code.attempt };
    results[fromId].failedCheck = check;
    const context = repairContext(run, entry, !check);
    delete results[fromId].failedCheck;
    entry.strategy = { context, kind, patchId: 'b'.repeat(64), round: ++run.repairs };
    run.feedback.push(entry);
    results.code.feedback = entry;
  }
  return run;
}

function context(run) {
  return { factory: run.factory, agents: run.agents, sourceRevision: run.sourceRevision, checkout: run.checkout };
}

function trained() {
  const memory = new RepairMemory();
  for (const i of [1, 2]) memory.record(example(i));
  return memory;
}

test('only the matching checkout, workflow, roles, scope, configured ref and reset generation contribute', () => {
  const memory = trained();
  const fresh = context(example(3));
  const result = memory.snapshot(fresh);
  assert.equal(result.runs, 2);
  assert.equal(result.groups[0].preferred, 'replan');
  assert.doesNotMatch(JSON.stringify(result), /Private|physical-project|revision-|project|instructions/);
  for (const change of [
    r => r.checkout = 'clone-at-the-same-path',
    r => r.factory.projectId = 'different-profile-at-same-root',
    r => r.factory.scope = ['src/'],
    r => r.factory.ref = 'release',
    r => r.factory.id = 'copy',
    r => r.factory.repairMemoryId = 'reset',
    r => r.factory.layers[2].nodes[0].instructions = 'New role',
    r => r.agents[1].model = 'new-model',
    r => r.agents[2].prompt = 'New review policy',
    r => r.factory.layers[4].nodes[0].checks = ['changes'],
    r => { r.factory.source = ''; r.sourceRevision = 'starter-v1'; },
  ]) {
    const draft = structuredClone(fresh);
    change(draft);
    assert.equal(memory.snapshot(draft).runs, 0, String(change));
  }
  fresh.factory.scope.reverse();
  fresh.factory.name = 'Renamed';
  fresh.factory.layers[2].nodes[0].position = { x: 92, y: 40 };
  fresh.factory.tokenBudget = 200000;
  fresh.agents.reverse();
  assert.deepEqual(memory.snapshot(fresh), result);
  for (const change of [
    r => delete r.checkout,
    r => r.factory.learnRepairs = false,
    r => r.factory.repairMode = 'direct',
    r => r.factory.maxRepairs = 0,
    r => r.factory.repair = false,
  ]) {
    const draft = structuredClone(fresh);
    change(draft);
    assert.equal(memory.snapshot(draft), undefined);
  }
});

test('only an attributable change with a fresh verified approval earns a win', () => {
  for (const invalidate of [
    r => r.mode = 'preview',
    r => r.status = 'waiting',
    r => r.status = 'rejected',
    r => r.status = 'stopped',
    r => r.budgetStop = true,
    r => r.retryCount = 1,
    r => delete r.approval,
    r => delete r.feedback[0].strategy,
    r => r.feedback[0].strategy.patchId = patch,
    r => r.results.code.feedback = { message: 'Manual override' },
    r => r.results.signoff.attempt++,
    r => r.results.review.text = 'REVISE',
    r => r.results.review.matchedEdges = [{ from: 'docsPatch', when: 'success' }],
    r => r.results.handoff.patchId = 'c'.repeat(64),
    r => r.results.tests.testCounts.tests = 0,
    r => r.factory.fullVerification = true,
    r => r.baseline = { status: 'failed' },
    r => r.factory.learnRepairs = false,
  ]) {
    const memory = new RepairMemory(), run = example(1, ['replan']);
    invalidate(run);
    memory.record(run);
    const next = context(run);
    next.factory.learnRepairs = true;
    assert.equal(memory.snapshot(next).runs, 0, String(invalidate));
  }
});

test('a green sibling cannot cover a skipped or empty failing suite', () => {
  for (const check of ['command', 'syntax']) {
    const memory = new RepairMemory(), run = example(1, ['redesign'], check);
    if (check === 'command') run.results.tests.testCounts.command = 0;
    else run.results.tests.skippedChecks = ['syntax'];
    memory.record(run);
    assert.equal(memory.snapshot(context(run)).runs, 0);
    if (check === 'command') run.results.tests.testCounts.command = 2;
    else run.results.tests.skippedChecks = [];
    memory.record(run);
    assert.equal(memory.snapshot(context(run)).runs, 1);
  }
});

test('exact replays do not multiply evidence, and eight newer jobs age out a preference', () => {
  const memory = new RepairMemory();
  const first = example(1), replay = example(2);
  replay.brief = first.brief;
  for (const run of [first, first, replay]) memory.record(run);
  const query = context(first);
  const group = () => memory.snapshot(query).groups[0];
  assert.equal(group().preferred, undefined);
  assert.deepEqual(group().evidence.map(e => e.id), [replay.id, replay.id]);
  memory.record(example(3));
  assert.equal(group().preferred, 'replan');
  for (let i = 4; i <= 11; i++) memory.record(example(i, ['targeted']));
  assert.equal(memory.snapshot(query).runs, 8);
  assert.deepEqual(group().tactics, [{ kind: 'targeted', wins: 8, misses: 0 }]);
  assert.equal(group().preferred, undefined);
});

test('a fresh matched rejection suspends a preference without rewriting an earlier snapshot', () => {
  const memory = trained(), failed = example(3, ['replan']);
  const query = context(failed);
  const frozen = memory.snapshot(query);
  failed.status = 'failed';
  failed.results.review.status = 'failed';
  failed.results.review.verdict = 'REVISE';
  const blocker = failed.feedback[0].strategy.context;
  failed.recoveryStop = { context: { ...blocker, route: 'different' } };
  memory.record(failed);
  assert.deepEqual(memory.snapshot(query), frozen);
  failed.recoveryStop.context = blocker;
  memory.record(failed);
  assert.equal(memory.snapshot(query).groups[0].preferred, undefined);
  assert.equal(memory.snapshot({ ...query, started: time(8) }).groups[0].preferred, 'replan');
  assert.equal(frozen.groups[0].preferred, 'replan');
  memory.invalidate(failed);
  assert.deepEqual(memory.snapshot(query), frozen);
});

test('a preference never overrides the current route, reviewer evidence, planner inputs or token reserve', () => {
  const run = example(3, []);
  const writer = byId(allNodes(run.factory), 'code');
  const entry = { to: 'code', fromIds: ['review'], message: 'New finding' };
  run.results.review.verdict = 'REVISE';
  run.repairMemory = trained().snapshot(context(run));
  const choose = () => chooseStrategy(run, writer, entry, 2, true);
  assert.equal(choose().kind, 'replan');
  run.results.tests.testCounts.tests = 0;
  assert.equal(choose().kind, 'targeted');
  run.results.tests.testCounts.tests = 5;
  run.results.code.inputs = [];
  assert.equal(choose().learning.applied, false);
  run.results.code.inputs = [{ id: 'planJob' }];
  run.budgetLimit = 100;
  run.factory.reviewReserve = 40;
  run.tokensRemaining = 80;
  assert.equal(choose().kind, 'targeted');
  assert.match(choose().learning.note, /budget/);
  run.tokensRemaining = 81;
  assert.equal(choose().kind, 'replan');
  run.results.review.matchedEdges = [{ from: 'docsPatch', when: 'success' }];
  assert.equal(choose().kind, 'targeted');
});

test('learning configuration validates types and isolates new memory generations', () => {
  const config = { factories: [routedTemplate()], agents: structuredClone(starterAgents), revision: 1 };
  const f = config.factories[0];
  f.learnRepairs = 'no';
  assert.throws(() => validateConfig(config), /learn from past repairs/);
  f.learnRepairs = true;
  f.repairMemoryId = '../bad';
  assert.throws(() => validateConfig(config), /history identifier/);
  f.repairMemoryId = 'new-epoch';
  validateConfig(config);
});

test('a learned first repair that fails still changes tactics; it never buys another planner call', () => {
  const run = example(3, []);
  const writer = byId(allNodes(run.factory), 'code');
  run.results.review.verdict = 'REVISE';
  run.repairMemory = trained().snapshot(context(run));
  for (const expected of ['replan', 'simplify', 'redesign']) {
    const entry = { to: 'code', fromIds: ['review'], message: 'Another blocker' };
    entry.strategy = chooseStrategy(run, writer, entry, 3, true);
    assert.equal(entry.strategy.kind, expected);
    run.feedback.push(entry);
    run.repairs++;
  }
  assert.equal(run.feedback.filter(f => f.strategy.plannerId).length, 1);
});

test('a tie keeps the default, and a winning writer-only tactic does not invoke a planner', () => {
  const memory = new RepairMemory();
  const run = example(5, []);
  run.results.review.verdict = 'REVISE';
  const choose = () => {
    run.repairMemory = memory.snapshot(context(run));
    return chooseStrategy(run, byId(allNodes(run.factory), 'code'),
      { to: 'code', fromIds: ['review'], message: 'Mismatch' }, 2, true);
  };
  for (const i of [1, 2]) memory.record(example(i, ['targeted', 'redesign']));
  assert.equal(choose().kind, 'redesign');
  assert.equal(choose().plannerId, undefined);
  for (const i of [3, 4]) memory.record(example(i, ['targeted', 'replan']));
  assert.equal(choose().kind, 'targeted');
  assert.equal(choose().learning.applied, false);
});
