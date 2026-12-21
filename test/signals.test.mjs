import test from 'node:test';
import assert from 'node:assert/strict';
import { improvementSignals } from '../server/signals.mjs';

const fixture = () => ({
  id: 'test',
  mode: 'live',
  status: 'failed',
  brief: 'private text',
  criteria: 'private terms',
  started: '2026-12-01T10:00:00Z',
  finished: '2026-12-01T10:00:10Z',
  factory: {
    id: 'a',
    name: 'Factory',
    tokenBudget: 30,
    layers: [{ nodes: [{ id: 'w', name: 'private name', type: 'agent' }] }],
  },
  results: {
    w: {
      status: 'failed',
      prompt: 'private instructions',
      usage: { input_tokens: 32, output_tokens: 1, cached_input_tokens: 6 },
      error: 'Token budget reached. private error',
    },
  },
  events: Array.from({ length: 20 }, () => ({ nodeId: 'w', message: 'Running a workspace command' })),
});
test('signals are deterministic, privacy-preserving and separate filtered attempts', () => {
  const r = fixture();
  const tasks = improvementSignals(r);
  assert.deepEqual(
    tasks.map((t) => t.kind),
    ['budget', 'exploration'],
  );
  assert.deepEqual(improvementSignals(r), tasks);
  assert.doesNotMatch(JSON.stringify(tasks), /private/);
  r.results.w.commandsUsed = 0;
  assert.deepEqual(
    improvementSignals(r).map((t) => t.kind),
    ['budget'],
  );
  r.results.w.usage.input_tokens = null;
  assert(improvementSignals(r).some((t) => t.kind === 'telemetry'));
});
test('an environment error is not evidence of a failed baseline', () => {
  const r = fixture();
  r.results.w.failureClass = 'environment';
  const setup = () => improvementSignals(r).find((s) => s.kind === 'setup');
  assert.doesNotMatch(setup().evidence, /baseline/i);
  r.baseline = { status: 'passed' };
  assert.match(setup().evidence, /baseline passed/i);
  assert.doesNotMatch(JSON.stringify(setup()), /baseline failure|failed baseline|private/i);
  r.baseline.status = 'failed';
  r.results.w.failureClass = 'existing';
  assert.match(setup().evidence, /matched.*baseline/i);
});
test('preview, unfinished and stopped runs do not suggest work', () => {
  const r = fixture();
  for (const delta of [{ mode: 'preview' }, { finished: null }, { status: 'stopped' }])
    assert.deepEqual(improvementSignals({ ...r, ...delta }), []);
});
test('a healthy completion generates no recursive suggestion', () => {
  const r = fixture();
  Object.assign(r, { status: 'completed', events: [] });
  Object.assign(r.results.w, {
    status: 'completed',
    usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 3 },
  });
  assert.deepEqual(improvementSignals(r), []);
});

test('project review correction is actionable without exposing reviewer text, task text or paths', () => {
  const r = fixture();
  r.factory.source = 'private path';
  r.factory.layers[0].nodes[0].review = true;
  r.status = 'completed';
  r.results.w = {
    status: 'completed',
    text: 'PASS',
    previous: { status: 'failed', error: 'Review requested changes: private reason' },
  };
  const [finding] = improvementSignals(r);
  assert.equal(finding.kind, 'rework');
  assert.match(finding.evidence, /reviewer.*ultimately completed/);
  assert.doesNotMatch(JSON.stringify(finding), /private|Foundry/);
  delete r.results.w.previous;
  assert.deepEqual(improvementSignals(r), []);
});

test('failed assertions select a prevention strategy without copying the operator’s data', () => {
  const r = fixture();
  r.factory.source = 'private path';
  const node = r.factory.layers[0].nodes[0];
  node.type = 'scenario';
  for (const [operator, strategy] of [['jsonEquals', 'api'], ['protected', 'static'], ['includes', 'architecture']]) {
    node.assertions = [{ operator, path: 'private path', value: 'private literal', pointer: '/private' }];
    const [finding] = improvementSignals(r);
    assert.equal(finding.prevention.strategy, strategy);
    assert.doesNotMatch(JSON.stringify(finding), /private/);
  }
});
