function plainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const positive = (n) => Number.isSafeInteger(n) && n > 0;

function counts(snapshot) {
  if (!plainObject(snapshot)) return null;
  const tests = Object.getOwnPropertyDescriptor(snapshot, 'tests')?.value;
  const skipped = Object.getOwnPropertyDescriptor(snapshot, 'skipped')?.value;
  if (!positive(tests) || !Number.isSafeInteger(skipped) || skipped < 0) return null;

  const runtime = Object.getOwnPropertyDescriptor(snapshot, 'runtime');
  if (!runtime) return { tests, skipped };
  if (!plainObject(runtime.value)) return null;
  const probes = Object.getOwnPropertyDescriptor(runtime.value, 'tests')?.value;
  return positive(probes) ? { tests, skipped, probes } : null;
}

export function testDelta(before, after) {
  const prior = counts(before);
  const current = counts(after);
  const reasons = [];
  if (!prior) reasons.push('Provide valid baseline test counts.');
  if (!current) reasons.push('Provide valid current test counts.');
  if (reasons.length) return { status: 'unknown', reasons };

  if (current.tests < prior.tests) reasons.push('Fewer tests passed.');
  if (current.skipped > prior.skipped) reasons.push('More tests were skipped.');
  if (prior.probes !== undefined) {
    if (current.probes === undefined) reasons.push('Runtime probe results are missing.');
    else if (current.probes < prior.probes) reasons.push('Fewer runtime probes passed.');
  }
  return { status: reasons.length ? 'regressed' : 'stable', reasons };
}
