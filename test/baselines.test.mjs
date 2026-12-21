import assert from 'node:assert/strict';
import test from 'node:test';
import { Baselines, classifyCheck } from '../server/baselines.mjs';
import { preflight } from '../server/preflight.mjs';
import { allNodes, example } from '../shared/blueprint.mjs';

function fixture() {
  const factory = structuredClone(example);
  const node = allNodes(factory).find((n) => n.type === 'check');
  node.checks = ['command', 'tests'];
  node.argv = ['python', '-B', '-m', 'unittest', 'discover'];
  const common = { nodeId: node.id, node: node.name };
  const report = {
    revision: 'a'.repeat(40),
    baseline: {
      status: 'failed',
      results: [
        { ...common, check: 'command', argv: [...node.argv], output: 'Missing test\nline 2', ok: false },
        { ...common, check: 'tests', output: 'Passed', ok: true },
      ],
    },
  };
  const registry = new Baselines();
  const baselineId = registry.remember(factory, report);
  return {
    factory,
    node,
    report,
    registry,
    request: { baselineId, factory, sourceRevision: report.revision },
  };
}

test('only a completed server baseline yields a handle; omitting the handle cannot inject results', () => {
  const { factory, registry, request, report } = fixture();
  for (const status of ['not-run', 'skipped', 'running', undefined])
    assert.equal(
      registry.remember(factory, { ...report, baseline: { ...report.baseline, status } }),
      undefined,
    );
  assert.equal(
    registry.remember(factory, { ...report, baseline: { status: 'passed', results: [] } }),
    undefined,
  );
  assert.equal(registry.resolve({ factory, baseline: report.baseline }), undefined);
  assert.throws(
    () => registry.resolve({ ...request, baselineId: 'bogus', baseline: report.baseline }),
    /not found/,
  );
  assert.match(request.baselineId, /^[a-f0-9-]{36}$/);
  const saved = structuredClone(report.baseline);
  report.baseline.results[0].output = 'changed server response';
  const copy = registry.resolve({ ...request, baseline: { status: 'passed', results: [] } });
  assert.deepEqual(copy, saved);
  copy.results[0].argv.push('tampered');
  assert.deepEqual(registry.resolve(request), saved);
});

test('handles bind the exact factory, commands and commit, not JSON property order', () => {
  const { factory, node, report, registry, request } = fixture();
  const equivalent = Object.fromEntries(Object.entries(factory).reverse());
  assert.deepEqual(registry.resolve({ ...request, factory: equivalent }), report.baseline);
  for (const change of [{ id: 'another' }, { source: 'C:\\other' }, { ref: 'stable' }])
    assert.throws(() => registry.resolve({ ...request, factory: { ...factory, ...change } }), /Factory/);
  for (const sourceRevision of [undefined, '', 'a'.repeat(12), 'b'.repeat(40)])
    assert.throws(() => registry.resolve({ ...request, sourceRevision }), /revision/);
  node.argv.push('-v');
  assert.throws(() => registry.resolve(request), /checks changed/);
  node.argv.pop();
  node.checks.reverse();
  assert.throws(() => registry.resolve(request), /checks changed/);
});

test('handles expire after one hour without sliding renewal and oldest handles are evicted', (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const { factory, report, registry, request } = fixture();
  now += 3600000;
  assert.ok(registry.resolve(request));
  now += 1;
  assert.throws(() => registry.resolve(request), /expired/);
  const ids = Array.from({ length: 65 }, () => registry.remember(factory, report));
  assert.throws(() => registry.resolve({ ...request, baselineId: ids[0] }), /not found/);
  assert.ok(registry.resolve({ ...request, baselineId: ids.at(-1) }));
});

test('only matching node, check, argv and exact diagnostics establish an existing failure', () => {
  const {
    report: { baseline },
    node,
  } = fixture();
  const err = new Error('Missing test\nline 2');
  assert.equal(classifyCheck(baseline, node, 'command', err), 'existing');
  assert.equal(classifyCheck(baseline, node, 'tests', err), 'regression');
  assert.equal(classifyCheck(baseline, node, 'command', new Error(err.message + ' ')), 'unknown');
  assert.equal(classifyCheck(baseline, node, 'syntax', err), 'unknown');
  assert.equal(classifyCheck(undefined, node, 'command', err), 'unknown');
  assert.equal(classifyCheck(baseline, { ...node, id: 'same-label' }, 'command', err), 'unknown');
  assert.equal(classifyCheck(baseline, { ...node, argv: [...node.argv, '-v'] }, 'command', err), 'unknown');
  err.repairable = false;
  assert.equal(classifyCheck(baseline, node, 'tests', err), 'environment');
  assert.equal(classifyCheck(undefined, node, 'command', err), 'environment');
});

test('preflight records stable node IDs and preserves a real starter baseline through a JSON round-trip', async () => {
  const factory = structuredClone(example);
  const registry = new Baselines();
  const report = await preflight(factory, { baseline: true });
  assert.equal(report.baseline.status, 'passed');
  const baselineId = registry.remember(factory, report);
  const baseline = registry.resolve({
    factory: JSON.parse(JSON.stringify(factory)),
    baselineId,
    sourceRevision: report.revision,
  });
  const node = allNodes(factory).find((n) => n.type === 'check');
  assert.equal(baseline.results[0].nodeId, node.id);
  assert.equal(classifyCheck(baseline, node, 'tests', new Error('test failed')), 'regression');
});
