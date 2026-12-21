// This profile describes a local application, never a URL or a shell command.
function requireField(ok, message) {
  if (!ok) throw new Error(message);
}

function fields(item, keys) {
  requireField(
    item && typeof item === 'object' && !Array.isArray(item) &&
      Object.keys(item).every((key) => keys.includes(key)),
    'Unexpected runtime check settings.',
  );
}

function text(value, label, max = 160) {
  requireField(
    typeof value === 'string' && value.length <= max && value.trim() && !/[\x00-\x1f\x7f]/.test(value),
    label + ' needs one nonempty line of up to ' + max + ' characters.',
  );
}

function localPath(value) {
  text(value, 'Request path', 512);
  requireField(
    /^\/(?!\/)[a-zA-Z0-9._~!$&'()*+,;=:@%/?-]*$/.test(value) &&
      !/%(?![0-9a-f]{2})/i.test(value) && !/%(?:0a|0d)/i.test(value),
    'Use a local path starting with /, without a hostname, fragment or spaces.',
  );
}

export function validateRuntime(value, kind) {
  if (value === undefined) return;
  fields(value, ['entry', 'checks', 'boundary', 'browser']);
  text(value.entry, 'Application entry', 400);
  const dotnet = kind === 'dotnet';
  requireField(
    (dotnet || kind === 'node') &&
      (dotnet ? /\.dll$/i : /\.[cm]?js$/i).test(value.entry) &&
      value.entry.split('/').every(part =>
        part && !/[<>:"\\|?*]/.test(part) && !/[. ]$/.test(part) &&
        !/^(?:\.git|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)),
    'Enter a repository-relative ' + (dotnet ? 'built .dll' : '.js, .mjs or .cjs') + ' file using /.',
  );
  requireField(Array.isArray(value.checks) && value.checks.length > 0 && value.checks.length <= 8,
    'Configure 1–8 HTTP assertions. The first request waits for startup.');
  for (const check of value.checks) {
    fields(check, ['path', 'status', 'contains']);
    localPath(check.path);
    requireField(Number.isInteger(check.status) && check.status >= 200 && check.status <= 599,
      'Expected HTTP status must be 200–599.');
    if (check.contains !== undefined) text(check.contains, 'Response text');
  }
  const { boundary, browser } = value;
  if (boundary !== undefined) {
    fields(boundary, ['path', 'at', 'below', 'from', 'sample']);
    text(boundary.path, 'Boundary path', 512);
    requireField(boundary.path.split('{n}').length === 2, 'Add {n} once to the boundary path.');
    localPath(boundary.path.replace('{n}', '-1000000001'));
    requireField(Number.isInteger(boundary.at) && Math.abs(boundary.at) <= 1_000_000_000,
      'Enter a whole-number threshold within ±1 billion.');
    if (boundary.sample !== undefined) {
      const { sample } = boundary;
      fields(sample, ['min', 'max', 'seed']);
      requireField(Number.isInteger(sample.seed) && sample.seed >= 0 && sample.seed <= 4294967295,
        'Use a whole-number sample seed from 0 to 4294967295.');
      requireField(Number.isInteger(sample.min) && Number.isInteger(sample.max) &&
        sample.min >= -2_000_000_000 && sample.max <= 2_000_000_000 &&
        sample.min < boundary.at - 8 && sample.max > boundary.at + 8,
        'The sample range must extend beyond both edges of the nine threshold cases, within ±2 billion.');
    }
    text(boundary.below, 'Text below threshold');
    text(boundary.from, 'Text at or above threshold');
    requireField(!boundary.below.includes(boundary.from) && !boundary.from.includes(boundary.below),
      'Use distinct boundary markers. Neither can contain the other.');
  }
  if (browser !== undefined) {
    fields(browser, ['path', 'click', 'text', 'screenshot']);
    localPath(browser.path);
    if (browser.click !== undefined) text(browser.click, 'Button name');
    text(browser.text, 'Visible text');
    requireField(browser.screenshot === undefined || typeof browser.screenshot === 'boolean',
      'Choose whether to save the screenshot.');
  }
}

// Start with off-by-one cases, then expand to a bounded, reproducible range.
export function boundaryInputs(at, sample) {
  const values = [-1, 0, 1, -2, 2, -4, 4, -8, 8].map(delta => at + delta);
  if (!sample) return values;
  // Include the domain ends. Stratification keeps cases distinct even in narrow ranges.
  let state = sample.seed;
  values.push(sample.min, sample.max);
  for (const [from, end] of [[sample.min + 1, at - 8], [at + 9, sample.max]]) {
    const count = Math.min(8, end - from);
    for (let i = 0; i < count; i++) {
      const low = from + Math.floor(i * (end - from) / count);
      const high = from + Math.floor((i + 1) * (end - from) / count);
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      values.push(low + Math.floor((state / 4294967296) * (high - low)));
    }
  }
  return values;
}

export function runtimePlan(value) {
  if (!value) return [];
  const steps = ['Run ' + value.entry + ' on loopback · ' + value.checks.length + ' HTTP checks'];
  if (value.boundary) {
    const { at, sample } = value.boundary;
    steps.push(boundaryInputs(at, sample).length + ' generated threshold cases' + (sample ? ' · seed ' + sample.seed : ''));
  }
  if (value.browser) steps.push('Playwright · visible text' + (value.browser.screenshot ? ' + private screenshot' : ''));
  return steps;
}
