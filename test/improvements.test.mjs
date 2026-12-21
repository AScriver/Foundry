import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allNodes, configureFoundry, defaultConfig, routedTemplate, setWorkspace } from '../shared/blueprint.mjs';
import { Improvements } from '../server/improvements.mjs';
import { edgesFor } from '../shared/graph.mjs';
import { Operations } from '../server/operations.mjs';
import { Delivery } from '../server/delivery.mjs';
import { draftState, validationNote } from '../ui/improvement-draft.mjs';

const sha = 'b'.repeat(40);
const patch = 'reviewed changes';
const patchId = createHash('sha256').update(patch).digest('hex');
const time = seconds => new Date(seconds * 1000).toISOString();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), '.improvements-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = defaultConfig();
  const target = configureFoundry(config.factories[0], { source: root, ref: 'HEAD' });
  config.factories = [target];
  const history = [];
  function add(id, mode = 'live', factoryId = 'source') {
    history.push({ id, mode, factory: { ...target, id: factoryId }, status: 'failed',
      brief: 'private prompt', results: {}, started: time(0), finished: time(1) });
  }
  add('source1');
  add('preview', 'preview');
  const engine = { root, config, history, get: id => history.find(r => r.id === id),
    canStart: () => true, artifact: () => ({ data: patch }) };
  const services = {
    isSelfProject: async ({ source }) => source === root,
    preflight: async (factory, options) => {
      assert.equal(options.baseline, true);
      return { ok: true, revision: sha, baseline: { status: 'passed', results: [
        { ok: true, nodeId: 'tests', check: 'tests', output: '1 Node test(s) passed.' },
      ] } };
    },
  };
  const calls = [];
  function open() {
    const delivery = new Delivery(engine);
    delivery.perform = async request => {
      calls.push(request);
      const dir = join(root, 'runs', request.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'delivery.json'), JSON.stringify({ ...request, commit: 'c'.repeat(40) }));
    };
    return new Improvements(engine, new Operations(engine, async () => sha), delivery, root, services);
  }
  const tracker = open();
  const current = () => tracker.list().items[0];
  const act = (action, options) => tracker.act({ ...current(), revision: 1, factoryId: target.id, action, ...options });
  return { tracker, engine, target, services, calls, open, add, current, act };
}

function complete({ tracker, engine }) {
  const [entry] = tracker.queue.items;
  tracker.queue.command({ action: 'remove', id: entry.id });
  const { factory, agents, revision } = entry.snapshot;
  const results = {};
  let previous;
  for (const [index, node] of allNodes(factory).entries()) {
    results[node.id] = { status: 'completed', attempt: 1, started: time(index * 2),
      finished: time(index * 2 + 1), matchedEdges: previous ? [{ from: previous }] : [],
      usage: { input_tokens: 10, output_tokens: 1 } };
    previous = node.id;
  }
  const decision = { action: 'approve', nodeId: 'signoff', attempt: 1, time: results.signoff.finished };
  results.review.text = 'PASS';
  results.signoff.decision = decision;
  results.signoff.patchId = results.handoff.patchId = patchId;
  results.signoff.verification = { passed: true, built: true, tests: 1, skipped: 0, sourceRevision: sha, patchId };
  const run = { id: 'candidate', queuedId: entry.id, factory, agents, revision, results, mode: 'live',
    status: 'completed', finished: time(20), started: time(0), sourceRevision: sha,
    decisions: [decision], checkpoint: patchId, approval: { ...decision, patchId } };
  engine.history.push(run);
  return run;
}

test('live findings group by source, survive restart and recur only on new evidence', async t => {
  const { tracker, open, add, current, act } = fixture(t);
  assert.equal(current().count, 1);
  assert.doesNotMatch(JSON.stringify(current()), /private prompt|preview/);
  add('source2');
  add('other', 'live', 'another');
  tracker.scan();
  tracker.scan();
  assert.equal(tracker.list().items.length, 2);
  assert.equal(current().count, 2);
  await act('save', { brief: 'Updated' });
  await act('dismiss');
  const next = open();
  assert.equal(next.list().items[0].status, 'dismissed');
  assert.equal(next.list().items[0].brief, 'Updated');
  add('later');
  tracker.engine.get('later').finished = new Date(Date.now() + 1000).toISOString();
  next.scan();
  assert.equal(next.list().items[0].status, 'draft');
  assert.equal(next.queue.items.length, 0);
});

