import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateImprovement } from '../server/improvement-evidence.mjs';

// Synthetic version of the routed project run, augmented with gate verification.
function fixture(docs = false) {
  const check = docs ? 'docsPatch' : 'tests';
  const layers = [
    [{ id: 'brief', type: 'input' }],
    [{ id: 'code', type: 'agent', agentId: 'builder' }],
    [{ id: 'classify', type: 'condition', target: 'docs' }],
    [
      { id: 'tests', type: 'check', checks: ['changes', 'syntax', 'command'], argv: ['node', '--test'] },
      { id: 'docsPatch', type: 'check', checks: ['changes'] },
    ],
    [{ id: 'review', type: 'agent', agentId: 'audit', review: true }],
    [{ id: 'signoff', type: 'gate' }],
    [{ id: 'handoff', type: 'output' }],
  ].map((nodes) => ({ nodes }));
  const time = (s) => new Date(s * 1000).toISOString();
  const patchId = 'a'.repeat(64), sourceRevision = 'b'.repeat(40);
  const decision = { nodeId: 'signoff', attempt: 1, action: 'approve', time: time(11), waitMs: 500 };
  const route = ['brief', 'code', 'classify', check, 'review', 'signoff', 'handoff'];
  const results = { [docs ? 'tests' : 'docsPatch']: { status: 'skipped' } };
  route.forEach((id, i) => {
    results[id] = {
      status: 'completed', attempt: 1, started: time(i * 2), finished: time(i * 2 + 1),
      matchedEdges: i ? [{ from: route[i - 1], to: id }] : [],
    };
  });
  results.classify.branch = docs ? 'yes' : 'no';
  results.code.usage = results.review.usage = { input_tokens: 100, output_tokens: 10 };
  results.review.text = 'Verified.\nPASS';
  results.signoff.decision = { ...decision };
  results.signoff.patchId = results.handoff.patchId = patchId;
  results.signoff.verification = { passed: true, tests: 8, skipped: 0, sourceRevision, patchId, built: true };
  return {
    mode: 'live', status: 'completed', started: time(0), finished: time(13), sourceRevision,
    factory: { layers, fullVerification: true }, results, checkpoint: patchId,
    agents: [{ id: 'builder', access: 'workspace-write' }, { id: 'audit', access: 'read-only' }],
    decisions: [decision], approval: { ...decision, patchId },
  };
}

test('current evidence supersedes failed attempts but retains their costs', () => {
  const r = fixture();
  r.results.code.previous = { status: 'completed', usage: r.results.code.usage };
  r.results.code.attempt++;
  r.results.tests.previous = { status: 'failed', error: 'Regression' };
  r.retryCount = 1;
  const copy = structuredClone(r);
  assert.deepEqual(evaluateImprovement(r), {
    eligible: true, blockers: [], patchId: r.checkpoint,
    metrics: { workMs: 12500, waitMs: 500, tokens: 330, partial: false, repairs: 1, retries: 1 },
  });
  assert.deepEqual(r, copy);
});

test('only a completed docs branch can omit the local project command', () => {
  const r = fixture(true);
  assert.ok(evaluateImprovement(r).eligible);
  r.results.classify.branch = 'no';
  assert.equal(evaluateImprovement(r).eligible, false);
});

test('reject missing, stale, disconnected or untrusted evidence', () => {
  const edits = [
    (r) => r.mode = 'preview',
    (r) => r.status = 'running',
    (r) => r.invalidated = { code: {} },
    (r) => r.results.docsPatch.status = 'failed',
    (r) => r.results.tests.started = r.results.code.started,
    (r) => r.results.review.matchedEdges = [{ from: 'classify' }],
    (r) => r.factory.layers[3].nodes[0].checks = ['changes', 'syntax'],
    (r) => r.factory.layers[3].nodes[0].checks = ['tests'],
    (r) => r.agents[1].access = 'workspace-write',
    (r) => r.results.review.text = 'PASS\nREVISE',
    (r) => r.results.signoff.decision.action = 'revise',
    (r) => r.decisions.at(-1).attempt++,
    (r) => r.approval.patchId = 'stale',
    (r) => r.results.handoff.patchId = 'stale',
    (r) => r.checkpoint = 'stale',
    (r) => r.factory.fullVerification = false,
    (r) => delete r.results.signoff.verification,
    (r) => r.results.signoff.verification.skipped++,
    (r) => r.results.signoff.verification.tests = 0,
    (r) => r.results.signoff.verification.built = false,
    (r) => r.results.signoff.verification.passed = false,
    (r) => r.results.signoff.verification.patchId = 'stale',
    (r) => r.results.signoff.verification.sourceRevision = 'stale',
  ];
  for (const edit of edits) {
    const r = fixture();
    edit(r);
    assert.equal(evaluateImprovement(r).eligible, false, String(edit));
  }
});
