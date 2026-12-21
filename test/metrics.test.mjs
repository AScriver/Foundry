import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeRuns,
  compareVariants,
  compareQuality,
  median,
  summarizeRun,
  variantId,
} from '../shared/metrics.mjs';

const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const usage = { input_tokens: 20, cached_input_tokens: 15, output_tokens: 4 };
const step = (from, to, status = 'completed', extra) => ({
  started: at(from),
  finished: at(to),
  attempt: 1,
  status,
  ...extra,
});
function run(changes) {
  return summarizeRun({
    id: 'run-a',
    brief: 'Add a test',
    criteria: 'private acceptance criteria',
    mode: 'live',
    revision: 1,
    started: at(0),
    finished: at(30),
    status: 'completed',
    sourceRevision: 'commit-1',
    factory: {
      id: 'factory-a',
      name: 'Alpha',
      source: 'private source',
      layers: [
        {
          nodes: [
            { id: 'work', type: 'agent', name: 'Writer', agentId: 'w' },
            { id: 'check', type: 'check', name: 'Verify' },
            { id: 'gate', type: 'gate', name: 'Approve' },
          ],
        },
      ],
    },
    agents: [{ id: 'w', access: 'workspace-write', prompt: 'private worker prompt' }],
    results: {
      work: step(0, 15, 'completed', { usage, text: 'private tool result' }),
      check: step(10, 24),
      gate: step(24, 30),
    },
    events: [
      { label: 'Approve', message: 'Waiting for your decision.', time: at(25) },
      { label: 'Decision', message: 'Approved.', time: at(30) },
    ],
    ...changes,
  });
}

test('legacy gates use the decision event, not the full gate; parallel times are not added', () => {
  const data = run();
  assert.equal(data.workMs, 25000);
  assert.equal(data.waitMs, 5000);
  assert.equal(data.tokens, 24);
  assert.equal(data.cached, 15);
  assert.equal(data.firstPass, true);
  assert.equal(data.decisions, 1);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(run({ events: [] }).workMs, null);
  assert.equal(run({ events: [] }).elapsedMs, 30000);
  assert.equal(median([undefined, 2, null, 1, 4, 9]), 3);
});

test('repairs retain failed attempts and token history; skipped and gate nodes are not bottlenecks', () => {
  const data = run({
    results: {
      work: step(10, 15, 'completed', { attempt: 2, usage, previous: step(0, 7, 'completed', { usage }) }),
      check: step(15, 17, 'completed', { attempt: 2, previous: step(7, 10, 'failed') }),
      gate: { status: 'skipped' },
    },
    events: [],
  });
  assert.equal(data.tokens, 48);
  assert.equal(data.repairs, 1);
  assert.equal(data.firstPass, false);
  const stats = analyzeRuns([data]);
  assert.equal(stats.nodes.length, 2);
  assert.equal(stats.nodes[0].failed, 1);
  assert.equal(stats.nodes[0].failureRun, data.id);
  assert.equal(stats.nodes[0].attempts, 2);
  assert.equal(stats.nodes[0].medianMs, 2500);
  assert.equal(stats.workMs, 30000);
});

test('decision, pause and retry idle intervals are distinct and missing usage is not zero', () => {
  const data = run({
    repairs: 1,
    retryCount: 1,
    idleMs: 10000,
    pauseMs: 3000,
    decisions: [
      { action: 'revise', comment: 'private feedback', waitMs: 3000 },
      { action: 'approve', waitMs: 2000 },
    ],
    results: { work: step(0, 2), gate: step(21, 30) },
  });
  assert.equal(data.elapsedMs, 20000);
  assert.equal(data.waitMs, 8000);
  assert.equal(data.workMs, 12000);
  assert.equal(data.firstPass, false);
  assert.equal(data.decisions, 2);
  assert.equal(data.changesRequested, 1);
  assert.equal(data.tokens, null);
  assert.equal(data.partial, true);
  assert.doesNotMatch(JSON.stringify(data), /private/);
});

test('live metrics exclude simulations and unfinished or abandoned work; operator rejection is a noncompletion', () => {
  const records = [
    run(),
    run({ status: 'failed' }),
    run({ status: 'rejected' }),
    run({ status: 'stopped' }),
    run({ mode: 'preview' }),
    run({ status: 'running', finished: null }),
    run({ status: 'interrupted' }),
  ];
  const live = analyzeRuns(records);
  assert.equal(live.runs.length, 3);
  assert.equal(live.excluded, 3);
  assert.equal(live.successes, 1);
  assert.equal(live.firstPass, 1);
  assert.equal(live.tokens, 72);
  assert.equal(live.agentUsage[0].tokens, 72);
  assert.deepEqual(analyzeRuns(records, 'preview').agentUsage, []);
  assert.equal(analyzeRuns(records, 'preview').tokens, null);
  assert.equal(analyzeRuns(records, 'preview').runs.length, 1);
  assert.equal(analyzeRuns(records, 'live', 'unknown').runs.length, 0);
});

