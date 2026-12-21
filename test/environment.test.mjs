import assert from 'node:assert/strict';
import test from 'node:test';
import { environmentEvidence } from '../shared/environment.mjs';

const report = {
  revision: 'abc', ok: true, errors: [], warnings: ['missing tool'],
  tools: [{ name: 'node', available: true }], baseline: { status: 'not-run' },
};

test('designer static findings never imply tests passed; failed scans have no snapshot', () => {
  assert.equal(environmentEvidence(null, null).status, 'Not scanned');
  assert.deepEqual(environmentEvidence(null, report), { report, status: 'Warnings', baseline: 'Not run' });
  assert.equal(environmentEvidence(null, { ...report, warnings: [] }).status, 'No static findings');
  assert.equal(environmentEvidence(null, { ...report, errors: ['blocked'] }).status, 'Blocked');
  assert.deepEqual(environmentEvidence(null, { errors: ['failed'] }), { status: 'Scan failed', baseline: 'Unknown' });
});

test('live evidence requires the frozen revision, never falls back to a scan or embedded baseline', () => {
  const run = { mode: 'live', sourceRevision: 'abc', preflight: report, baseline: { status: 'failed' } };
  assert.deepEqual(environmentEvidence(run), { report, status: 'Warnings', baseline: 'failed' });
  assert.equal(environmentEvidence({ ...run, baseline: undefined }).baseline, 'Unknown');
  assert.equal(environmentEvidence({ ...run, baseline: report.baseline }).baseline, 'Not run');
  for (const overrides of [{ sourceRevision: 'other' }, { preflight: null }, { sourceRevision: '', preflight: { revision: '' } }]) {
    assert.deepEqual(environmentEvidence({ ...run, ...overrides }, report), { status: 'Unknown', baseline: 'Unknown' });
  }
  assert.deepEqual(environmentEvidence({ ...run, mode: 'preview' }, report), { status: 'Simulated', baseline: 'Simulated' });
});