test('a resumed failure updates one finding across restarts; historical failures do not reopen it', async t => {
  const { tracker, open, engine, add } = fixture(t);
  add('resumed');
  const run = engine.get('resumed');
  const check = allNodes(run.factory).find(n => n.type === 'check');
  const finish = (status, seconds) => {
    run.status = status;
    run.finished = time(seconds);
    const previous = run.results[check.id];
    if (previous) run.retryCount = (run.retryCount || 0) + 1;
    run.results[check.id] = { status, finished: run.finished, previous,
      failureClass: status === 'failed' ? 'environment' : undefined };
  };
  const setup = instance => instance.list().items.find(i => i.kind === 'setup');
  finish('failed', 2);
  tracker.scan();
  await tracker.act({ ...setup(tracker), action: 'dismiss' });
  const dismissed = setup(tracker);
  tracker.scan();
  assert.deepEqual(setup(open()), dismissed);

  finish('failed', 3);
  const restarted = open();
  const repeated = setup(restarted);
  assert.equal(repeated.status, 'draft');
  assert.equal(repeated.count, 1);
  assert.equal(repeated.version, dismissed.version + 1);
  assert.equal(repeated.history.at(-1).resolution.status, 'dismissed');
  assert.equal(repeated.evidence[0].finished, time(3));
  assert.equal(repeated.evidence[0].metrics.retries, 1);
  await assert.rejects(restarted.act({ ...dismissed, action: 'dismiss' }), /changed/);
  await restarted.act({ ...repeated, action: 'dismiss' });

  finish('completed', 4);
  restarted.scan();
  const recovered = setup(restarted);
  assert.equal(recovered.status, 'dismissed');
  assert.equal(recovered.count, 1);
  assert.equal(recovered.evidence[0].status, 'completed');
  assert.equal(recovered.evidence[0].finished, time(4));
  const saved = setup(open());
  assert.equal(saved.status, 'dismissed');
  assert.equal(saved.version, recovered.version);
  assert.deepEqual(saved.evidence, recovered.evidence);
});

test('dispatch requires paused queue, trusted target, blocking checks and passing baseline', async t => {
  const { tracker, target, services, act } = fixture(t);
  tracker.queue.running = true;
  await assert.rejects(act('queue'), /Pause/);
  tracker.queue.running = false;
  target.source += '-foreign';
  await assert.rejects(act('queue'), /worktree/);
  target.source = tracker.engine.root;
  const reviewer = allNodes(target).find(n => n.review);
  reviewer.review = false;
  await assert.rejects(act('queue'), /reviewer/);
  reviewer.review = true;
  services.preflight = async () => ({ ok: true, revision: sha, baseline: { status: 'failed' } });
  tracker.inspect = services.preflight;
  await assert.rejects(act('queue'), /baseline/);
  assert.equal(tracker.queue.items.length, 0);
});

for (const [type, reason] of [['agent', /reviewer/], ['check', /project tests/]]) {
  test('all-join rejects a parallel ' + type + ' bypassing the final writer', async t => {
    const { target, tracker, act } = fixture(t);
    const independent = allNodes(target).find(n => type === 'agent' ? n.review : n.type === 'check');
    target.edges = edgesFor(target);
    const edge = target.edges.find(e => e.to === independent.id);
    assert.equal(edge.from, 'code');
    // Seeing the writer on one possible path is not enough for an any-join.
    independent.join = 'any';
    target.edges.push({ ...edge, from: 'planJob' });
    await assert.rejects(act('queue'), reason);
    target.edges.pop();
    independent.join = 'all';
    edge.from = 'planJob';
    await assert.rejects(act('queue'), reason);
    // Depending on a successful earlier writer still misses the final edit.
    allNodes(target).find(n => n.id === 'planJob').agentId = 'builder';
    await assert.rejects(act('queue'), reason);
    assert.equal(tracker.queue.items.length, 0);
  });
}