test('agent totals follow repair history, including failed and invalidated attempts but not skips', () => {
  const failed = step(0, 3, 'failed', { usage: { ...usage, extra: 'private tool output' } });
  const skipped = step(3, 4, 'skipped', { previous: failed, usage });
  const repaired = run({
    results: { work: step(5, 10, 'completed', { previous: skipped, usage }), check: step(10, 12, 'failed', { usage }) },
    invalidated: { work: failed },
  });
  const pending = run({ id: 'pending', status: 'failed', results: {}, invalidated: { work: skipped } });
  assert.equal(pending.tokens, 24);
  const rows = analyzeRuns([repaired, pending]).agentUsage;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attempts, 3);
  assert.equal(rows[0].tokens, 72);
  assert.equal(rows[0].cached, 45);
  assert.equal(rows[0].partial, false);
  assert.doesNotMatch(JSON.stringify([rows, repaired.nodes]), /private|Add a test/);
});

test('command coverage counts failed retries and invalidations independently of token usage', () => {
  const failed = step(0, 2, 'failed', { commandsUsed: 4, command: 'private', argv: ['private'] });
  const skipped = step(2, 3, 'skipped', { commandsUsed: 100, previous: failed });
  const retry = run({
    results: { work: step(3, 5, 'completed', { attempt: 2, previous: skipped, commandsUsed: 2 }) },
  });
  const invalidated = run({ id: 'failed', status: 'failed', results: {}, invalidated: { work: failed } });
  const [complete] = analyzeRuns([retry, invalidated]).agentUsage;
  assert.equal(complete.commandsUsed, 10);
  assert.equal(complete.commandsMeasured, 3);
  assert.equal(complete.attempts, 3);
  assert.doesNotMatch(JSON.stringify(retry.nodes), /private/);
  const [mixed] = analyzeRuns([retry, run({ id: 'legacy' })]).agentUsage;
  assert.equal(mixed.commandsUsed, 6);
  assert.equal(mixed.commandsMeasured, 2);
  assert.equal(mixed.attempts, 3);
});

test('command counters distinguish zero from unknown and never project preview counts', () => {
  const results = { work: step(0, 2, 'completed', { commandsUsed: 0, usage }) };
  const [zero] = analyzeRuns([run({ results })]).agentUsage;
  assert.equal(zero.commandsUsed, 0);
  assert.equal(zero.commandsMeasured, 1);
  const [legacy] = analyzeRuns([run()]).agentUsage;
  assert.equal(legacy.commandsUsed, null);
  assert.equal(legacy.commandsMeasured, 0);
  const preview = run({ mode: 'preview', results });
  assert.equal(preview.nodes[0].attempts[0].commandsUsed, undefined);
  assert.deepEqual(analyzeRuns([preview], 'preview').agentUsage, []);
});

test('agent revision selection is factory-specific, resets when stale and leaves comparison runs intact', () => {
  const counted = (id, revision, commandsUsed) => run({
    id, revision, results: { work: step(0, 2, 'completed', { commandsUsed, usage }) },
  });
  const first = counted('first', 1, 8);
  const second = counted('second', 2, 3);
  const other = { ...counted('other', 2, 50), factoryId: 'b' };
  const records = [first, second, other, { ...second, id: 'preview', mode: 'preview' }];
  const all = analyzeRuns(records, 'live', first.factoryId);
  assert.equal(all.agentVariant, '');
  assert.equal(all.agentUsage[0].commandsUsed, 11);
  const filtered = analyzeRuns(records, 'live', '', variantId(second));
  assert.equal(filtered.agentVariant, variantId(second));
  assert.deepEqual(filtered.agentUsage.map((row) => row.commandsUsed), [3]);
  assert.equal(filtered.runs.length, 3);
  assert.equal(compareVariants(filtered.runs, variantId(first), variantId(second)).pairs.length, 1);
  assert.deepEqual(analyzeRuns(records, 'live', first.factoryId, variantId(other)), all);
});

