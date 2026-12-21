import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const lifetime = 60 * 60 * 1000;
const maxEntries = 64;
const maxBytes = 8 * 1024 * 1024;

// The client serializes a factory, so ignore object key order and omitted
// undefined properties, but retain node, check, edge and argument order.
function fingerprint(factory) {
  if (!factory || typeof factory.id !== 'string' || !factory.id)
    throw new Error('Select a factory before using a baseline.');
  const json = JSON.stringify(factory, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
  return createHash('sha256').update(json).digest('hex');
}

/** Only server-produced preflight reports go into this registry. Dispatch
 * accepts a handle, not status or output supplied in a request body. */
export class Baselines {
  #entries = new Map();
  #bytes = 0;

  #remove(id) {
    this.#bytes -= this.#entries.get(id).bytes;
    this.#entries.delete(id);
  }

  #expire(now) {
    for (const [id, entry] of this.#entries) if (now - entry.time > lifetime) this.#remove(id);
  }

  remember(factory, report) {
    const { status, results } = report?.baseline || {};
    if (!['passed', 'failed'].includes(status) || !Array.isArray(results) || !results.length) return;
    if (!report.revision || typeof report.revision !== 'string') return;
    const baseline = structuredClone({ status, results,
      ...(report.baseline.projectVerification && {projectVerification: report.baseline.projectVerification}) });
    const bytes = Buffer.byteLength(JSON.stringify(baseline));
    if (bytes > maxBytes) throw new Error('Baseline too large to retain. Select fewer checks.');
    const key = fingerprint(factory);
    const time = Date.now();
    this.#expire(time);
    while (this.#entries.size >= maxEntries || this.#bytes + bytes > maxBytes)
      this.#remove(this.#entries.keys().next().value);
    const id = randomUUID();
    this.#entries.set(id, { key, revision: report.revision, bytes, time, baseline });
    this.#bytes += bytes;
    return id;
  }

  resolve({ baselineId, factory, sourceRevision }) {
    if (baselineId === undefined || baselineId === null) return;
    this.#expire(Date.now());
    const entry = this.#entries.get(baselineId);
    if (!entry) throw new Error('Baseline expired or not found. Run the baseline again.');
    if (entry.key !== fingerprint(factory))
      throw new Error('Factory or checks changed. Run the baseline again.');
    if (entry.revision !== sourceRevision)
      throw new Error('Source revision does not match. Run the baseline again.');
    return structuredClone(entry.baseline);
  }
}

/** Classify the original check error, before wrapping it with a node label.
 * A different error from an already failing suite is not evidence of either
 * a regression or a pre-existing failure. */
export function classifyCheck(baseline, node, checkId, err) {
  if (err?.repairable === false) return 'environment';
  if (!node || !Array.isArray(baseline?.results)) return 'unknown';
  const args = checkId === 'command' ? node.argv : undefined;
  const matches = baseline.results.filter(
    (result) =>
      result.check === checkId &&
      (result.nodeId ? result.nodeId === node.id : !!node.name && result.node === node.name) &&
      isDeepStrictEqual(result.argv, args),
  );
  if (matches.length !== 1) return 'unknown';
  const [prior] = matches;
  if (prior.ok === true) return 'regression';
  if (prior.ok === false && typeof err?.message === 'string' && prior.output === err.message)
    return 'existing';
  return 'unknown';
}
