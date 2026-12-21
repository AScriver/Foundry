import test from 'node:test';
import assert from 'node:assert/strict';
import { testDelta } from '../shared/test-delta.mjs';

const minimum = Object.freeze({ tests: 1, skipped: 0 });
const baseline = Object.freeze({ tests: 5, skipped: 1, runtime: Object.freeze({ tests: 3 }) });
const max = Number.MAX_SAFE_INTEGER;
const stable = { status: 'stable', reasons: [] };

test('unchanged or improved counts are stable with optional probes and extra fields', () => {
  assert.deepEqual(testDelta(minimum, minimum), stable);
  assert.deepEqual(testDelta(baseline, baseline), stable);
  const improved = { tests: max, skipped: 0, runtime: { tests: max, extra: true }, label: 'run' };
  assert.deepEqual(testDelta(minimum, improved), stable);
  assert.deepEqual(testDelta(baseline, improved), stable);
  assert.deepEqual(testDelta({ ...minimum, skipped: max }, minimum), stable);
});

test('each regression stands alone even when other counts improve', () => {
  for (const [after, reason] of [
    [{ ...minimum, runtime: { tests: 10 } }, 'Fewer tests passed.'],
    [{ ...baseline, tests: 20, skipped: 2 }, 'More tests were skipped.'],
    [{ tests: 20, skipped: 0 }, 'Runtime probe results are missing.'],
    [{ tests: 20, skipped: 0, runtime: { tests: 1 } }, 'Fewer runtime probes passed.'],
  ]) {
    assert.deepEqual(testDelta(baseline, after), { status: 'regressed', reasons: [reason] });
  }
});

test('a rising total does not hide any simultaneous regression', () => {
  const after = { tests: 4, skipped: 10 };
  const reasons = ['Fewer tests passed.', 'More tests were skipped.'];
  assert.deepEqual(testDelta(baseline, after), {
    status: 'regressed',
    reasons: [...reasons, 'Runtime probe results are missing.'],
  });
  assert.deepEqual(testDelta(baseline, { ...after, runtime: { tests: 2 } }), {
    status: 'regressed',
    reasons: [...reasons, 'Fewer runtime probes passed.'],
  });
});

test('missing or malformed evidence on either side is unknown without echoing inputs', () => {
  const invalid = [
    undefined, null, false, 1, 'private', {}, { tests: 1 }, { skipped: 0 },
    Object.assign([], minimum), Object.create(minimum), { ...minimum, tests: 0 },
    { ...minimum, runtime: { tests: 0 } },
    { skipped: 0, get tests() { throw new Error('private'); } },
  ];
  for (const runtime of [undefined, null, false, 1, 'private', {}, Object.assign([], minimum)]) {
    invalid.push({ ...minimum, runtime });
  }
  for (const value of [undefined, null, true, '1', 'private', -1, 1.5, NaN, Infinity, max + 1, 1n]) {
    invalid.push({ ...minimum, tests: value }, { ...minimum, skipped: value },
      { ...minimum, runtime: { tests: value } });
  }
  for (const evidence of invalid) {
    assert.deepEqual(testDelta(evidence, baseline), {
      status: 'unknown', reasons: ['Provide valid baseline test counts.'],
    });
    assert.deepEqual(testDelta(baseline, evidence), {
      status: 'unknown', reasons: ['Provide valid current test counts.'],
    });
  }
  assert.equal(testDelta().status, 'unknown');
});