test('cache coverage is independent of valid input and output totals', () => {
  const record = (id, fields) => run({ id, results: { work: step(0, 1, 'completed', { usage: fields }) } });
  const noCache = record('missing', { ...usage, cached_input_tokens: -1 });
  assert.equal(noCache.tokens, 24);
  assert.equal(noCache.partial, false);
  assert.equal(noCache.cachePartial, true);
  assert.equal(analyzeRuns([noCache]).cached, null);
  for (const value of [-1, 0.5, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    const invalid = record('invalid', { ...usage, input_tokens: value });
    assert.equal(invalid.tokens, null);
    assert.equal(invalid.partial, true);
    assert.equal(invalid.cached, 15);
    const data = analyzeRuns([invalid, noCache]);
    assert.equal(data.tokens, 24);
    assert.equal(data.cached, 15);
    assert.equal(data.cachePartial, true);
    assert.equal(data.agentUsage[0].cached, 15);
  }
});

test('partial snapshots survive invalidation, prior attempts and older run-level flags', () => {
  const prior = step(0, 1, 'interrupted', { usage, meterPending: true });
  const pending = run({ status: 'failed', results: {}, invalidated: { work: prior } });
  const retried = run({ results: { work: step(2, 4, 'completed', { usage, previous: prior }) } });
  const legacy = run({ status: 'failed', usagePartial: true, results: { work: step(0, 1, 'failed', { usage }) } });
  for (const summary of [pending, retried, legacy]) {
    assert.equal(summary.partial, true);
    const [row] = analyzeRuns([summary]).agentUsage;
    assert.equal(row.partial, true);
    assert.equal(row.usagePartial, true);
    assert.equal(row.tokens, summary === retried ? 48 : 24);
  }
});

test('unknown usage stays distinct from measured zero and partial rows link to measured runs', () => {
  const missing = run({ id: 'unknown', finished: at(40), results: { work: step(0, 1) } });
  const zero = run({
    id: 'zero',
    results: { work: step(0, 1, 'completed', { usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0 } }) },
  });
  const [unknown] = analyzeRuns([missing]).agentUsage;
  assert.equal(unknown.tokens, null);
  assert.equal(unknown.cached, null);
  assert.equal(unknown.runId, 'unknown');
  assert.equal(unknown.partial, true);
  assert.equal(analyzeRuns([zero]).agentUsage[0].partial, false);
  const [partial] = analyzeRuns([missing, zero]).agentUsage;
  assert.equal(partial.tokens, 0);
  assert.equal(partial.cached, 0);
  assert.equal(partial.measured, 1);
  assert.equal(partial.attempts, 2);
  assert.equal(partial.partial, true);
  assert.equal(partial.runId, 'zero');
});

test('agent ranking groups by factory and node IDs across revisions and respects the live filter', () => {
  const other = run({
    id: 'other',
    factory: {
      id: 'b',
      name: 'Alpha',
      layers: [{ nodes: ['work', 'edit'].map((id) => ({ id, type: 'agent', name: 'Writer' })) }],
    },
    results: {
      work: step(0, 2, 'completed', { usage }),
      edit: step(2, 4, 'completed', { usage: { input_tokens: 50, output_tokens: 2 } }),
    },
  });
  const records = [run(), run({ revision: 2 }), other];
  const rows = analyzeRuns(records).agentUsage;
  assert.deepEqual(rows.map((r) => [r.factoryId, r.nodeId, r.tokens]), [
    ['b', 'edit', 52],
    ['factory-a', 'work', 48],
    ['b', 'work', 24],
  ]);
  assert.equal(rows[0].cached, null);
  assert.equal(rows[0].partial, true);
  assert.deepEqual(analyzeRuns(records, 'live', 'factory-a').agentUsage, [rows[1]]);
});

test('actionable failure categories never carry raw tool output into future guidance', () => {
  const data = run({
    status: 'failed',
    results: {
      check: step(4, 6, 'failed', { error: 'Patch integrity: No changes to hand off. private output' }),
    },
  });
  const stats = analyzeRuns([data]);
  assert.equal(stats.nodes[0].failureReason, 'empty');
  assert.doesNotMatch(JSON.stringify(stats), /private/);
});

test('benchmarks pair latest exact task + criteria + source, never simulations or missing baselines', () => {
  const old = run({ id: 'old', status: 'failed' });
  const a = run({ id: 'latest', finished: at(38) });
  const b = run({ revision: 2, id: 'new' });
  const mismatches = [
    { brief: 'Else' },
    { criteria: 'other test' },
    { sourceRevision: 'commit-2' },
    { sourceRevision: null },
    { mode: 'preview' },
    { status: 'interrupted' },
  ].map((changes) => run({ revision: 2, ...changes }));
  const compare = (list) => compareVariants(list, variantId(a), variantId(b));
  assert.equal(compare([a, ...mismatches]).pairs.length, 0);
  const matched = compare([old, b, a, ...mismatches]);
  assert.deepEqual(
    matched.pairs.map((pair) => pair.map((r) => r.id)),
    [['latest', 'new']],
  );
  assert.equal(matched.rows[0].a, 1);
  assert.equal(matched.rows[3].a, 33000);
  assert.equal(matched.rows[3].b, 25000);
  const failed = compare([old, b]);
  assert.equal(failed.rows[0].a, 0);
  assert.equal(failed.rows[3].a, null);
  assert.equal(failed.rows[4].b, null);
  assert.equal(compareVariants([a, b], variantId(a), variantId(a)).pairs.length, 0);
});
test('faster runs cannot obscure removed or skipped approval and check evidence', () => {
  const a = run(),
    b = run({ results: { work: step(0, 3), gate: step(3, 4, 'skipped') } });
  assert.deepEqual(
    compareQuality([
      [a, b],
      [a, a],
      [a, { ...b, status: 'failed' }],
      [b, a],
    ]),
    { lost: 1, regressed: 1, unverified: 1 },
  );
});
