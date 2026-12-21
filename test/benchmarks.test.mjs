import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultConfig } from '../shared/blueprint.mjs';
import { benchmarkPair, caseFromRun, validateCases } from '../shared/benchmarks.mjs';

const item = { id: 'shipping', name: 'Boundary', brief: ' Add tests.\n', criteria: 'Check both options.' };
const baseline = defaultConfig();
const candidate = { ...defaultConfig(), revision: 2 };
const fid = baseline.factories[0].id;

test('only copy task inputs out of history, preserving exact content for later matching', () => {
  const stored = caseFromRun(
    { ...item, prompt: 'private', workspace: 'private', decisions: ['approve'] },
    'case-1',
  );
  assert.deepEqual(stored, { id: 'case-1', name: 'Add tests.', brief: item.brief, criteria: item.criteria });
  assert.deepEqual(validateCases([stored]), [stored]);
  assert.deepEqual(validateCases(), []);
});

test('reject invalid cases without replacing good items', () => {
  assert.throws(() => validateCases([item, item]), /duplicate/);
  assert.throws(() => validateCases([{ ...item, id: 'constructor' }]), /ID/);
  assert.throws(() => validateCases([{ ...item, criteria: ' ' }]), /criteria/);
  assert.throws(() => validateCases([{ ...item, brief: 'x'.repeat(12001) }]), /brief/);
  assert.throws(() => validateCases([{ ...item, prompt: 'unwanted metadata' }]), /only/);
  assert.throws(() => validateCases(Array(51).fill(item)), /50/);
});

test('pair contains identical case inputs and exact versions, not mutable task settings', () => {
  const result = benchmarkPair(item, fid, [baseline, candidate], 'live');
  assert.deepEqual(result.payload, {
    factoryId: fid,
    revisions: [1, 2],
    mode: 'live',
    brief: item.brief,
    criteria: item.criteria,
  });
  assert.equal(result.identical, true);
  const updated = structuredClone(candidate);
  updated.agents[0].prompt = 'Different worker instructions';
  const flipped = benchmarkPair(item, fid, [updated, baseline], 'preview');
  assert.deepEqual(flipped.payload.revisions, [2, 1]);
  assert.equal(flipped.identical, false);
});

test('block missing factories, mismatched projects, identical revisions, or invalid modes', () => {
  assert.throws(() => benchmarkPair(item, fid, [baseline, baseline], 'live'), /different/);
  assert.throws(() => benchmarkPair(item, 'missing', [baseline, candidate], 'live'), /not exist/);
  assert.throws(() => benchmarkPair(item, fid, [baseline, candidate], 'invalid'), /mode|live/);
  const changed = structuredClone(candidate);
  changed.factories[0].source = 'C:\\another-project';
  for (const node of changed.factories[0].layers.flatMap((layer) => layer.nodes))
    if (node.checks) node.checks = node.checks.filter((id) => id !== 'scenario');
  assert.throws(() => benchmarkPair(item, fid, [baseline, changed], 'live'), /same source/);
});
