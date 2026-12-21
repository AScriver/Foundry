import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { Observations } from '../server/observations.mjs';
import { normalizeSample, observationDraft } from '../shared/observations.mjs';

const base = { source: 'web-prod', key: 'search', at: '2026-01-01T00:00:00Z', kind: 'error' };
const rows = (...objects) => objects.map(o => JSON.stringify({ ...base, ...o })).join('\n');
const send = (inbox, ...objects) => inbox.act({ action: 'import', text: rows(...objects) });

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'foundry-observations-'));
  t.after(() => {
    assert.equal(realpathSync(root), root);
    assert.equal(dirname(root), parent);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, inbox: new Observations(root), folder: join(root, 'observations/inbox') };
}

test('observations distinguish thresholds, CI and incidents, removing logs and raw IDs before persistence', t => {
  const { root, inbox } = fixture(t);
  const result = send(inbox,
    { id: 'private-id', message: 'private-output', url: 'https://private-url.invalid', count: 5 },
    { id: 'private-id', message: 'different extra field' },
    { kind: 'ci', status: 'passed' }, { kind: 'ci', status: 'failed' },
    { kind: 'latency', value: 300, threshold: 300 }, { kind: 'latency', value: 325, threshold: 300 },
    { kind: 'regression', value: 99, threshold: 98, direction: 'below' },
    { kind: 'regression', value: 88, threshold: 98, direction: 'below' });
  assert.equal(result.imported, 4);
  assert.equal(result.ignored, 1);
  assert.equal(result.healthy, 3);
  assert.equal(result.total, 7);
  assert.equal(result.items.find(i => i.kind === 'error').count, 5);
  const drafts = result.items.map(observationDraft);
  assert.equal(drafts.filter(d => d.origin === 'incident').length, 3);
  assert.equal(drafts.filter(d => d.origin === 'ci').length, 1);
  assert.ok(drafts.some(d => /at most 300 ms/.test(d.criteria)));
  assert.ok(drafts.some(d => /at least 98/.test(d.criteria)));
  assert.doesNotMatch(JSON.stringify({ result, drafts }), /private-/);
  assert.doesNotMatch(readFileSync(join(root, 'observations.json'), 'utf8'), /private-/);
  assert.deepEqual(new Observations(root).state().items, result.items);
});

test('dismissal is versioned; newer failures reopen exactly the matching source and signal', t => {
  const { inbox } = fixture(t);
  const item = send(inbox, {}).items[0];
  const dismiss = { action: 'dismiss', id: item.id, samples: item.samples };
  assert.ok(inbox.act(dismiss).items[0].dismissed);
  const later = '2026-01-05T00:00:00Z';
  const other = send(inbox, { source: 'test', at: later }, { at: '2025-01-05T00:00:00Z' });
  assert.equal(other.items.length, 2);
  assert.ok(other.items.find(x => x.id === item.id).dismissed);
  const reopened = send(inbox, { at: later, count: 3 }).items.find(x => x.id === item.id);
  assert.equal(reopened.dismissed, undefined);
  assert.equal(reopened.reopened, true);
  assert.equal(reopened.count, 5);
  assert.equal(reopened.first, '2025-01-05T00:00:00.000Z');
  assert.equal(reopened.last, '2026-01-05T00:00:00.000Z');
  assert.throws(() => inbox.act(dismiss), /Refresh/);
});

test('malformed rows, invalid aliases and excessive batches do not partially mutate the inbox', t => {
  const { inbox } = fixture(t);
  for (const data of [{ at: '1900-02-31T00:00:00Z' }, { source: 'bad/alias' }, { kind: 'ci' },
    { count: -4 }, { key: 'runtime-token' }, { kind: 'latency', value: -1, threshold: 5 },
    { kind: 'regression', threshold: 'wrong', value: 1 }, { at: '2300-01-01T00:00:00Z' }])
    assert.throws(() => send(inbox, {}, data), /Line 2/);
  assert.throws(() => inbox.act({ action: 'import', text: rows({}) + '\nprivate-output' }), /line 2/);
  assert.throws(() => inbox.act({ action: 'import', text: 'x'.repeat(65537) }), /KiB/);
  assert.throws(() => send(inbox, ...Array(65).fill({})), /64/);
  assert.equal(inbox.state().total, 0);
  assert.throws(() => normalizeSample({ ...base, kind: 'constructor' }), /choose/i);
});

test('local watcher rejects a hard-linked observation', t => {
  const { root, inbox, folder } = fixture(t);
  inbox.act({ action: 'watch', enabled: true });
  const outside = join(root, 'outside.json');
  writeFileSync(outside, rows({ id: 'not-a-regular-file' }));
  try {
    linkSync(outside, join(folder, 'linked.json'));
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM' && process.env.FOUNDRY_TEST_SANDBOX !== '1')
      return t.skip('Hard-link creation denied in quick check; required by full verification.');
    throw error;
  }
  const result = inbox.act({ action: 'refresh' });
  assert.equal(result.errors, 1);
  assert.equal(result.imported, 0);
});

test('local watcher is opt-in, reads normal files only, and survives restarts without duplicate faults', t => {
  const { root, inbox, folder } = fixture(t);
  inbox.tick(true);
  assert.equal(existsSync(folder), false);
  inbox.act({ action: 'watch', enabled: true });
  const batch = join(folder, 'events.ndjson');
  writeFileSync(batch, rows({ id: 'one' }, { id: 'two' }));
  writeFileSync(join(folder, 'private.dat'), rows({ id: 'ignored' }));
  writeFileSync(join(folder, 'partial.json'), '{');
  const first = inbox.act({ action: 'refresh' });
  assert.equal(first.errors, 1);
  assert.equal(first.imported, 2);
  assert.equal(first.items[0].count, 2);
  assert.equal(existsSync(batch), true);
  const restarted = new Observations(root);
  restarted.tick();
  assert.equal(restarted.state().total, 2);
  writeFileSync(batch, rows({ id: 'two' }, { id: 'three' }));
  const next = restarted.act({ action: 'refresh' });
  assert.equal(next.ignored, 1);
  assert.equal(next.items[0].count, 3);
  restarted.act({ action: 'watch', enabled: false });
  writeFileSync(batch, rows({ id: 'four' }));
  restarted.tick(true);
  assert.equal(restarted.state().total, 3);
});

test('a full inbox retains active faults and makes room by expiring a dismissed group', t => {
  const { inbox } = fixture(t);
  for (const start of [0, 64]) send(inbox, ...Array.from({ length: 64 }, (_, i) => ({ key: 'event-' + (i + start) })));
  assert.throws(() => send(inbox, { key: 'another' }), /Inbox full/);
  const { id, samples } = inbox.state().items[0];
  inbox.act({ action: 'dismiss', id, samples });
  const next = send(inbox, { key: 'another' });
  assert.equal(next.items.length, 128);
  assert.ok(!next.items.some(item => item.id === id));
});