test('conditional routes must guarantee successful checks and review before approval', async t => {
  const { tracker, target, act } = fixture(t);
  Object.assign(target, configureFoundry(routedTemplate(), { source: target.source, ref: 'HEAD' }));
  const nodes = allNodes(target);
  const docs = nodes.find(n => n.id === 'docsPatch');
  const checks = docs.checks;
  docs.checks = ['changes'];
  await assert.rejects(act('queue'), /project tests/);
  docs.checks = checks;
  nodes.find(n => n.type === 'gate').join = 'any';
  target.edges.push({ from: 'docsPatch', to: 'signoff', when: 'success' });
  await assert.rejects(act('queue'), /reviewer/);
  target.edges.pop();
  target.edges.push({ from: 'review', to: 'signoff', when: 'failure' });
  await assert.rejects(act('queue'), /reviewer/);
  target.edges.pop();
  nodes.find(n => n.type === 'output').join = 'any';
  target.edges.push({ from: 'review', to: 'handoff', when: 'success' });
  await assert.rejects(act('queue'), /approval/);
  target.edges.pop();
  assert.equal(tracker.queue.items.length, 0);
  await act('queue');
  assert.equal(tracker.queue.items.length, 1);
});

test('queue changes during preparation and duplicate appends leave no phantom task', async t => {
  const { tracker, engine, current, act, target } = fixture(t);
  const queue = tracker.queue;
  queue.resolve = async () => {
    queue.running = true;
    return sha;
  };
  await assert.rejects(act('queue'), /Queue started/);
  queue.running = false;
  queue.resolve = async () => {
    engine.config.revision++;
    return sha;
  };
  await assert.rejects(act('queue'), /configuration changed/);
  queue.resolve = async () => sha;
  const { brief, criteria } = current();
  await queue.enqueue({ brief, criteria, revision: 2, factoryId: target.id, mode: 'live', sourceRevision: sha });
  await assert.rejects(act('queue', { revision: 2 }), /already queued/);
  assert.equal(queue.items.length, 1);
  assert.equal(current().status, 'draft');
});

test('single frozen dispatch, restart linkage and explicit recovery after removal or failure', async t => {
  const f = fixture(t);
  const { tracker, current, open, act } = f;
  const first = act('queue', { dispatchIfRunning: true, mode: 'preview' });
  await assert.rejects(act('queue'), /progress|frozen|changed/);
  await first;
  const [entry] = tracker.queue.items;
  assert.equal(entry.task.mode, 'live');
  assert.equal(entry.task.sourceRevision, sha);
  assert.equal(entry.baseline.status, 'passed');
  assert.equal(open().list().items[0].status, 'queued');
  await assert.rejects(act('save'), /frozen/);
  tracker.queue.command({ action: 'remove', id: entry.id });
  assert.equal(current().status, 'removed');
  await act('queue');
  complete(f).status = 'failed';
  assert.equal(open().list().items[0].runId, 'candidate');
  await assert.rejects(act('promote'), /Finish a live/);
  await act('queue');
  assert.equal(tracker.queue.items.length, 1);
  assert.equal(current().history.at(-1).runId, 'candidate');
});

test('retry and replacement are mutually exclusive in either order, including after restart', async t => {
  const f = fixture(t);
  const { tracker, engine, open, act } = f;
  await act('queue');
  const run = complete(f);
  run.status = 'failed';
  const request = { id: run.id };
  let retries = 0;
  engine.retryRequest = data => {
    assert.equal(data, request);
    retries++;
    run.status = 'running';
    delete run.finished;
  };
  tracker.retryRequest(request);
  await assert.rejects(act('queue'), /frozen/);
  assert.equal(tracker.queue.items.length, 0);
  run.status = 'failed';
  run.finished = time(30);
  const replacement = act('queue');
  assert.throws(() => tracker.retryRequest(request), /progress/);
  await replacement;
  assert.throws(() => tracker.retryRequest(request), /superseded/);
  assert.throws(() => open().retryRequest(request), /superseded/);
  assert.equal(retries, 1);
  assert.equal(tracker.queue.items.length, 1);
});

test('refresh preserves dirty fields until explicit reconciliation and updates clean drafts', () => {
  const item = { version: 1, brief: 'saved', criteria: 'tests', editable: true };
  const draft = { ...item, brief: 'unsaved', criteria: 'more tests' };
  const next = { ...item, version: 2 };
  assert.deepEqual(draftState(next, draft), {
    version: 1, brief: 'unsaved', criteria: 'more tests', conflict: true,
  });
  assert.equal(draftState(next, { ...draft, version: 2 }).conflict, false);
  assert.equal(draftState({ ...next, brief: 'updated' }, null).brief, 'updated');
  assert.equal(draftState({ ...item, editable: false }, draft).conflict, true);
});

