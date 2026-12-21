import test from 'node:test';
import assert from 'node:assert/strict';
import { allNodes, byId, routedTemplate, starterAgents, validateConfig } from '../shared/blueprint.mjs';
import { chooseStrategy, repairGuidance } from '../server/repair-strategy.mjs';

function trace() {
  const factory = routedTemplate();
  factory.maxRepairs = 3;
  const usage = n => ({input_tokens:n, output_tokens:0, cached_input_tokens:n});
  const run = {
    factory, agents: structuredClone(starterAgents), feedback: [], repairs: 0,
    results: {
      planJob: { status: 'completed', usage:usage(10) },
      code: { status:'completed', usage:usage(20), inputs:[{id:'planJob'}], matchedEdges:[{from:'planJob'}] },
      tests: { failedCheck:'syntax' },
      review: { status:'failed' },
    },
  };
  const writer = byId(allNodes(factory), 'code');
  function block(patch, message, from = 'review', single = true) {
    run.checkpoint = patch;
    const entry = { to:'code', fromIds:[from], message };
    entry.strategy = chooseStrategy(run, writer, entry, factory.maxRepairs, single);
    run.feedback.push(entry);
    run.repairs++;
    return entry.strategy;
  }
  return { run, block };
}

test('failure identity separates checks in the same node, not successive examples from one reviewer', () => {
  const { run, block } = trace();
  assert.equal(block('a', 'syntax', 'tests').kind, 'targeted');
  run.results.tests.failedCheck = 'command';
  assert.equal(block('b', 'test failed', 'tests').signal, 'changed');
  run.results.tests.failedCheck = 'syntax';
  assert.equal(block('c', 'new syntax error', 'tests').kind, 'replan');
  const other = trace();
  other.block('a', 'misses boundary');
  assert.equal(other.block('b', 'wrong branch').signal, 'recurring');
  assert.equal(other.block('c', 'wrong branch').kind, 'simplify');
});

test('a frozen patch, a cycle and repeated diagnostics change course even if other signals differ', () => {
  const frozen = trace();
  frozen.block('a', 'one');
  assert.equal(frozen.block('a', 'two', 'tests').signal, 'unchanged');
  const cycle = trace();
  cycle.block('a', 'one');
  cycle.block('b', 'two', 'tests');
  assert.equal(cycle.block('a', 'three').signal, 'cycle');
  const same = trace();
  same.block('a', 'one');
  assert.equal(same.block('b', 'one').signal, 'repeat');
});

test('never replan through a skipped, filtered, disconnected, reviewing or shared role', () => {
  for (const setup of [
    r => { r.results.planJob.status = 'skipped'; },
    r => { r.results.code.inputs = []; },
    r => { r.results.code.matchedEdges = []; },
    r => { r.factory.layers[1].nodes[0].review = true; },
    r => { r.agents[0].access = 'workspace-write'; },
    r => { r.factory.layers[1].nodes.push({id:'other'}); },
    r => { r.factory.layers[2].nodes.push({id:'other'}); },
  ]) {
    const { run, block } = trace();
    setup(run);
    block('a','one');
    const next = block('b','two');
    assert.equal(next.kind, 'redesign');
    assert.equal(next.plannerId, undefined);
  }
  const { run, block } = trace();
  block('a','one');
  run.feedback.push({to:'otherCode', message:'unrelated feedback', strategy:{round:1}});
  assert.equal(block('b','two','review',false).kind, 'redesign');
  assert.doesNotMatch(repairGuidance(run, run.feedback.at(-1)), /unrelated feedback/);
});

test('reserve and observed costs determine whether to replan, without double-counting cached input', () => {
  for (const [remaining, kind, compact] of [[81,'replan',false],[75,'redesign',true],[59,'redesign',true]]) {
    const { run, block } = trace();
    run.budgetLimit = 200;
    run.factory.reviewReserve = 40;
    run.tokensRemaining = remaining;
    block('a', 'first');
    const next = block('b','second');
    assert.equal(next.kind, kind);
    assert.equal(next.compact, compact);
    assert.equal(next.available, remaining-40);
    assert.equal(next.priorCost, 20);
  }
});

test('a green upstream test suite contradicted by review triggers an independent reference check immediately', () => {
  for (const [status, count, linked, signal] of [['completed', 21, true, 'coverage'],
    ['skipped', 21, true, 'first'], ['completed', 0, true, 'first'], ['completed', 21, false, 'first']]) {
    const { run, block } = trace();
    run.results.review = { verdict:'REVISE', matchedEdges:linked ? [{from:'tests'}] : [] };
    run.results.tests = { status, testCounts:{command:count} };
    const strategy = block('a','wrong behavior');
    assert.equal(strategy.signal, signal);
    if (signal === 'coverage') {
      assert.equal(strategy.passingTests, 21);
      assert.match(repairGuidance(run, run.feedback[0]), /reference/);
    }
  }
});

test('strategy configuration is optional, validated and never expands the repair limit', () => {
  const factory = routedTemplate();
  const config = { factories:[factory], agents:structuredClone(starterAgents), revision:1 };
  validateConfig(config);
  for (const repairMode of ['direct','adaptive']) {
    factory.repairMode = repairMode;
    validateConfig(config);
    assert.equal(factory.maxRepairs, 2);
  }
  factory.repairMode = 'forever';
  assert.throws(() => validateConfig(config), /adaptive or direct/);
});
