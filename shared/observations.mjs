export const observationKinds = { ci: 'CI failure', error: 'Runtime error', latency: 'Latency', regression: 'Metric regression' };
export const sampleLimit = 64;
export const byteLimit = 64 * 1024;

// Only these normalized fields can cross into a work draft. Never copy a raw
// issue title, exception, trace, URL, request, or user-controlled log line.
function label(value) {
  return typeof value === 'string' && value.length <= 48 &&
    /^[a-z][a-z0-9]{0,17}(?:[-_.][a-z0-9]{1,18})*$/.test(value) &&
    !/(?:password|passwd|secret|token|bearer|api[_-]?key|gh[pousr]_|sk-|\d{8})/.test(value);
}

export function normalizeSample(input, now = Date.now()) {
  if (!input || !label(input.source) || !label(input.key))
    throw Error('Use short non-sensitive aliases for source and key (lowercase letters, digits, dots, - and _).');
  const { source, key, kind, at, id, count = 1 } = input;
  if (typeof kind !== 'string' || !Object.hasOwn(observationKinds, kind)) throw Error('Choose ci, error, latency or regression.');
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(at) ||
      !Number.isFinite(Date.parse(at)) || Date.parse(at) > now + 300000 ||
      new Date(at).toISOString().slice(0, 19) !== at.slice(0, 19)) throw Error('Supply a valid UTC timestamp in at.');
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 160)) throw Error('Invalid event ID.');
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000000) throw Error('Count must be 1–1,000,000.');
  const sample = { source, key, kind, count, at: new Date(at).toISOString() };
  if (kind === 'ci') {
    if (!['failed', 'passed'].includes(input.status)) throw Error('CI status must be failed or passed.');
    sample.fault = input.status === 'failed';
  } else if (kind === 'error') {
    sample.fault = true;
  } else {
    const { value, threshold, direction = 'above' } = input;
    if (![value, threshold].every(n => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) ||
        !['above', 'below'].includes(direction) || (kind === 'latency' && (direction !== 'above' || value < 0 || threshold < 0)))
      throw Error('Supply numeric value and threshold. Latency uses nonnegative milliseconds and above only.');
    Object.assign(sample, { value, threshold, direction,
      fault: direction === 'above' ? value > threshold : value < threshold });
  }
  return sample;
}

export function observationSummary(item) {
  const unit = item.kind === 'latency' ? ' ms' : '';
  if (item.direction)
    return item.value + unit + ' ' + item.direction + ' the ' + item.threshold + unit + ' threshold';
  return item.kind === 'ci' ? 'CI check failed' : 'Runtime error reported';
}

export function observationDraft(item) {
  const metric = item.direction ? 'Measure the same operation under comparable conditions. Require ' +
    (item.direction === 'above' ? 'at most ' : 'at least ') + item.threshold +
    (item.kind === 'latency' ? ' ms.' : '.') : 'Demonstrate a failing regression test before the change and a passing test afterward.';
  return {
    origin: item.kind === 'ci' ? 'ci' : 'incident',
    context: [observationKinds[item.kind], item.source, item.key].join(' · '),
    brief: 'Investigate ' + item.key + ' in ' + item.source + '. ' + observationSummary(item) +
      ' at ' + item.last + '. Reported occurrences: ' + item.count + ' across ' + item.samples +
      ' samples. Reproduce locally with synthetic data before changing code. Do not contact live systems.',
    criteria: [metric, 'Fix the root cause if confirmed, preserve existing behavior, and retain an automated regression check. ' +
      'If not reproducible, report the missing evidence rather than guessing.'].join('\n'),
  };
}