test('restart consumes interrupted dispatch only when a run exists and rejects ambiguous candidates', async t => {
  const f = fixture(t);
  await f.act('queue');
  const [entry] = f.tracker.queue.items;
  entry.dispatching = true;
  f.tracker.queue.persist();
  assert.match(f.open().queue.items[0].blocked, /stopped/);
  const run = complete(f);
  writeFileSync(f.tracker.queue.queueFile, JSON.stringify([entry]));
  const resumed = f.open();
  assert.throws(() => resumed.queue.command({ action: 'run', id: entry.id }), /no longer exists/);
  assert.equal(f.open().queue.items.length, 0);
  assert.equal(resumed.list().items[0].status, 'eligible');
  const duplicate = { ...run, id: 'duplicate', finished: null };
  f.engine.history.push(duplicate);
  const blocked = resumed.list().items[0];
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.editable, false);
  assert.deepEqual(blocked.runIds, ['candidate', 'duplicate']);
  duplicate.finished = time(30);
  assert.equal(resumed.list().items[0].editable, true);
});

for (const [revision, reason] of [['a'.repeat(40), /source moved/], [sha, /working copy/]]) {
  test('Delivery rejection survives restart and allows replacement: ' + reason, async t => {
    const f = fixture(t);
    await f.act('queue');
    const run = complete(f);
    f.tracker.delivery = new Delivery(f.engine, {
      resolveSource: async () => revision, createPatch: async () => 'changed',
    });
    await assert.rejects(f.act('promote', { branch: 'wrong/name' }), /namespace/);
    assert.equal(f.current().status, 'eligible');
    await assert.rejects(f.act('promote', { branch: 'foundry/fix' }), reason);
    const resumed = f.open();
    const item = resumed.list().items[0];
    assert.equal(item.status, 'blocked');
    assert.match(item.blockers.join(' '), reason);
    assert.equal(resumed.queue.items.length, 0);
    await resumed.act({ ...item, action: 'queue', factoryId: f.target.id, revision: 1 });
    assert.notEqual(resumed.queue.items[0].id, run.queuedId);
    assert.equal(resumed.list().items[0].status, 'queued');
  });
}

test('an unresolved local branch intent blocks promotion and replacement after restart', async t => {
  const f = fixture(t);
  await f.act('queue');
  const run = complete(f);
  mkdirSync(join(f.engine.root, 'runs', run.id), { recursive: true });
  f.tracker.delivery.saveReceipt(run.id, {
    pending: { branch: 'foundry/interrupted', commit: sha, patchId },
  });
  const restarted = f.open();
  const [item] = restarted.list().items;
  assert.equal(item.status, 'blocked');
  assert.equal(item.editable, false);
  await assert.rejects(restarted.act({ ...item, action: 'promote', branch: 'foundry/other' }), /interrupted/);
  assert.equal(f.calls.length, 0);
});

test('promotion rechecks actual evidence, records only local delivery, and needs explicit validation', async t => {
  const f = fixture(t);
  const { tracker, current, act, open, calls, engine, add } = f;
  await act('queue');
  const run = complete(f);
  assert.equal(current().status, 'eligible');
  const request = { ...current(), action: 'promote', branch: 'foundry/fix' };
  run.results.signoff.verification.patchId = 'd'.repeat(64);
  await assert.rejects(tracker.act(request), /full build/);
  run.results.signoff.verification.patchId = patchId;
  engine.artifact = () => ({ data: 'changed' });
  await assert.rejects(tracker.act(request), /changed/);
  engine.artifact = () => ({ data: patch });
  await assert.rejects(act('promote', { patchId: 'stale' }), /changed/);
  assert.equal(calls.length, 0);
  await tracker.act(request);
  assert.deepEqual(calls.map(c => c.action), ['branch']);
  assert.equal(open().list().items[0].status, 'branch-ready');
  await assert.rejects(tracker.act(request));
  await assert.rejects(act('close', { runId: 'stale', patchId, note: 'Previous validation' }), /changed/);
  await assert.rejects(act('close', { runId: run.id, patchId, note: '   ' }), /Validation note/);
  await act('close', { runId: run.id, patchId, note: 'Confirmed in local QA' });
  assert.equal(open().list().items[0].status, 'closed');
  add('again');
  engine.get('again').finished = new Date(Date.now() + 1000).toISOString();
  tracker.scan();
  assert.equal(current().status, 'draft');
  assert.equal(current().history.at(-1).resolution.receipt.branch, 'foundry/fix');
  assert.equal(tracker.queue.items.length, 0);
});

