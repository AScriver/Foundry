import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readFileSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { byteLimit, normalizeSample, sampleLimit } from '../shared/observations.mjs';
import { writeState } from './state-file.mjs';

const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clean = () => ({ enabled: false, items: [], seen: [], batches: [], total: 0 });
const empty = () => ({ imported: 0, ignored: 0, healthy: 0, errors: 0 });
const cap = 128, watchFiles = 32;

function decode(text) {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > byteLimit)
    throw Error('Use 1–64 KiB of summary JSON, one object per line.');
  const rows = text.trim().split(/\r?\n/);
  if (rows.length > sampleLimit) throw Error('Use up to ' + sampleLimit + ' observations per batch.');
  return rows.map((row, index) => {
    let raw;
    try { raw = JSON.parse(row); } catch { throw Error('Invalid JSON on line ' + (index + 1) + '.'); }
    try {
      const sample = normalizeSample(raw);
      const id = hash([sample.source, sample.key, sample.kind, sample.direction, sample.threshold]);
      const token = hash([id, raw.id ?? sample]);
      return { sample, id, token };
    } catch (error) {
      throw Error('Line ' + (index + 1) + ': ' + error.message);
    }
  });
}

function merge(state, entries, stats) {
  const seen = new Set(state.seen);
  for (const { sample, id, token } of entries) {
    if (seen.has(token)) { stats.ignored++; continue; }
    seen.add(token);
    state.total++;
    if (!sample.fault) { stats.healthy++; continue; }
    stats.imported++;
    const { at, count, fault, ...evidence } = sample;
    let item = state.items.find(x => x.id === id);
    if (!item) {
      if (state.items.length >= cap) {
        const stale = state.items.findLastIndex(x => x.dismissed);
        if (stale < 0) throw Error('Inbox full. Dismiss an existing observation before importing new faults.');
        state.items.splice(stale, 1);
      }
      item = { id, ...evidence, first: at, last: at, samples: 0, count: 0 };
      state.items.push(item);
    }
    item.count += count;
    item.samples++;
    if (at < item.first) item.first = at;
    if (at > item.last) {
      item.last = at;
      Object.assign(item, evidence);
      if (item.dismissed) {
        item.reopened = true;
        delete item.dismissed;
      }
    }
  }
  state.seen = [...seen].slice(-4096);
  state.items.sort((a, b) => b.last.localeCompare(a.last));
}

// The only file input is a direct regular file in a fixed local drop folder.
// Never remove the producer's file or persist its name, raw ID or payload.
function readBatch(file) {
  const before = lstatSync(file);
  if (!before.isFile() || before.size > byteLimit || before.nlink !== 1) throw Error();
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.nlink !== 1)
      throw Error();
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== bytes.length || fstatSync(fd).size !== bytes.length) throw Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally { closeSync(fd); }
}

function folder(root, create) {
  for (const name of ['observations', 'inbox']) {
    root = join(root, name);
    if (create && !existsSync(root)) mkdirSync(root);
    if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw Error('Check the local observations inbox.');
  }
  return root;
}

export class Observations {
  constructor(root) {
    this.root = realpathSync(root);
    this.file = join(this.root, 'observations.json');
    this.data = clean();
    this.stats = empty();
    this.next = 0;
    try {
      if (existsSync(this.file)) {
        const stat = lstatSync(this.file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw Error();
        const data = JSON.parse(readFileSync(this.file, 'utf8'));
        if (typeof data.enabled !== 'boolean' || ![data.items, data.seen, data.batches].every(Array.isArray) ||
            data.items.length > cap || data.seen.length > 4096 || data.batches.length > cap) throw Error();
        this.data = data;
      }
    } catch { this.corrupt = true; }
  }
  state() {
    if (this.corrupt) throw Error('Observation state is unreadable. Inspect .local/observations.json before importing.');
    return { enabled: this.data.enabled, items: structuredClone(this.data.items), total: this.data.total, ...this.stats };
  }
  publish(data) {
    writeState(this.file, data);
    this.data = data;
  }
  act({ action, text, id, samples, enabled }) {
    if (this.corrupt) return this.state();
    const next = structuredClone(this.data);
    const stats = empty();
    if (action === 'import') {
      merge(next, decode(text), stats);
    } else if (action === 'watch' && typeof enabled === 'boolean') {
      if (enabled) folder(this.root, true);
      next.enabled = enabled;
    } else if (action === 'dismiss') {
      const item = next.items.find(x => x.id === id);
      if (!item || item.samples !== samples || item.dismissed) throw Error('Observation changed. Refresh and review again.');
      item.dismissed = new Date().toISOString();
    } else if (action === 'refresh') {
      this.tick(true);
      return this.state();
    } else throw Error('Unknown observation action.');
    this.publish(next);
    this.stats = stats;
    if (action === 'watch' && enabled) this.tick(true);
    return this.state();
  }
  tick(force = false) {
    if (this.corrupt || !this.data.enabled || (!force && this.next > Date.now())) return;
    this.next = Date.now() + 15000;
    const stats = empty();
    try {
      const path = folder(this.root, false);
      const dir = opendirSync(path);
      const files = [];
      try {
        let entry;
        for (let i = 0; (entry = dir.readSync()); i++) {
          if (i >= 128 || files.length >= watchFiles) { stats.errors++; break; }
          if (/\.(ndjson|json)$/i.test(entry.name)) files.push(join(path, entry.name));
        }
      } finally { dir.closeSync(); }
      let current = this.data;
      for (const file of files.sort()) {
        try {
          const rows = decode(readBatch(file));
          const digest = hash(rows.map(row => row.token));
          if (current.batches.includes(digest)) continue;
          const proposed = structuredClone(current);
          const batch = empty();
          merge(proposed, rows, batch);
          for (const key of Object.keys(batch)) stats[key] += batch[key];
          proposed.batches = [...proposed.batches, digest].slice(-cap);
          current = proposed;
        } catch { stats.errors++; }
      }
      if (current !== this.data) this.publish(current);
      this.stats = stats;
    } catch { this.stats = { ...empty(), errors: 1 }; }
  }
}