test('reject a report-only destination before authorizing live work', async t => {
  const { tracker, target, act } = fixture(t);
  allNodes(target).find(n => n.type === 'output').patch = false;
  await assert.rejects(act('queue'), /patch artifact/);
  assert.equal(tracker.queue.items.length, 0);
});

function projectFixture(t) {
  const f = fixture(t);
  const { engine, target, tracker, add } = f;
  const source = join(engine.root, 'project');
  const plain = setWorkspace(routedTemplate(), source, 'main');
  allNodes(plain).find(n => n.id === 'tests').checks = ['changes', 'tests'];
  Object.assign(target, plain, { fullVerification: false });
  const record = (id, settings = {}) => {
    add(id, 'live', target.id);
    const r = engine.get(id);
    Object.assign(r.factory, settings);
    Object.assign(r, { status: 'completed', repairs: 1, sourceRevision: sha,
      results: { tests: { status: 'completed', previous: {
        status: 'failed', failureClass: 'regression', error: 'private error' } } } });
    tracker.scan();
  };
  record('regression');
  const current = () => tracker.list().items.find(i => i.evidence.some(e => e.id === 'regression'));
  return { ...f, source, record, current,
    act: (action, extra) => tracker.act({ ...current(), revision: 1, factoryId: target.id, action, ...extra }) };
}

test('one repaired project regression creates an isolated draft even when the run succeeds', async t => {
  const { current, source, target, tracker, record, act, engine, open } = projectFixture(t);
  const item = current();
  assert.equal(item.scope, 'project');
  assert.equal(item.source, source);
  assert.equal(item.kind, 'rework');
  assert.match(item.brief, /baseline.*Node tests.*ultimately completed/);
  assert.doesNotMatch(JSON.stringify(item), /private|Foundry/);
  record('second', { source: source + ' clone' });
  record('different', { ref: 'other' });
  assert.equal(tracker.list().items.filter(i => i.scope === 'project').length, 3);
  assert.equal(current().count, 1);
  assert.equal(tracker.queue.items.length, 0);
  target.source += ' clone';
  await assert.rejects(act('queue', { scope: 'self' }), /original project/);
  target.source = source;
  target.ref = 'other';
  await assert.rejects(act('queue'), /original project/);
  target.ref = 'main';
  target.fullVerification = true;
  await assert.rejects(act('queue'), /Git factory/);
  target.fullVerification = false;
  const checks = allNodes(target).find(n => n.id === 'tests');
  checks.checks = ['changes'];
  await assert.rejects(act('queue'), /project tests/);
  checks.checks.push('tests');
  await act('queue');
  const task = current().task;
  assert.equal(task.source, source);
  assert.equal(task.scope, 'project');
  assert.equal(task.ref, 'main');
  assert.equal(task.sourceRevision, sha);
  assert.equal(tracker.queue.running, false);
  assert.equal(open().list().items.find(i => i.id === item.id).status, 'queued');
  assert.equal(engine.history.length, 5);
});

test('project promotion uses matching checks, baseline and branch; a new correction reopens the same project only', async t => {
  const f = projectFixture(t);
  const { current, act, tracker, record, open, engine } = f;
  await act('queue', { brief: 'Protect the original boundary.' });
  const job = complete(f);
  const { results } = job;
  results.docsPatch = { status: 'skipped' };
  results.review.matchedEdges = [{ from: 'tests' }];
  results.classify.branch = 'no';
  delete results.signoff.verification;
  assert.equal(current().status, 'blocked');
  job.baseline = { status: 'passed', results: [{ ok: true, nodeId: 'tests', check: 'tests', output: '1 Node test(s) passed.' }] };
  results.tests.testCounts = { tests: 1 };
  job.expectedRevision = sha;
  assert.equal(current().status, 'eligible');
  job.baseline.results[0].nodeId = 'wrong';
  assert.equal(current().status, 'blocked');
  job.baseline.results[0].nodeId = 'tests';
  results.review.text = 'REVISE';
  assert.equal(current().status, 'blocked');
  results.review.text = 'PASS';
  const promote = () => act('promote', { branch: 'foundry/prevent' });
  const originalIdentity = tracker.identity;
  tracker.identity = async () => true;
  await assert.rejects(promote(), /self-maintenance/);
  tracker.identity = originalIdentity;
  await promote();
  await act('close', { note: 'Regression guard verified' });
  const lookup = () => open().list().items.find(i => i.id === current().id);
  assert.equal(lookup().status, 'closed');
  record('elsewhere', { source: engine.root + '-other' });
  assert.equal(lookup().status, 'closed');
  record('recurring');
  assert.equal(lookup().status, 'draft');
  assert.equal(lookup().history.at(-1).resolution.note, 'Regression guard verified');
  assert.equal(lookup().history.at(-1).brief, 'Protect the original boundary.');
  assert.notEqual(lookup().brief, 'Protect the original boundary.');
  assert.equal(lookup().count, 2);
  assert.equal(tracker.queue.items.length, 0);
});

test('validation notes cannot follow a recurring finding to a replacement candidate', () => {
  const item = { id:'finding', status:'branch-ready', runId:'one', receipt:{ commit:'first' } };
  const draft = { runId:'one', commit:'first', note:'Verified first run' };
  assert.equal(validationNote(item, draft), draft.note);
  assert.equal(validationNote({ ...item, status:'closed' }, draft), '');
  assert.equal(validationNote({ ...item, runId:'two' }, draft), '');
  assert.equal(validationNote({ ...item, receipt:{commit:'other'} }, draft), '');
  assert.equal(validationNote(item, null), '');
});

test('project intake refuses inventory-only commands even with an otherwise valid approval workflow', async t => {
  const f = projectFixture(t);
  const suite = allNodes(f.target).find(n => n.id === 'tests');
  suite.checks = ['changes', 'command'];
  suite.argv = ['dotnet', 'sln', './Example.sln', 'list'];
  await assert.rejects(f.act('queue'), /project tests/);
  assert.equal(f.tracker.queue.items.length, 0);
});

test('a finding and saved prevention plan are bound to the exact snapshot scope', async t => {
  const f = projectFixture(t);
  const item = f.current();
  const prevention = { strategy: 'static', invariant: 'A client file must never import a server module.' };
  await f.act('save', { prevention });
  const draft = { ...f.current(), prevention: { ...prevention, strategy: 'api' } };
  assert(draftState({ ...f.current(), version: 5000 }, draft).conflict);
  const restored = f.open().list().items.find(i => i.id === item.id);
  assert.deepEqual(restored.prevention, prevention);
  f.record('other-scope', { scope: ['Projects/WWW/'] });
  assert.equal(f.current().count, 1);
  f.target.scope = ['Projects/WWW/'];
  await assert.rejects(f.act('queue'), /scope/);
  delete f.target.scope;
  await assert.rejects(f.act('save', { prevention: { strategy:'invalid', invariant:'No' } }), /strategy/);
  await assert.rejects(f.act('queue', { prevention: { strategy:'tool', invariant:' ' } }), /invariant/);
  await f.act('queue');
  const [entry] = f.tracker.queue.items;
  assert(entry.task.brief.includes(prevention.invariant));
  assert(entry.task.brief.includes('Static check'));
  assert(!entry.task.brief.includes('private error'));
});

test('host profile requires a reviewed commit and explicit trust before running a baseline', async t => {
  const f = projectFixture(t);
  f.target.verification = { kind: 'node', project:'package.json', restore:false, build:false };
  const inspect = f.tracker.inspect;
  f.tracker.inspect = () => { throw Error('Unexpected host execution'); };
  await assert.rejects(f.act('queue', { expectedRevision:sha }), /authorize/);
  await assert.rejects(f.act('queue', { trustHost:true }), /revision/);
  f.tracker.inspect = async (factory, options) => {
    assert.equal(options.trustHost, true);
    assert.equal(options.expectedRevision, sha);
    const report = await inspect(factory, options);
    report.baseline.projectVerification = { sourceRevision:sha, passed:true, tests:2, skipped:0 };
    return report;
  };
  await f.act('queue', { trustHost:true, expectedRevision:sha });
  assert.equal(f.tracker.queue.items[0].baseline.projectVerification.tests, 2);
});
