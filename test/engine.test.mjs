import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { allNodes, configureFoundry, defaultConfig, developerReturn, routedTemplate, validateConfig, validateStart } from '../shared/blueprint.mjs';
import { edgesFor } from '../shared/graph.mjs';

import { analyzeRuns, summarizeRun } from '../shared/metrics.mjs';

// Exercise the real scheduler, events, configuration and disk persistence, but
// never invoke Codex, git, a project script, or the production data directory.
async function fixture(t, overrides = {}) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'foundry-engine-'));
  const services = {
    delay: 1,
    prepareWorkspace: async (dir) => ({ cwd: join(dir, 'mock'), revision: 'fixture-sha' }),
    runCodex: async () => ({ text: 'PASS' }),
    runCheck: async (_, name) => name + ' OK',
    createPatch: async () => 'example patch',
    ...overrides,
  };
  const state = join(root, 'data');
  const reopen = () => new FactoryEngine(state, services);
  const engine = reopen();
  t.after(async () => {
    const jobs = [...engine.parked.values(), engine.active].filter(Boolean);
    for (const job of jobs) engine.action(job.r.id, 'stop');
    await Promise.all(jobs.map((job) => job.done));
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const request = {
    revision: engine.config.revision,
    factoryId: engine.config.factories[0].id,
    brief: 'Fixture task',
    criteria: 'Fixture acceptance',
    mode: 'live',
  };
  async function restartCopy(name = 'restored') {
    const restart = join(root, name);
    await cp(state, restart, { recursive: true });
    return new FactoryEngine(restart, services);
  }
  return { engine, request, reopen, restartCopy };
}

test('Foundry setup selects quick checks and preserves a compatible custom suite', () => {
  const target = { source: 'linked', ref: 'feature/current',
    suites: ['test/metrics.test.mjs', 'test/benchmarks.test.mjs', 'test/nodes.test.mjs'] };
  const factory = configureFoundry(defaultConfig().factories[0], target);
  assert.equal(factory.source, target.source);
  assert.equal(factory.ref, target.ref);
  assert.equal(factory.layers[0].nodes[0].brief, '');
  assert.equal(factory.layers[0].nodes[0].criteria, '');
  const check = factory.layers.flatMap((l) => l.nodes).find((n) => n.type === 'check');
  assert.equal(factory.requireApproval, true);
  assert.equal(factory.fullVerification, true);
  assert.deepEqual(check.checks, ['changes', 'syntax', 'command']);
  const quick = ['node', '--test', 'test/metrics.test.mjs', 'test/benchmarks.test.mjs'];
  assert.deepEqual(check.argv, quick);
  check.argv = ['node', '--test', 'test/custom.test.mjs'];
  const selected = () => configureFoundry(factory, target).layers.flatMap((l) => l.nodes)
    .find((n) => n.type === 'check').argv;
  assert.deepEqual(selected(), quick);
  check.argv = ['node', '--test', '--test-reporter=tap', 'test/metrics.test.mjs'];
  assert.deepEqual(selected(), check.argv);
  for (const flags of [['--test-concurrency=1'], ['--test-concurrency', '1'], ['--test-timeout', '5000'],
    ['--test-timeout=5000'], ['--test-isolation', 'none'], ['--test-reporter', 'tap', '--test-timeout', '5000']]) {
    const command = ['node', '--test', ...flags, 'test/metrics.test.mjs'];
    check.argv = [...command];
    assert.deepEqual(selected(), command);
  }
  check.argv = ['node', '--test', '--test-skip-pattern=^paths outside the snapshot, links and non-text inputs stop the check even for negative rules$', 'test/*.test.mjs'];
  assert.deepEqual(selected(), check.argv);
  check.argv = ['node', '--test', '--test-concurrency', '0', 'test/metrics.test.mjs'];
  assert.deepEqual(selected(), quick);
  check.argv = ['node', '--test', 'test/meter.test.mjs'];
  assert.deepEqual(selected(), quick);
  target.suites.push('test/meter.test.mjs');
  assert.deepEqual(selected(), check.argv);
  check.argv = ['node', '--test', '--test-isolation=none', 'test/meter.test.mjs'];
  assert.deepEqual(selected(), check.argv);
  check.argv = ['node', '--test', '--test-reporter-destination=results', 'test/metrics.test.mjs'];
  assert.deepEqual(selected(), quick);
  check.argv = ['node', '--test', 'test/nodes.test.mjs'];
  assert.deepEqual(selected(), quick);
});

test('Foundry setup preserves --test-isolation=none even without fallback suites', () => {
  const config = defaultConfig();
  const target = { source: 'linked', ref: 'feature/current' };
  const draft = configureFoundry(config.factories[0], target);
  const command = ['node', '--test', '--test-isolation=none', 'test/meter.test.mjs'];
  for (const node of allNodes(draft)) {
    if (node.type === 'check') node.argv = [...command];
  }
  const factory = configureFoundry(draft, { ...target, suites: ['test/meter.test.mjs'] });
  validateConfig({ ...config, factories: [factory] });
  assert.deepEqual(allNodes(factory).find((node) => node.type === 'check').argv, command);
});

test('Foundry setup connects a missing quick check before approval in automatic and manual graphs', () => {
  for (const manual of [false, true]) {
    const config = defaultConfig();
    const draft = config.factories[0];
    draft.layers[3].nodes = draft.layers[3].nodes.filter((node) => node.type !== 'check');
    if (manual) draft.edges = edgesFor(draft);
    const target = { source: join(tmpdir(), 'linked'), ref: 'main' };
    const factory = configureFoundry(configureFoundry(draft, target), target);
    validateConfig({ ...config, factories: [factory] });
    const checks = allNodes(factory).filter((node) => node.type === 'check');
    assert.equal(checks.length, 1);
    const [check] = checks;
    assert.deepEqual(check.checks, ['changes', 'syntax', 'command']);
    assert.deepEqual(check.argv, ['node', '--test', 'test/metrics.test.mjs', 'test/benchmarks.test.mjs']);
    const edges = edgesFor(factory);
    assert.ok(edges.some((edge) => edge.from === 'review' && edge.to === check.id));
    assert.deepEqual(edges.filter((edge) => edge.to === 'signoff'),
      [{ from: check.id, to: 'signoff', when: 'success' }]);
  }
});

test('full verification rejects an approval before a writer instead of stranding an empty patch', () => {
  const config = defaultConfig();
  const f = configureFoundry(config.factories[0], { source: join(tmpdir(), 'linked'), ref: 'main' });
  const gate = allNodes(f).find((n) => n.type === 'gate');
  f.layers.splice(1, 0, { id: 'early', name: 'Intake review', nodes: [{ ...gate, id: 'earlyGate' }] });
  config.factories = [f];
  assert.throws(() => validateStart(f, "Task", "Verify", config.agents), /every approval gate after the final writer/);
  f.fullVerification = false;
  assert.doesNotThrow(() => validateStart(f, "Task", "Verify", config.agents));
});

test('an empty verified route fails with guidance instead of parking an unapprovable run', async (t) => {
  const { engine, request } = await fixture(t, {
    isSelfProject: async () => true,
    createPatch: async () => '',
  });
  const task = projectRequest(engine, request);
  task.snapshot.factory = configureFoundry(task.snapshot.factory, { source: task.snapshot.factory.source, ref: 'main' });
  const run = engine.start(task);
  await until(run, 'failed');
  assert.match(run.results.signoff.error, /non-empty patch/);
  assert.equal(run.gate, null);
  assert.equal(run.approval, undefined);
});

test('only a confirmed current gate can verify; approval and report require matching evidence', async (t) => {
  let calls = 0, patch = 'diff';
  const { engine, request } = await fixture(t, {
    installation: 'installed',
    isSelfProject: async () => true,
    createPatch: async () => patch,
    verifyFoundry: async (options) => {
      calls++;
      assert.equal(options.installation, 'installed');
      assert.equal(options.patch, 'diff');
      assert.equal(options.source, task.snapshot.factory.source);
      return { passed: true, tests: 10, skipped: 0, durationMs: 20, built: true,
        patchId: data.patchId, sourceRevision: options.sourceRevision };
    },
  });
  const task = projectRequest(engine, request);
  task.snapshot.factory = configureFoundry(task.snapshot.factory, { source: task.snapshot.factory.source, ref: 'main' });
  const run = engine.start(task);
  await until(run, 'waiting');
  const { id, gate, workspace, sourceRevision } = run;
  const result = run.results[gate];
  const { attempt, patchId } = result;
  const data = { id, gate, attempt, workspace, sourceRevision, patchId, confirm: true };
  const approve = () => engine.action(id, 'approve', gate, '', attempt);
  assert.throws(approve, /verification/);
  await assert.rejects(engine.verify({ ...data, confirm: false }), /Confirm/);
  for (const key of ['id', 'gate', 'attempt', 'workspace', 'sourceRevision', 'patchId'])
    await assert.rejects(engine.verify({ ...data, [key]: 'stale' }), /Stale|pending/);
  patch = 'changed';
  await assert.rejects(engine.verify(data), /changed/);
  assert.equal(calls, 0);
  patch = 'diff';
  const pending = engine.verify({ ...data, installation: 'foreign' });
  assert.throws(approve, /finish/);
  await assert.rejects(engine.verify(data), /already/);
  const evidence = await pending;
  assert.deepEqual(result.verification, evidence);
  await assert.rejects(engine.verify(data), /already/);
  assert.equal(calls, 1);
  patch = 'post-verification edit';
  await assert.rejects(approve(), /changed/);
  assert.equal(run.status, 'waiting');
  assert.equal(result.verification, undefined);
  assert.throws(approve, /verification/);
  patch = 'diff';
  await engine.verify(data);
  await approve();
  await until(run, 'completed');
  const report = JSON.parse(await readFile(join(engine.root, 'runs', id, 'report.txt'), 'utf8'));
  assert.deepEqual(report.verification, evidence);
});

test('full verification rejects skips, expires on revision, and never runs for preview', async (t) => {
  let calls = 0;
  const { engine, request } = await fixture(t, {
    isSelfProject: async () => true,
    verifyFoundry: async ({ sourceRevision }) => ({
      passed: true, tests: 3, built: true, skipped: ++calls === 1 ? 1 : 0, durationMs: 4,
      sourceRevision, patchId: engine.active.r.checkpoint,
    }),
  });
  const task = projectRequest(engine, request);
  task.snapshot.factory.fullVerification = true;
  const preview = engine.start({ ...task, mode: 'preview' });
  await until(preview, 'waiting');
  await assert.rejects(engine.verify({ id: preview.id, gate: preview.gate, confirm: true }), /live/);
  engine.action(preview.id, 'approve', preview.gate, '', 1);
  await until(preview, 'completed');
  assert.equal(calls, 0);

  const run = engine.start(task);
  await until(run, 'waiting');
  const { id, gate, sourceRevision, workspace } = run;
  const data = { id, gate, sourceRevision, workspace, attempt: 1, patchId: run.checkpoint, confirm: true };
  await assert.rejects(engine.verify(data), /Incomplete/);
  assert.throws(() => engine.action(id, 'approve', gate, '', 1), /verification/);
  await engine.verify(data);
  engine.action(id, 'revise', gate, 'Revise the patch.', 1);
  await until(run, 'waiting');
  assert.equal(run.results[gate].attempt, 2);
  assert.equal(run.results[gate].verification, undefined);
  await assert.rejects(engine.verify(data), /Stale/);
  assert.throws(() => engine.action(id, 'approve', gate, '', 2), /verification/);
  assert.equal(calls, 2);
});

async function until(run, status) {
  const end = Date.now() + 3000;
  while (run.status !== status && !run.finished && Date.now() < end) await delay(2);
  assert.equal(run.status, status, 'Unexpected state: ' + JSON.stringify(run.events.slice(-3)));
}

function projectRequest(engine, request, source = join(tmpdir(), 'other-project')) {
  const { factories, agents, revision } = structuredClone(engine.config);
  const factory = factories[0];
  factory.source = source;
  for (const node of factory.layers.flatMap((layer) => layer.nodes)) {
    if (node.checks) node.checks = node.checks.filter((name) => name !== 'scenario');
  }
  return { ...request, snapshot: { factory, agents, revision } };
}

test('parking holds project identity across factories, path aliases and retries but releases the executor', async (t) => {
  const { engine, request } = await fixture(t);
  const other = projectRequest(engine, request);
  assert.throws(() => engine.park(), /pending approval/);
  const prior = engine.start(other);
  assert.throws(() => engine.park(), /pending approval/);
  await until(prior, 'waiting');
  engine.action(prior.id, 'reject', prior.gate, '', 1);
  await until(prior, 'rejected');
  const a = engine.start(other);
  await until(a, 'waiting');
  const job = engine.active;
  assert.equal(engine.park(), a);
  assert.equal(engine.active, null);
  assert.equal(engine.get(a.id), a);
  assert.equal(engine.parked.get(a.id), job);
  const alias = projectRequest(engine, request, a.factory.source + '/child/../');
  alias.snapshot.factory.id = alias.factoryId = 'alternate';
  if (process.platform === 'win32') alias.snapshot.factory.source = alias.snapshot.factory.source.toUpperCase();
  assert.equal(engine.canStart(alias.snapshot.factory), false);
  assert.throws(() => engine.start({ ...alias, mode: 'preview' }), /project/);
  assert.throws(() => engine.retry(prior.id), /project/);
  assert.equal(engine.get(prior.id).retryCount, 0);
  assert.equal(engine.canStart(engine.config.factories[0]), true);
  engine.action(a.id, 'stop');
  await job.done;
  assert.equal(engine.parked.size, 0);
  assert.equal(engine.canStart(alias.snapshot.factory), true);
});

test('an approval cannot preempt executing work; stopping a parked gate leaves the executor intact', async (t) => {
  const { engine, request } = await fixture(t);
  const a = engine.start(request);
  await until(a, 'waiting');
  const gate = engine.active;
  engine.park();
  assert.equal(engine.canStart({ id: 'another-bundled', source: '' }), false);
  const b = engine.start({ ...projectRequest(engine, request), mode: 'preview' });
  const worker = engine.active;
  assert.equal(engine.canStart({ source: 'third' }), false);
  assert.throws(() => engine.start(request), /running/);
  assert.throws(() => engine.action(a.id, 'approve', a.gate, '', 1), /wait until/i);
  assert.throws(() => engine.action(a.id, 'resume'), /parked run/);
  assert.equal(a.decisions.length, 0);
  engine.action(a.id, 'stop');
  await gate.done;
  assert.equal(engine.active, worker);
  assert.equal(worker.signal.aborted, false);
  assert.equal(engine.parked.size, 0);
  assert.equal(a.status, 'stopped');
  assert.equal(a.results.handoff, undefined);
  assert.deepEqual(
    engine.history.map((entry) => [entry.id, entry.status]),
    [
      [b.id, 'running'],
      [a.id, 'stopped'],
    ],
  );
  await until(b, 'waiting');
  engine.action(b.id, 'approve', b.gate, '', 1);
  await until(b, 'completed');
  assert.equal(engine.get(a.id).status, 'stopped');
});

test('only a valid decision swaps waiting jobs; completion preserves other approvals and history order', async (t) => {
  const { engine, request, restartCopy } = await fixture(t);
  const a = engine.start(request);
  await until(a, 'waiting');
  engine.action(a.id, 'revise', a.gate, 'Add coverage.', 1);
  await until(a, 'waiting');
  engine.park();
  const b = engine.start(projectRequest(engine, request));
  await until(b, 'waiting');
  const restarted = await restartCopy();
  assert.equal(restarted.parked.size, 0);
  assert.equal(restarted.active, null);
  for (const { id, gate } of [a, b]) {
    assert.equal(restarted.get(id).status, 'interrupted');
    assert.throws(() => restarted.action(id, 'approve', gate, '', 2), /no longer active/);
  }
  assert.throws(() => engine.action(a.id, 'reject', 'other-gate', '', 2), /not pending/);
  assert.throws(() => engine.action(a.id, 'approve', a.gate, '', 1), /stale/);
  assert.throws(() => engine.action(a.id, 'revise', a.gate, '   ', 2), /comment/);
  assert.equal(engine.active.r, b);
  assert.equal(engine.parked.get(a.id).r, a);
  engine.action(a.id, 'approve', a.gate, 'Reviewed.', 2);
  assert.equal(engine.active.r, a);
  assert.equal(engine.parked.get(b.id).r, b);
  assert.equal(b.decisions.length, 0);
  await until(a, 'completed');
  assert.equal(engine.active, null);
  assert.equal(engine.get(b.id), b);
  assert.deepEqual(
    engine.history.map((entry) => [entry.id, entry.status]),
    [
      [b.id, 'waiting'],
      [a.id, 'completed'],
    ],
  );
  engine.action(b.id, 'reject', b.gate, '', 1);
  await until(b, 'rejected');
  assert.equal(engine.parked.size, 0);
  assert.equal(engine.get(a.id).approval.attempt, 2);
  assert.deepEqual(
    engine.history.map((entry) => entry.status),
    ['rejected', 'completed'],
  );
});

test('multiple parked approvals retain independent project locks and history after out-of-order stops', async (t) => {
  const { engine, request, reopen } = await fixture(t);
  const jobs = [];
  for (const source of ['first', 'second', 'third']) {
    const run = engine.start(projectRequest(engine, request, join(tmpdir(), source)));
    await until(run, 'waiting');
    jobs.push(engine.active);
    engine.park();
  }
  assert.equal(engine.parked.size, 3);
  for (const job of jobs) assert.equal(engine.canStart(job.r.factory), false);
  const [a, b, c] = jobs;
  engine.action(b.r.id, 'stop');
  await b.done;
  assert.equal(engine.canStart(b.r.factory), true);
  assert.equal(engine.canStart(c.r.factory), false);
  engine.action(a.r.id, 'approve', a.r.gate, '', 1);
  await a.done;
  assert.equal(engine.get(c.r.id), c.r);
  engine.action(c.r.id, 'stop');
  await c.done;
  assert.equal(engine.parked.size, 0);
  const expected = [
    [c.r.id, 'stopped'],
    [b.r.id, 'stopped'],
    [a.r.id, 'completed'],
  ];
  for (const instance of [engine, reopen()]) {
    assert.deepEqual(
      instance.history.map((entry) => [entry.id, entry.status]),
      expected,
    );
  }
});

test('resuming a pause requested during patch creation cannot grant gate approval', async (t) => {
  const started = Promise.withResolvers();
  const patch = Promise.withResolvers();
  const { engine, request } = await fixture(t, {
    createPatch: () => {
      started.resolve();
      return patch.promise;
    },
  });
  const run = engine.start(request);
  await started.promise;
  engine.action(run.id, 'pause');
  patch.resolve('unreviewed patch');
  await until(run, 'waiting');
  // The engine may reject "resume" or clear a pending pause. It must never
  // substitute "resume" for an explicit decision on the pending approval.
  try {
    engine.action(run.id, 'resume');
  } catch (err) {
    assert.match(err.message, /not available|approval|waiting/i);
  }
  await delay(0);
  assert.equal(run.status, 'waiting');
  assert.equal(run.results.handoff, undefined);
  engine.action(run.id, 'reject', run.gate);
  await until(run, 'rejected');
});

// The real scheduler with simulated workers; simple branch conditions use
// the production utility implementation. No Codex inference is performed.
function forkFactory(engine, configure = () => {}) {
  const next = structuredClone(engine.config);
  const f = next.factories[0];
  const planner = f.layers[1].nodes[0];
  const condition = {
    id: 'decide',
    name: 'Classify',
    type: 'condition',
    target: 'brief',
    operator: 'includes',
    value: 'code',
  };
  const code = { ...planner, id: 'codePath', name: 'Feature branch', outputName: 'Code plan' };
  const docs = { ...planner, id: 'docsPath', name: 'Documentation branch', outputName: 'Docs plan' };
  const merge = { ...planner, id: 'merge', name: 'Summarize', join: 'any' };
  f.layers = [
    f.layers[0],
    { id: 'router', name: 'Route', nodes: [condition] },
    { id: 'paths', name: 'Alternatives', nodes: [code, docs] },
    { id: 'summary', name: 'Summary', nodes: [merge] },
    f.layers.at(-1),
  ];
  f.edges = [
    { from: 'brief', to: 'decide', when: 'success' },
    { from: 'decide', to: 'codePath', when: 'yes', label: 'Code' },
    { from: 'decide', to: 'docsPath', when: 'no' },
    { from: 'codePath', to: 'merge', when: 'success' },
    { from: 'docsPath', to: 'merge', when: 'success' },
    { from: 'merge', to: 'handoff', when: 'success' },
  ];
  configure(f, merge);
  return next;
}

test('branch routes skip untaken work and pass only selected ancestors with output provenance', async (t) => {
  const calls = [];
  const { engine, request } = await fixture(t, {
    runCodex: async ({ prompt, onEvent }) => {
      calls.push(prompt);
      onEvent('Inspecting fixture');
      return { text: 'A typed handoff.' };
    },
  });
  const config = forkFactory(engine, (f, merge) => {
    f.lessons = ['Check boundary behavior.'];
    merge.contextIds = ['docsPath', 'codePath'];
  });
  const { revision } = engine.save(config);
  const run = engine.start({ ...request, revision, brief: 'Read the docs' });
  await until(run, 'completed');
  assert.equal(calls.length, 2);
  assert.equal(run.results.decide.branch, 'no');
  assert.equal(run.results.codePath.status, 'skipped');
  assert.equal(run.results.docsPath.matchedEdges[0].when, 'no');
  assert.deepEqual(
    run.results.merge.inputs.map((v) => v.id),
    ['docsPath'],
  );
  assert.equal(run.results.merge.inputs[0].attempt, 1);
  assert.equal(run.results.merge.prompt, calls[1]);
  assert.match(calls[1], /Docs plan: A typed handoff/);
  assert.doesNotMatch(calls[1], /Code plan:/);
  assert.match(calls[0], /Check boundary behavior/);
  assert.ok(run.results.merge.trace.some((entry) => entry.message === 'Inspecting fixture'));
  const preview = engine.start({ ...request, mode: 'preview', revision, brief: 'Update code' });
  await until(preview, 'completed');
  assert.equal(preview.results.decide.branch, 'yes');
  assert.equal(preview.results.codePath.status, 'completed');
  assert.equal(preview.results.docsPath.status, 'skipped');
  assert.equal(calls.length, 2);
});

test('all-join cannot deliver from a missing path and always does not resurrect a skipped branch', async (t) => {
  const { engine, request } = await fixture(t);
  const config = forkFactory(engine, (f, merge) => {
    merge.join = 'all';
    f.edges.at(-1).when = 'always';
  });
  const { revision } = engine.save(config);
  const run = engine.start({ ...request, revision });
  await until(run, 'failed');
  assert.equal(run.results.merge.status, 'skipped');
  assert.equal(run.results.handoff.status, 'skipped');
  assert.deepEqual(run.files, []);
});

test('an invalid graph blocks dispatch before any workspace or worker is created', async (t) => {
  const { engine, request } = await fixture(t);
  for (const mutate of [
    (f) => f.edges.push({ from: 'merge', to: 'codePath', when: 'success' }),
    (f) => f.edges.splice(2, 1),
    (f) => f.edges.pop(),
    (f) => (f.edges[0].when = 'no'),
    (f) => (f.edges[2].to = 'codePath'),
  ]) {
    const cfg = forkFactory(engine, mutate);
    const { revision } = engine.save(cfg);
    assert.throws(() => engine.start({ ...request, revision }), /forward|unreachable|no path|condition/);
  }
  assert.equal(engine.history.length, 0);
});

test('queued snapshots bind a pinned source and frozen roles even after a draft change', async (t) => {
  let pin;
  const { engine, request } = await fixture(t, {
    prepareWorkspace: async (dir, source, signal, ref, revision) => {
      pin = { ref, revision };
      return { cwd: join(dir, 'mock'), revision };
    },
  });
  const snapshot = structuredClone({
    factory: engine.config.factories[0],
    agents: engine.config.agents,
    revision: request.revision,
  });
  snapshot.factory.ref = 'release/1';
  const draft = structuredClone(engine.config);
  draft.agents[0].prompt = 'New prompt';
  engine.save(draft);
  const run = engine.start({ ...request, snapshot, queuedId: 'queued-item', sourceRevision: 'checkout-1' });
  await until(run, 'waiting');
  assert.equal(run.queuedId, 'queued-item');
  assert.equal(run.sourceRevision, 'checkout-1');
  assert.deepEqual(pin, { ref: 'release/1', revision: 'checkout-1' });
  assert.doesNotMatch(run.results.planJob.prompt, /New prompt/);
  engine.action(run.id, 'approve', run.gate);
  await until(run, 'completed');
});

test('failed project preflight prevents model calls; setup failures never request a code repair', async (t) => {
  let agents = 0;
  let ready = false;
  const { engine, request } = await fixture(t, {
    preflightWorkspace: async () => ({
      ok: ready,
      errors: ready ? [] : ['Missing interpreter'],
      warnings: ['Needs dependencies'],
    }),
    runCodex: async () => {
      agents++;
      return { text: 'PASS' };
    },
    runCheck: async () => {
      throw Object.assign(new Error('Environment unavailable'), { repairable: false });
    },
  });
  const r = engine.start(request);
  await until(r, 'failed');
  assert.equal(agents, 0);
  assert.match(r.results.brief.error, /Missing interpreter/);
  ready = true;
  const resumed = engine.retry(r.id);
  await until(resumed, 'failed');
  assert.equal(resumed.results.brief.attempt, 2);
  assert.equal(resumed.results.tests.repairable, false);
  assert.equal(resumed.repairs, 0);
  assert.equal(agents, 3);
});

test('explicit repair target replays intervening stages, carries a bounded attempt history, and fails closed', async (t) => {
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      throw new Error('Function contract violated');
    },
  });
  const config = structuredClone(engine.config),
    f = config.factories[0];
  f.maxRepairs = 2;
  const after = structuredClone(f.layers[1]);
  after.id = 'between';
  after.nodes[0].id = 'handover';
  f.layers.splice(3, 0, after);
  f.layers[4].nodes[0].repairTo = 'code';
  const { revision } = engine.save(config);
  const run = engine.start({ ...request, revision });
  await until(run, 'failed');
  assert.equal(run.results.planJob.attempt, 1);
  assert.equal(run.results.code.attempt, 3);
  assert.equal(run.results.handover.attempt, 3);
  assert.equal(run.results.tests.attempt, 3);
  assert.equal(run.feedback.length, 2);
  assert.equal(run.results.tests.previous.previous.status, 'failed');
  assert.match(run.results.code.prompt, /Function contract violated/);
  assert.equal(run.results.handoff, undefined);
});

test('the one-repair default factory challenges green tests running alongside a blocking reviewer', async t => {
  let reviews = 0;
  const { engine, request } = await fixture(t, {
    runCheck: async (_, check) => check === 'tests' ? '6 Node test(s) passed.' : 'OK',
    runCodex: async ({ prompt }) => {
      if (prompt.includes('final standalone line') && !reviews++) return { text: 'Wrong units.\nREVISE' };
      return { text: 'PASS' };
    },
  });
  const run = engine.start(request);
  await until(run, 'waiting');
  assert.equal(run.repairs, 1);
  assert.equal(run.feedback[0].strategy.signal, 'coverage');
  assert.equal(run.feedback[0].strategy.passingTests, 6);
  assert.equal(run.results.planJob.attempt, 1);
  assert.match(run.results.code.prompt, /actual target platform/);
  assert.equal(run.results.tests.attempt, 2);
  assert.equal(reviews, 2);
  engine.action(run.id, 'reject', run.gate);
  await until(run, 'rejected');
});

test('a noisy check cannot crowd out feedback from an independent reviewer in the same layer', async t => {
  let checks = 0, reviews = 0;
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      if (!checks++) throw new Error('Noisy suite: ' + 'x'.repeat(9000) + ' last assertion');
      return 'OK';
    },
    runCodex: async ({ prompt }) => {
      if (prompt.includes('final standalone line') && !reviews++) return { text: 'Missing boundary.\nREVISE' };
      return { text: 'PASS' };
    },
  });
  const run = engine.start(request);
  await until(run, 'waiting');
  assert.equal(run.repairs, 1);
  assert.equal(run.feedback.length, 1);
  assert.ok(run.feedback[0].message.length <= 6000);
  assert.match(run.results.code.prompt, /Noisy suite/);
  assert.match(run.results.code.prompt, /last assertion/);
  assert.match(run.results.code.prompt, /Missing boundary/);
  engine.action(run.id, 'reject', run.gate);
  await until(run, 'rejected');
});

test('two targeted writers receive independent feedback in a single recovery wave', async (t) => {
  let checks = 0,
    reviews = 0;
  const { engine, request } = await fixture(t, {
    runCodex: async ({ prompt }) => {
      if (prompt.includes('final standalone line') && !reviews++) return { text: 'Review detail.\nREVISE' };
      return { text: 'PASS' };
    },
    runCheck: async () => {
      if (!checks++) throw new Error('Patch detail.');
      return 'OK';
    },
  });
  const cfg = structuredClone(engine.config),
    f = cfg.factories[0];
  const extra = structuredClone(f.layers[2]);
  extra.id = 'additional';
  extra.nodes[0].id = 'otherCode';
  f.layers.splice(3, 0, extra);
  f.layers[4].nodes[0].repairTo = 'code';
  f.layers[4].nodes[1].repairTo = 'otherCode';
  const { revision } = engine.save(cfg);
  const r = engine.start({ ...request, revision });
  await until(r, 'waiting');
  assert.equal(r.repairs, 1);
  assert.equal(r.feedback.length, 2);
  assert.match(r.results.code.prompt, /Patch detail/);
  assert.doesNotMatch(r.results.code.prompt, /Review detail/);
  assert.match(r.results.otherCode.prompt, /Review detail/);
  assert.doesNotMatch(r.results.otherCode.prompt, /Patch detail/);
  engine.action(r.id, 'approve', r.gate);
  await until(r, 'completed');
});

test('operator revisions replay verification and cannot be approved by a stale tab', async (t) => {
  const { engine, request } = await fixture(t);
  const r = engine.start(request);
  await until(r, 'waiting');
  assert.equal(r.canRevise, true);
  assert.throws(() => engine.action(r.id, 'revise', r.gate, '   ', 1), /comment/);
  engine.action(r.id, 'revise', r.gate, 'Please include a regression test.', 1);
  await until(r, 'waiting');
  assert.equal(r.canRevise, false);
  assert.equal(r.results.signoff.attempt, 2);
  assert.equal(r.results.signoff.previous.status, 'revised');
  assert.equal(r.results.tests.attempt, 2);
  assert.match(r.results.code.prompt, /regression test/);
  assert.throws(() => engine.action(r.id, 'approve', r.gate, '', 1), /stale/);
  assert.throws(() => engine.action(r.id, 'reject', r.gate), /stale/);
  assert.throws(() => engine.action(r.id, 'revise', r.gate, 'Another revision', 2), /repairs/);
  engine.action(r.id, 'approve', r.gate, 'Verified.', 2);
  await until(r, 'completed');
  assert.deepEqual(
    r.decisions.map((d) => d.action),
    ['revise', 'approve'],
  );
  assert.equal(r.approval.attempt, 2);
  assert.ok(r.decisions.every((d) => d.waitMs >= 0));
  assert.equal(r.results.handoff.patchId, r.approval.patchId);
});

test('rejected and interrupted jobs resume at a reapproval gate on the original workspace', async (t) => {
  let calls = 0;
  const { engine, request, restartCopy } = await fixture(t, {
    runCodex: async () => {
      calls++;
      return { text: 'PASS' };
    },
  });
  const r = engine.start(request);
  await until(r, 'waiting');
  const restarted = await restartCopy();
  engine.action(r.id, 'reject', r.gate, 'Needs operator review.', 1);
  await until(r, 'rejected');
  for (const instance of [engine, restarted]) {
    const draft = structuredClone(instance.config);
    draft.factories[0].name = 'Another iteration';
    instance.save(draft);
    const retry = instance.retry(r.id);
    await until(retry, 'waiting');
    assert.equal(retry.factory.name, 'Feature delivery');
    assert.equal(retry.workspace, r.workspace);
    assert.equal(retry.retryCount, 1);
    assert.equal(retry.results.signoff.attempt, 2);
    assert.equal(calls, 3);
    assert.throws(() => instance.action(r.id, 'approve', retry.gate, '', 1), /stale/);
    instance.action(r.id, 'approve', retry.gate, '', 2);
    await until(retry, 'completed');
    assert.equal(instance.history.length, 1);
    assert.throws(() => instance.retry(r.id), /failed|rejected|interrupted/);
  }
});

test('failure or always routes may run diagnostics but cannot turn a failed check into delivery', async (t) => {
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      throw new Error('Unverified change');
    },
  });
  for (const when of ['failure', 'always']) {
    const cfg = structuredClone(engine.config),
      f = cfg.factories[0];
    f.repair = false;
    const [input, plan, build, verify, , output] = f.layers;
    verify.nodes = [verify.nodes[0]];
    f.layers = [input, build, verify, plan, output];
    f.edges = [
      { from: 'brief', to: 'code', when: 'success' },
      { from: 'code', to: 'tests', when: 'success' },
      { from: 'tests', to: 'planJob', when },
      { from: 'planJob', to: 'handoff', when: 'success' },
    ];
    const { revision } = engine.save(cfg);
    const run = engine.start({ ...request, revision });
    await until(run, 'failed');
    assert.equal(run.results.planJob.status, 'completed');
    assert.match(run.results.planJob.prompt, /Unverified change/);
    assert.match(run.results.handoff.error, /Delivery blocked/);
    assert.deepEqual(
      run.files.map((f) => f.name),
      ['diagnostic.patch'],
    );
    assert.throws(() => engine.artifact(run.id, 'report'));
    if (when === 'failure')
      engine.save({ ...cfg, revision, factories: [structuredClone(defaultConfig().factories[0])] });
  }
});

test('mandatory approval checks the actual path after a writer, not only a gate in the graph', async (t) => {
  const { engine, request } = await fixture(t);
  const config = structuredClone(engine.config),
    f = config.factories[0];
  f.requireApproval = true;
  const gate = f.layers.splice(-2, 1)[0];
  f.layers.splice(2, 0, gate);
  const { revision } = engine.save(config);
  const run = engine.start({ ...request, revision });
  await until(run, 'waiting');
  engine.action(run.id, 'approve', run.gate);
  await until(run, 'failed');
  assert.match(run.results.handoff.error, /Approval is required/);
  assert.throws(() => engine.artifact(run.id, 'report'));
});

test('agent command limit validates optional integer range', async (t) => {
  const { engine } = await fixture(t);
  for (const maxCommands of [-1, 201, 1.5, '1', null, true, 0, 1, 200]) {
    const cfg = structuredClone(engine.config);
    cfg.agents[0].maxCommands = maxCommands;
    if ([0, 1, 200].includes(maxCommands)) engine.save(cfg);
    else assert.throws(() => engine.save(cfg), /maxCommands/);
  }
});

test('partial usage blocks budgeted progression, handoff and retry; command evidence survives', async (t) => {
  let calls = 0;
  const { engine, request } = await fixture(t, {
    runCodex: async (job) => {
      calls++;
      assert.equal(job.maxCommands, 3);
      assert.match(job.prompt, /command limit: 3/);
      job.onCommand(1);
      return { text: 'PASS', usage: { input_tokens: 0, output_tokens: '5', private: 'Secret' } };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  for (const agent of cfg.agents) agent.maxCommands = 3;
  const { revision } = engine.save(cfg);
  const run = engine.start({ ...request, revision });
  await until(run, 'failed');
  const result = run.results.planJob;
  assert.equal(result.commandsUsed, 1);
  assert.equal(result.maxCommands, 3);
  assert.deepEqual(result.usage, { input_tokens: 0, output_tokens: null, cached_input_tokens: null });
  assert.match(result.error, /budget/);
  assert.equal(run.tokensUsed, null);
  assert.throws(() => engine.artifact(run.id, 'report'));
  await until(engine.retry(run.id), 'failed');
  assert.equal(calls, 1);
});

test('budgeted retry checks persisted previous attempts even without a usagePartial flag', async (t) => {
  let calls = 0;
  const { engine, request, reopen } = await fixture(t, {
    runCodex: async () => {
      calls++;
      throw new Error('Worker failed');
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const { revision } = engine.save(cfg);
  const run = engine.start({ ...request, revision });
  await until(run, 'failed');
  const saved = engine.get(run.id);
  delete saved.usagePartial;
  saved.tokensUsed = 0;
  const checkpoint = join(engine.root, 'runs', run.id, 'run.json');
  await writeFile(checkpoint, JSON.stringify(saved));
  const restored = reopen().get(run.id);
  assert.equal(restored.tokensUsed, null);
  assert.equal(restored.usagePartial, true);
  const previous = saved.results.planJob;
  saved.results.planJob = { ...previous, previous, attempt: 2, usage: { input_tokens: 0, output_tokens: 0 } };
  await writeFile(checkpoint, JSON.stringify(saved));
  const restarted = reopen();
  assert.equal(restarted.get(run.id).tokensUsed, 0);
  const retry = restarted.retry(run.id);
  await until(retry, 'failed');
  assert.equal(retry.usagePartial, true);
  assert.match(retry.events.at(-1).message, /Incomplete token usage/);
  assert.equal(calls, 1);
});

test('failed workers retain reported tokens and command count without counting cache twice', async (t) => {
  const { engine, request } = await fixture(t, {
    runCodex: async ({ onCommand }) => {
      onCommand(2);
      throw Object.assign(new Error('Command limit'), {
        usage: { input_tokens: 8, cached_input_tokens: 6, output_tokens: 0 },
      });
    },
  });
  const run = engine.start(request);
  await until(run, 'failed');
  assert.equal(run.tokensUsed, 8);
  assert.equal(run.results.planJob.commandsUsed, 2);
  assert.equal(run.results.planJob.usage.output_tokens, 0);
});

test('token cap counts reported input and output once, including repair and retry attempts', async (t) => {
  let calls = 0;
  const { engine, request } = await fixture(t, {
    runCodex: async () => {
      calls++;
      return { text: 'PASS', usage: { input_tokens: 7, cached_input_tokens: 5, output_tokens: 3 } };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const { revision } = engine.save(cfg);
  const run = engine.start({ ...request, revision });
  await until(run, 'failed');
  assert.equal(calls, 1);
  assert.equal(run.tokensUsed, 10);
  assert.match(run.results.code.error, /Token budget/);
  const verifyAccounting = (record) => {
    const summary = summarizeRun(record);
    assert.equal(summary.nodes.find((node) => node.id === 'code').attempts[0].status, 'failed');
    const data = analyzeRuns([summary]);
    assert.equal(data.tokens, 10);
    assert.equal(data.cached, 5);
    assert.equal(data.incomplete, 0);
    assert.equal(data.cachePartial, false);
    assert.deepEqual(data.agentUsage.map((row) => row.nodeId), ['planJob']);
  };
  assert.equal(run.results.code.budgetRejected, true);
  verifyAccounting(run);
  const legacy = structuredClone(run);
  delete legacy.results.code.budgetRejected;
  verifyAccounting(legacy);
  const retry = engine.retry(run.id);
  await until(retry, 'failed');
  assert.equal(calls, 1);
  assert.equal(retry.tokensUsed, 10);
  assert.equal(retry.results.code.attempt, 2);
  verifyAccounting(retry);
});

const tokens = (input, output = 0) => ({ input_tokens: input, output_tokens: output, cached_input_tokens: input });

test('a measured writer stop is recoverable on disk before diagnostic logging and after restart', async (t) => {
  let calls = 0;
  const { engine, request, restartCopy, reopen } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      if (++calls === 2) onUsage(tokens(9));
      return { text: 'PASS', usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  const job = engine.active;
  const diagnostic = job.diagnostic.bind(job);
  let restarted, logged;
  job.diagnostic = async () => {
    restarted = await restartCopy();
    await diagnostic();
    logged = reopen().get(run.id);
  };
  await job.done;
  const saved = restarted.get(run.id);
  for (const snapshot of [saved, logged]) {
    assert.equal(snapshot.status, 'failed');
    assert.ok(snapshot.finished);
    assert.equal(snapshot.budgetStop, true);
    assert.ok(snapshot.checkpoint);
    assert.equal(snapshot.checkpoint, run.checkpoint);
    assert.equal(snapshot.tokensUsed, 10);
  }
  assert.equal(logged.files[0].diagnostic, true);
  assert.throws(() => restarted.retry(run.id), /increase/);
  const change = { tokenBudget: 30, reason: 'Finish writer after restart' };
  const resumed = restarted.retry(run.id, change);
  await until(resumed, 'waiting');
  assert.equal(resumed.results.code.attempt, 2);
  restarted.action(run.id, 'approve', resumed.gate, '', 1);
  await until(resumed, 'completed');

  // Reproduce the older on-disk state immediately after diagnostic logging.
  logged.status = 'running';
  delete logged.finished;
  await writeFile(join(engine.root, 'runs', run.id, 'run.json'), JSON.stringify(logged));
  const legacy = reopen();
  assert.equal(legacy.get(run.id).status, 'interrupted');
  assert.throws(() => legacy.retry(run.id), /increase/);
  const recovered = legacy.retry(run.id, change);
  await until(recovered, 'waiting');
  assert.equal(recovered.budgetChanges[0].patchId, logged.checkpoint);
  legacy.action(run.id, 'approve', recovered.gate, '', 1);
  await until(recovered, 'completed');
});

test('restart during budget checkpoint verification preserves the failed run for explicit recovery', async (t) => {
  let calls = 0;
  const { engine, request, restartCopy } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      if (++calls === 2) onUsage(tokens(9));
      return { text: 'PASS', usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  const change = { tokenBudget: 30, reason: 'Finish interrupted writer' };
  let finishVerification;
  engine.services.createPatch = () => new Promise((resolve) => { finishVerification = resolve; });
  engine.retry(run.id, change);
  const verifying = engine.active.done;
  let restarted;
  try {
    assert.equal(typeof finishVerification, 'function');
    engine.action(run.id, 'pause');
    restarted = await restartCopy();
  } finally {
    finishVerification?.('different patch');
    await verifying;
  }

  const saved = restarted.get(run.id);
  assert.equal(saved.status, 'failed');
  assert.equal(saved.budgetStop, true);
  assert.equal(saved.checkpoint, run.checkpoint);
  assert.equal(saved.budgetLimit, 10);
  assert.equal(saved.budgetChanges?.length ?? 0, 0);
  assert.equal(calls, 2);
  assert.throws(() => restarted.retry(run.id), /increase/);
  const resumed = restarted.retry(run.id, change);
  await until(resumed, 'waiting');
  assert.equal(resumed.results.code.attempt, 2);
  assert.equal(resumed.budgetChanges.length, 1);
  restarted.action(run.id, 'approve', resumed.gate, '', 1);
  await until(resumed, 'completed');
});

test('retry requests bind an increase to the measured stop seen when opening the dialog', async (t) => {
  let calls = 0, patch = '';
  const { engine, request } = await fixture(t, {
    createPatch: async () => patch,
    runCodex: async ({ onUsage }) => {
      if (++calls === 2 || calls === 3) {
        patch = 'writer edit ' + calls;
        onUsage(tokens(calls === 2 ? 9 : 10));
      }
      return { text: 'PASS', usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  const observe = ({ checkpoint, budgetLimit, tokensUsed }) => ({ checkpoint, budgetLimit, tokensUsed });
  const change = { id: run.id, tokenBudget: 40, reason: 'Finish writer' };
  assert.throws(() => engine.retryRequest(change), /missing budget stop/);
  const pending = { ...change, observedStop: observe(run) };
  const second = engine.retryRequest({ ...pending, tokenBudget: 20 });
  await until(second, 'failed');
  assert.equal(second.tokensUsed, 20);
  assert.notEqual(second.checkpoint, pending.observedStop.checkpoint);
  assert.throws(() => engine.retryRequest(pending), /Stale/);
  const current = observe(second);
  for (const key of Object.keys(current)) {
    const observedStop = { ...current, [key]: pending.observedStop[key] };
    assert.throws(() => engine.retryRequest({ ...change, observedStop }), /Stale/);
  }
  assert.equal(calls, 3);
  assert.equal(engine.artifact(run.id, 'patch').data, patch);
  const resumed = engine.retryRequest({ ...change, observedStop: current });
  await until(resumed, 'waiting');
  assert.deepEqual(resumed.budgetChanges.map(({ to }) => to), [20, 40]);
  engine.action(run.id, 'approve', resumed.gate, '', 1);
  await until(resumed, 'completed');
});

test('live cumulative stop preserves edits, verifies the checkpoint and audits only a valid increase', async (t) => {
  let patch = '', calls = 0, checks = 0, workspace;
  const { engine, request, reopen } = await fixture(t, {
    createPatch: async () => patch,
    runCheck: async () => { checks++; return 'OK'; },
    runCodex: async ({ onUsage, cwd }) => {
      calls++;
      onUsage(tokens(1));
      if (calls === 2) {
        workspace = cwd;
        patch = 'unfinished writer edit';
        onUsage(tokens(3, 1));
        assert.equal(reopen().get(run.id).tokensUsed, 6);
        onUsage(tokens(6, 2));
        assert.fail('must interrupt synchronously');
      }
      if (calls === 3) {
        assert.equal(cwd, workspace);
        assert.equal(patch, 'unfinished writer edit');
        patch += ' completed';
      }
      onUsage(tokens(1, 1));
      return { text: 'PASS', usage: tokens(1, 1) };
    },
  });
  const cfg = structuredClone(engine.config);
  Object.assign(cfg.factories[0], { tokenBudget: 12, reviewReserve: 2 });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  assert.equal(run.tokensUsed, 10);
  assert.equal(run.tokensRemaining, 2);
  assert.match(run.results.code.error, /review/);
  assert.equal(calls, 2);
  assert.throws(() => engine.retry(run.id), /increase/);
  for (const tokenBudget of [12, 13.5, 100000001])
    assert.throws(() => engine.retry(run.id, { tokenBudget, reason: 'finish' }), /budget/);
  assert.throws(() => engine.retry(run.id, { tokenBudget: 30, reason: ' ' }), /reason/);
  const change = { tokenBudget: 30, reason: 'finish verification' };
  const diagnostic = engine.artifact(run.id, 'patch');
  assert.deepEqual(diagnostic, { name: 'diagnostic.patch', data: 'unfinished writer edit' });
  patch = 'tampered';
  const stale = engine.retry(run.id, change);
  await until(stale, 'failed');
  assert.match(stale.events.at(-1).message, /checkpoint/);
  assert.equal(stale.budgetLimit, 12);
  assert.equal(stale.budgetChanges?.length ?? 0, 0);
  assert.deepEqual(reopen().artifact(run.id, 'patch'), diagnostic);
  assert.equal(calls, 2);
  patch = 'unfinished writer edit';
  const resumed = engine.retry(run.id, change);
  await until(resumed, 'waiting');
  assert.ok(checks);
  assert.equal(calls, 4);
  assert.equal(resumed.results.code.attempt, 2);
  assert.equal(resumed.approval, undefined);
  engine.action(run.id, 'approve', resumed.gate, '', 1);
  await until(resumed, 'completed');
  const saved = reopen().get(run.id);
  assert.equal(saved.tokensUsed, 14);
  assert.equal(saved.tokensRemaining, 16);
  assert.equal(saved.factory.tokenBudget, 12);
  assert.equal(saved.budgetLimit, 30);
  assert.ok(Date.parse(saved.budgetChanges[0].at));
  assert.deepEqual(saved.budgetChanges, [{
    from: 12, to: 30, at: saved.budgetChanges[0].at, spent: 10, reason: change.reason, patchId: run.checkpoint,
  }]);
});

test('restart cannot reuse a stale checkpoint during or after failed parallel stop capture', async (t) => {
  let calls = 0, captures = 0, pending, capturing;
  const { engine, request, restartCopy, reopen } = await fixture(t, {
    managedWorkspace: true,
    createPatch: async () => {
      if (++captures === 1) return 'prior workspace';
      capturing = await restartCopy('capturing');
      throw new Error('capture failed');
    },
    runCodex: async ({ onUsage }) => {
      if (++calls === 1) {
        await delay(0); // Let the sibling finish before copying the pending snapshot.
        try {
          onUsage(tokens(4));
        } catch (error) {
          pending = await restartCopy();
          throw Object.assign(error, { usage: tokens(4) });
        }
      }
      return { text: 'PASS', usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  const f = cfg.factories[0];
  Object.assign(f, { tokenBudget: 10, reviewReserve: 2 });
  const plans = f.layers[1].nodes;
  plans.push({ ...plans[0], id: 'otherPlan', name: 'Other plan' });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await engine.active.done;
  assert.equal(calls, 2);
  assert.equal(captures, 2);
  assert.equal(pending.get(run.id).results.planJob.meterPending, true);
  assert.equal(pending.get(run.id).usagePartial, true);
  assert.equal(capturing.get(run.id).tokensUsed, 5);
  assert.equal(capturing.get(run.id).results.planJob.status, 'failed');
  for (const [restored, status] of [[pending, 'interrupted'], [capturing, 'interrupted'], [reopen(), 'failed']]) {
    const saved = restored.get(run.id);
    assert.equal(saved.status, status);
    assert.equal(saved.budgetStop, true);
    assert.equal(saved.checkpoint, undefined);
    assert.throws(() => restored.retry(run.id), /increase|Incomplete token usage/);
    assert.throws(() => restored.retry(run.id, { tokenBudget: 20, reason: 'more' }), /checkpoint/);
  }
});

test('a measured reviewer stop cannot checkpoint edits made after verification', async (t) => {
  let patch = '', checked;
  const { engine, request, reopen } = await fixture(t, {
    managedWorkspace: true,
    createPatch: async () => patch,
    runCheck: async () => { checked = patch; return 'OK'; },
    runCodex: async ({ access, prompt, onUsage }) => {
      if (access === 'workspace-write') patch = 'writer edit';
      if (prompt.includes('final standalone line')) {
        patch = 'unverified change';
        onUsage(tokens(8));
      }
      return { text: 'PASS', usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 10;
  const { layers } = cfg.factories[0];
  layers.splice(4, 0, { id: 'reviewLayer', name: 'Review', nodes: layers[3].nodes.splice(1) });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await engine.active.done;
  assert.equal(checked, 'writer edit');
  assert.equal(run.results.review.budgetStop, true);
  assert.ok(run.events.some(({ message }) => /Workspace changed/.test(message)));
  for (const instance of [engine, reopen()]) {
    assert.equal(instance.get(run.id).checkpoint, undefined);
    assert.throws(() => instance.retry(run.id), /increase/);
    assert.throws(() => instance.retry(run.id, { tokenBudget: 20, reason: 'continue' }), /checkpoint/);
  }
});

test('parallel workers split the available pool and reconcile late error usage once', async (t) => {
  let calls = 0;
  const { engine, request } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      calls++;
      onUsage(tokens(3));
      await delay(1);
      try {
        onUsage(tokens(4));
      } catch (error) {
        throw Object.assign(error, { usage: tokens(6) });
      }
      return { text: 'PASS', usage: tokens(4) };
    },
  });
  const cfg = structuredClone(engine.config);
  const f = cfg.factories[0];
  f.tokenBudget = 10;
  f.reviewReserve = 2;
  const plans = f.layers[1].nodes;
  plans.push({ ...plans[0], id: 'otherPlan', name: 'Other plan' });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  assert.equal(calls, 2);
  assert.equal(run.tokensUsed, 12);
  assert.equal(run.tokensOvershoot, 2);
  assert.equal(run.results.code, undefined);
  assert.throws(() => engine.retry(run.id, { tokenBudget: 14, reason: 'more' }), /budget/);
});

test('a repair writer cannot spend the next independent review reserve', async (t) => {
  let calls = 0;
  let resumedPrompt;
  const { engine, request } = await fixture(t, {
    runCodex: async ({ onUsage, prompt }) => {
      calls++;
      if (calls === 4) resumedPrompt = prompt;
      const usage = tokens(calls === 3 ? 6 : 1);
      onUsage(usage);
      return { text: calls === 3 ? 'Fix the empty case.\nREVISE' : 'PASS', usage };
    },
  });
  const cfg = structuredClone(engine.config);
  Object.assign(cfg.factories[0], { tokenBudget: 10, reviewReserve: 2 });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  assert.equal(calls, 3);
  assert.equal(run.repairs, 1);
  assert.equal(run.results.code.budgetRejected, true);
  assert.equal(engine.get(run.id).tokensUsed, 8);
  const resumed = engine.retry(run.id, { tokenBudget: 20, reason: 'Allow repair' });
  await until(resumed, 'waiting');
  assert.match(resumedPrompt, /Verification feedback:\n[^\n]*Fix the empty case/);
  engine.action(run.id, 'reject', resumed.gate);
  await until(resumed, 'rejected');
});

test('interrupted repair retains check and review instructions before re-verification', async (t) => {
  const writers = [], events = [];
  let reviews = 0;
  const { engine, request } = await fixture(t, {
    runCheck: async (_, name) => {
      if (name === 'changes') {
        events.push('check');
        if (!reviews) throw new Error('Malformed patch');
      }
      return 'OK';
    },
    runCodex: async ({ access, prompt, onUsage }) => {
      let text = 'PASS';
      if (access === 'workspace-write') {
        writers.push(prompt);
        events.push('writer');
        if (writers.length === 2) onUsage(tokens(5));
      } else if (writers.length) {
        events.push('review');
        if (++reviews === 1) text = 'Missing boundary coverage.\nREVISE';
      }
      onUsage(tokens(1));
      return { text, usage: tokens(1) };
    },
  });
  const cfg = structuredClone(engine.config);
  Object.assign(cfg.factories[0], { tokenBudget: 10, reviewReserve: 2 });
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  assert.equal(writers.length, 2);
  const instructions = run.results.code.feedback.message;
  assert.match(instructions, /Malformed patch/);
  assert.match(instructions, /Missing boundary coverage/);
  events.length = 0;
  const resumed = engine.retry(run.id, { tokenBudget: 20, reason: 'Finish repair' });
  await until(resumed, 'waiting');
  assert.ok(writers[2].includes('Verification feedback:\n' + instructions));
  assert.deepEqual(events, ['writer', 'check', 'review']);
  assert.equal(resumed.repairs, 1);
  engine.action(run.id, 'reject', resumed.gate);
  await until(resumed, 'rejected');
});

test('reserve denial and incomplete final telemetry cannot start a writer', async (t) => {
  let complete = true;
  const { engine, request } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      if (complete) return { text: 'PASS', usage: tokens(8) };
      onUsage(tokens(3));
      return { text: 'PASS' };
    },
  });
  const cfg = structuredClone(engine.config);
  const f = cfg.factories[0];
  f.tokenBudget = 10;
  for (const reviewReserve of [-1, 1.5, 10]) {
    f.reviewReserve = reviewReserve;
    assert.throws(() => engine.save(cfg), /reserve/);
  }
  f.reviewReserve = 2;
  request.revision = engine.save(cfg).revision;
  const denied = engine.start(request);
  await until(denied, 'failed');
  assert.equal(denied.results.code.budgetRejected, true);
  assert.match(denied.results.code.error, /review/);
  complete = false;
  const missing = engine.start(request);
  await until(missing, 'failed');
  assert.equal(missing.usagePartial, true);
  assert.equal(missing.tokensUsed, 3);
  assert.equal(missing.results.code, undefined);
  assert.throws(() => engine.retry(missing.id, { tokenBudget: 20, reason: 'more' }), /measured/);
});

test('a budget interrupt without turn completion retains late usage but cannot resume after restart', async (t) => {
  const { engine, request, reopen } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      try {
        onUsage(tokens(3, 2));
      } catch (error) {
        throw Object.assign(error, { usage: tokens(3, 4), usagePartial: true });
      }
      assert.fail('expected a live budget interrupt');
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 5;
  const run = engine.start({ ...request, revision: engine.save(cfg).revision });
  await until(run, 'failed');
  for (const instance of [engine, reopen()]) {
    const saved = instance.get(run.id);
    assert.equal(saved.budgetStop, true);
    assert.equal(saved.tokensUsed, 7);
    assert.equal(saved.results.planJob.usagePartial, true);
    assert.equal(saved.usagePartial, true);
    assert.equal(saved.checkpoint, undefined);
    assert.throws(() => instance.retry(run.id), /increase/);
    assert.throws(() => instance.retry(run.id, { tokenBudget: 20, reason: 'finish' }), /measured/);
  }
});

test('a lost or regressive final report retains lower bounds and stays incomplete after retry and restart', async (t) => {
  let calls = 0;
  const { engine, request, reopen } = await fixture(t, {
    runCodex: async ({ onUsage }) => {
      calls++;
      onUsage(tokens(3, 2));
      return { text: 'PASS', usage: calls === 1 ? undefined : tokens(4, 1) };
    },
  });
  const cfg = structuredClone(engine.config);
  cfg.factories[0].tokenBudget = 50;
  request.revision = engine.save(cfg).revision;
  for (const expectedCalls of [1, 2]) {
    const failed = engine.start(request);
    await until(failed, 'failed');
    const saved = engine.get(failed.id);
    assert.equal(saved.results.planJob.usagePartial, true);
    // Rebuild from retained attempts even if the outer flag is missing.
    delete saved.usagePartial;
    await writeFile(join(engine.root, 'runs', failed.id, 'run.json'), JSON.stringify(saved));
    const restarted = reopen();
    const resumed = restarted.retry(failed.id);
    await until(resumed, 'failed');
    assert.equal(calls, expectedCalls);
    assert.equal(resumed.usagePartial, true);
    const summary = summarizeRun(restarted.get(failed.id));
    assert.equal(summary.tokens, 5);
    assert.equal(summary.cached, 3);
    assert.equal(summary.partial, true);
    assert.equal(summary.cachePartial, true);
    const [row] = analyzeRuns([summary]).agentUsage;
    assert.equal(row.tokens, 5);
    assert.equal(row.partial, true);
    assert.equal(row.usagePartial, true);
  }
});

test('a pending pause takes effect before starting a repair writer', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let writes = 0;
  const { engine, request } = await fixture(t, {
    runCodex: async ({ access }) => {
      if (access === 'workspace-write') writes++;
      return { text: 'PASS' };
    },
    runCheck: async () => {
      started.resolve();
      await release.promise;
      throw new Error('Broken behavior');
    },
  });
  const run = engine.start(request);
  await started.promise;
  engine.action(run.id, 'pause');
  release.resolve();
  await until(run, 'paused');
  assert.equal(writes, 1);
  engine.action(run.id, 'stop');
  await until(run, 'stopped');
  assert.equal(writes, 1);
});

test('preview traverses the real gate without touching any external service or artifact', async (t) => {
  const calls = [];
  const unexpected = async () => {
    calls.push('unexpected');
    throw new Error('Preview used service');
  };
  const { engine, request, reopen } = await fixture(t, {
    prepareWorkspace: unexpected,
    createPatch: unexpected,
    runCodex: unexpected,
    runCheck: unexpected,
  });
  const run = engine.start({ ...request, mode: 'preview' });
  await until(run, 'waiting');
  assert.equal(run.gate, 'signoff');
  assert.equal(run.results.handoff, undefined);
  engine.action(run.id, 'approve', run.gate);
  await until(run, 'completed');
  const reloaded = reopen().get(run.id);
  assert.equal(reloaded.mode, 'preview');
  assert.equal(reloaded.results.handoff.status, 'completed');
  assert.deepEqual(reloaded.files, []);
  assert.deepEqual(calls, []);
});

test('parallel verification waits for both branches; a frozen snapshot records accepted evidence', async (t) => {
  const checking = Promise.withResolvers();
  const reviewed = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const { engine, request, reopen } = await fixture(t, {
    runCheck: async (_, name) => {
      checking.resolve();
      await release.promise;
      return name + ' passed';
    },
    runCodex: async (job) => {
      calls.push(job);
      if (calls.length === 1) return { text: 'Plan: cover boundary cases.' };
      if (calls.length === 2) return { text: 'Added boundary tests.' };
      reviewed.resolve();
      return { text: 'Reviewed implementation.\nPASS', usage: { output_tokens: 17 } };
    },
  });
  const run = engine.start(request);
  try {
    await Promise.all([checking.promise, reviewed.promise]);
    assert.equal(run.results.tests.status, 'running');
    assert.equal(run.results.signoff, undefined);
    assert.deepEqual(
      calls.map((job) => job.access),
      ['read-only', 'workspace-write', 'read-only'],
    );
    assert.match(calls[1].prompt, /Plan: cover boundary/);
    assert.match(calls[2].prompt, /Added boundary tests/);
    assert.match(calls[2].prompt, /Fixture acceptance/);
  } finally {
    release.resolve();
  }
  await until(run, 'waiting');
  assert.equal(engine.artifact(run.id, 'patch').data, 'example patch');
  assert.throws(() => engine.artifact(run.id, 'report'));
  engine.action(run.id, 'approve', run.gate);
  await until(run, 'completed');
  const config = structuredClone(engine.config);
  config.factories[0].name = 'Changed after approval';
  engine.save(config);
  const after = reopen();
  const report = JSON.parse(after.artifact(run.id, 'report').data);
  assert.equal(after.get(run.id).factory.name, 'Feature delivery');
  assert.equal(report.runId, run.id);
  assert.equal(report.sourceRevision, 'fixture-sha');
  assert.equal(report.steps.find((step) => step.node === 'Code review').usage.output_tokens, 17);
  assert.equal(report.steps.at(-1).status, 'completed');
  assert.match(report.steps.at(-1).text, /Approved/);
  assert.equal(after.history[0].status, 'completed');
});

test('custom verification propagates the declared arguments and fails closed on a bad command', async (t) => {
  const commands = [];
  const { engine, request } = await fixture(t, {
    runProjectCommand: async (cwd, argv, signal) => {
      commands.push({ cwd, argv, signal });
      throw new Error('Test fixture rejected this patch.');
    },
  });
  const config = structuredClone(engine.config);
  const factory = config.factories[0];
  factory.repair = false;
  const check = factory.layers[3].nodes[0];
  check.checks = ['command'];
  check.argv = ['unsupported'];
  assert.throws(() => engine.save(config), /supported project command/);
  check.argv = ['python', '-m', 'unittest', 'test folder'];
  const saved = engine.save(config);
  const run = engine.start({ ...request, revision: saved.revision });
  await until(run, 'failed');
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].argv, check.argv);
  assert.equal(commands[0].cwd, run.workspace);
  assert.equal(commands[0].signal.aborted, false);
  assert.match(run.results.tests.error, /Test fixture rejected/);
  assert.equal(run.results.signoff, undefined);
});

test('a failed run exposes only an unapproved diagnostic patch and retry discards it before rechecking', async (t) => {
  let ready = false;
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      if (!ready) throw Object.assign(new Error('Missing tool.'), { repairable: false });
      return 'OK';
    },
  });
  const failed = engine.start(request);
  await until(failed, 'failed');
  const dir = join(engine.root, 'runs', failed.id);
  assert.equal(existsSync(join(dir, 'patch.txt')), false);
  assert.equal(existsSync(join(dir, 'diagnostic.patch')), true);
  assert.equal(failed.files[0].diagnostic, true);
  assert.equal(engine.artifact(failed.id, 'patch').name, 'diagnostic.patch');
  assert.throws(() => engine.artifact(failed.id, 'report'));
  ready = true;
  const resumed = engine.retry(failed.id);
  assert.equal(existsSync(join(dir, 'diagnostic.patch')), false);
  assert.throws(() => engine.artifact(failed.id, 'patch'));
  await until(resumed, 'waiting');
  assert.equal(engine.artifact(resumed.id, 'patch').name, 'feature.patch');
  engine.action(resumed.id, 'approve', resumed.gate);
  await until(resumed, 'completed');
  assert.equal(
    resumed.files.some((f) => f.diagnostic),
    false,
  );
  assert.equal(resumed.files.length, 2);
});

test('an unavailable diagnostic diff never masks the original check failure', async (t) => {
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      throw Object.assign(new Error('Original failure'), { repairable: false });
    },
    createPatch: async () => {
      throw new Error('Unexpected link or special file');
    },
  });
  const failed = engine.start(request);
  await until(failed, 'failed');
  assert.match(failed.events.at(-1).message, /Original failure/);
  assert.equal(failed.files.length, 0);
});

test('changing the patch during human review cannot silently ship a different version', async (t) => {
  let patch = 'first version';
  const { engine, request } = await fixture(t, { createPatch: async () => patch });
  const run = engine.start(request);
  await until(run, 'waiting');
  assert.equal(engine.artifact(run.id, 'patch').data, patch);
  patch = 'different unapproved version';
  engine.action(run.id, 'approve', run.gate);
  await engine.active.done;
  assert.equal(run.status, 'failed');
  assert.equal(engine.artifact(run.id, 'patch').data, 'first version');
  assert.throws(() => engine.artifact(run.id, 'report'));
});

test('repair includes check and review feedback, re-verifies, then respects rejection', async (t) => {
  let attempts = 0,
    reviews = 0,
    verified = 0;
  const writers = [];
  const { engine, request } = await fixture(t, {
    runCodex: async (job) => {
      if (job.access === 'workspace-write') {
        attempts++;
        writers.push(job.prompt);
      } else if (attempts && ++reviews === 1) {
        return { text: 'Missing boundary coverage.\nREVISE' };
      }
      return { text: 'PASS' };
    },
    runCheck: async (_, name) => {
      if (name === 'changes' && ++verified === 1) throw new Error('Malformed patch');
      return 'OK';
    },
  });
  const run = engine.start(request);
  await until(run, 'waiting');
  assert.equal(attempts, 2);
  assert.equal(reviews, 2);
  assert.equal(verified, 2);
  assert.match(writers[1], /Malformed patch/);
  assert.match(writers[1], /Missing boundary coverage/);
  assert.equal(run.results.tests.previous.status, 'failed');
  assert.equal(run.results.review.previous.status, 'failed');
  engine.action(run.id, 'reject', run.gate);
  await until(run, 'rejected');
  assert.throws(() => engine.action(run.id, 'approve'));
  assert.equal(run.results.handoff, undefined);
  assert.throws(() => engine.artifact(run.id, 'report'));
});

async function exhaustedReview(t, configure = () => {}, details = '') {
  const writers = [];
  let reviews = 0;
  const { engine, request } = await fixture(t, {
    managedWorkspace: true,
    prepareWorkspace: async (dir) => {
      const cwd = join(dir, 'workspace');
      await mkdir(cwd);
      await writeFile(join(dir, 'baseline'), 'test');
      return { cwd, revision: 'frozen' };
    },
    createPatch: async () => 'patch ' + writers.length,
    runUtility: async () => ({ branch: writers.length > 3 ? 'yes' : 'no', text: 'classified' }),
    runCodex: async ({ access, prompt }) => {
      if (access === 'workspace-write') writers.push(prompt);
      const text = prompt.includes('final standalone line') && writers.length <= 3
        ? 'Finding ' + ++reviews + ': missing coverage.' + details + '\nREVISE' : 'PASS';
      return { text, usage: tokens(1) };
    },
  });
  const factory = { ...routedTemplate(), tokenBudget: 100, reviewReserve: 5 };
  configure(factory);
  const run = engine.start({ ...request, snapshot: { factory, agents: engine.config.agents, revision: request.revision } });
  await until(run, 'failed');
  const action = {
    reviewId: 'review', attempt: run.results.review.attempt, patchId: run.checkpoint, reason: 'Cover the reported case.',
  };
  return { engine, run, writers, action };
}

test('explicit developer return replays the latest independent findings, routes, verifies and waits for fresh approval', async (t) => {
  const { engine, run, writers, action } = await exhaustedReview(t);
  assert.equal(run.repairs, 2);
  assert.equal(run.feedback.at(-1).strategy.kind, 'replan');
  assert.equal(run.results.planJob.attempt, 2);
  assert.equal(run.recoveryStop.round, 2);
  assert.equal(developerReturn(run).writer.id, 'code');
  const ordinary = engine.retry(run.id);
  await until(ordinary, 'failed');
  assert.equal(writers.length, 3, 'ordinary resume never authorizes extra editing');
  assert.throws(() => engine.retry(run.id, { returnToDeveloper: action }), /Stale/);
  action.attempt = ordinary.results.review.attempt;
  const resumed = engine.retry(run.id, { returnToDeveloper: action });
  await until(resumed, 'waiting');
  assert.equal(writers.length, 4);
  assert.match(writers.at(-1), /Finding 4: missing coverage\.\nREVISE/);
  assert.equal(resumed.repairs, 2);
  assert.equal(resumed.retryCount, 2);
  assert.equal(resumed.tokensUsed, 11, 'includes the extra read-only replan');
  assert.equal(resumed.budgetLimit, 100);
  assert.equal(resumed.results.planJob.attempt, 2, 'manual return must not replan again');
  assert.equal(resumed.recoveryStop, undefined);
  assert.equal(resumed.results.classify.attempt, 4);
  assert.equal(resumed.results.tests.status, 'skipped');
  assert.equal(resumed.results.docsPatch.status, 'completed');
  assert.equal(resumed.results.review.attempt, 5);
  assert.equal(resumed.results.review.status, 'completed');
  assert.equal(resumed.canRevise, false);
  assert.equal(resumed.results.handoff, undefined);
  engine.action(run.id, 'approve', resumed.gate, '', 1);
  await until(resumed, 'completed');
  const report = JSON.parse(engine.artifact(run.id, 'report').data);
  assert.deepEqual(report.retries.at(-1).returnToDeveloper, { ...action, writerId: 'code', step: 2 });
  assert.deepEqual(report.recovery.map(f => f.strategy.kind), ['targeted', 'replan']);
  assert.notEqual(report.patchId, action.patchId);
});

test('a metered planning interruption survives restart without losing the pending writer or buying another repair', async t => {
  let plans = 0, writes = 0, reviews = 0;
  const { engine, request, reopen } = await fixture(t, {
    managedWorkspace: true,
    prepareWorkspace: async dir => {
      const cwd = join(dir, 'workspace');
      await mkdir(cwd);
      await writeFile(join(dir, 'baseline'), 'test');
      return { cwd, revision: 'frozen' };
    },
    createPatch: async () => 'patch ' + writes,
    runUtility: async () => ({ branch: 'no', text: 'classified' }),
    runCodex: async ({ access, prompt, onUsage }) => {
      if (access === 'workspace-write') {
        if (++writes === 3) {
          assert.match(prompt, /finding_1/);
          assert.match(prompt, /finding_2/);
          assert.match(prompt, /revised_plan/);
        }
        return { text: 'done', usage: tokens(1) };
      }
      if (prompt.includes('final standalone line'))
        return { text: ++reviews < 3 ? 'finding_' + reviews + '\nREVISE' : 'PASS', usage: tokens(1) };
      if (++plans === 2) onUsage(tokens(10));
      return { text: plans === 1 ? 'first_plan' : 'revised_plan', usage: tokens(1) };
    },
  });
  const factory = { ...routedTemplate(), tokenBudget: 20, reviewReserve: 5 };
  const run = engine.start({ ...request, snapshot: { factory, agents: engine.config.agents, revision: request.revision } });
  await until(run, 'failed');
  assert.equal(run.budgetStop, true);
  assert.equal(run.repairs, 2);
  assert.equal(run.tokensUsed, 15);
  assert.equal(writes, 2);
  const fresh = reopen();
  assert.equal(fresh.get(run.id).tokensUsed, 15);
  const resumed = fresh.retry(run.id, {tokenBudget: 35, reason: 'Test interrupted plan'});
  await until(resumed, 'waiting');
  assert.equal(resumed.tokensUsed, 18);
  assert.equal(resumed.results.code.feedback.strategy.kind, 'replan');
  assert.equal(resumed.results.planJob.replan.round, 2);
  assert.equal(resumed.repairs, 2);
  assert.equal(writes, 3);
  assert.equal(reviews, 3);
  assert.equal(resumed.feedback.length, 2);
  fresh.action(run.id, 'reject', resumed.gate);
  await until(resumed, 'rejected');
});

test('a failure edge cannot route a changed read-only replan checkpoint to the writer', async t => {
  let altered = false, writes = 0;
  const { engine, request } = await fixture(t, {
    managedWorkspace: true,
    createPatch: async () => altered ? 'unexpected edit' : 'patch ' + writes,
    runUtility: async () => ({ branch: 'no', text: 'classified' }),
    runCodex: async ({ access, prompt }) => {
      if (access === 'workspace-write') writes++;
      else if (prompt.includes('final standalone line')) return { text: 'Bad result\nREVISE' };
      else if (writes) altered = true;
      return { text: 'plan' };
    },
  });
  const factory = routedTemplate();
  factory.edges.push({ from: 'planJob', to: 'code', when: 'failure' });
  validateConfig({ ...engine.config, factories: [factory] });
  const run = engine.start({ ...request, snapshot: { factory, agents:engine.config.agents, revision:request.revision } });
  await until(run, 'failed');
  assert.equal(writes, 2);
  assert.match(run.results.planJob.error, /Workspace changed/);
  assert.equal(run.approval, undefined);
  assert.equal(run.results.handoff, undefined);
});

test('resuming a partially written repair through an earlier gate refreshes its evidence-based plan', async t => {
  const plans = [], edits = [];
  let reviews = 0;
  const { engine, request } = await fixture(t, {
    managedWorkspace: true,
    prepareWorkspace: async dir => {
      const cwd = join(dir, 'workspace');
      await mkdir(cwd);
      await writeFile(join(dir, 'baseline'), 'test');
      return { cwd, revision: 'frozen' };
    },
    createPatch: async () => 'patch ' + edits.length,
    runUtility: async () => ({ branch: 'no', text: 'classified' }),
    runCodex: async ({ access, prompt, onUsage }) => {
      if (access === 'workspace-write') {
        edits.push(prompt);
        if (edits.length === 3) onUsage(tokens(9));
        return { text: 'edit', usage: tokens(1) };
      }
      if (prompt.includes('final standalone line'))
        return { text: ++reviews < 3 ? 'finding_' + reviews + '\nREVISE' : 'PASS', usage: tokens(1) };
      plans.push(prompt);
      return { text: 'plan_number_' + plans.length, usage: tokens(1) };
    },
  });
  const factory = { ...routedTemplate(), tokenBudget: 20, reviewReserve: 5 };
  const gate = { ...factory.layers[6].nodes[0], id: 'startGate', name: 'Before planning' };
  factory.layers.splice(1, 0, { id: 'startLayer', name: 'Authorize', nodes: [gate] });
  factory.edges[0].to = gate.id;
  factory.edges.push({ from: gate.id, to: 'planJob', when: 'success' });
  validateConfig({ ...engine.config, factories: [factory] });
  const run = engine.start({ ...request, snapshot: { factory, agents: engine.config.agents, revision: request.revision } });
  await until(run, 'waiting');
  await engine.action(run.id, 'approve', gate.id, '', 1);
  await until(run, 'failed');
  assert.equal(run.budgetStop, true);
  assert.equal(edits.length, 3);
  assert.equal(run.tokensUsed, 15);
  const resumed = engine.retry(run.id, { tokenBudget: 35, reason: 'Resume the same repair' });
  await until(resumed, 'waiting');
  assert.equal(resumed.gate, gate.id);
  await engine.action(run.id, 'approve', gate.id, '', 2);
  await until(resumed, 'waiting');
  assert.equal(resumed.gate, 'signoff');
  assert.equal(resumed.repairs, 2);
  assert.equal(resumed.feedback.length, 2);
  assert.equal(resumed.tokensUsed, 18);
  assert.equal(plans.length, 3);
  assert.match(plans[2], /finding_1/);
  assert.match(plans[2], /finding_2/);
  assert.match(edits[3], /plan_number_3/);
  assert.equal(resumed.results.planJob.replan.patchId, run.checkpoint);
  await engine.action(run.id, 'reject', resumed.gate);
  await until(resumed, 'rejected');
});

test('developer return retains the terminal REVISE beyond the stored review excerpt', async (t) => {
  const { engine, run, writers, action } = await exhaustedReview(t, undefined, 'x'.repeat(21000));
  assert.match(run.results.review.text, /\[truncated\]$/);
  assert.equal(run.results.review.verdict, 'REVISE');
  const resumed = engine.retry(run.id, { returnToDeveloper: action });
  await until(resumed, 'waiting');
  assert.match(writers.at(-1), /Finding 3: missing coverage/);
  assert.equal(resumed.results.review.verdict, 'PASS');
  engine.action(run.id, 'reject', resumed.gate);
  await until(resumed, 'rejected');
});

test('developer return cannot bypass policy, budget, stale evidence or checkpoint validation', async (t) => {
  const { engine, run, writers, action } = await exhaustedReview(t);
  for (const changes of [
    { mode: 'preview' }, { status: 'rejected' }, { repairs: 1 }, { budgetStop: true }, { usagePartial: true },
    { factory: { ...run.factory, repair: false } }, { checkpoint: null }, { files: [] },
    { results: { ...run.results, review: { ...run.results.review, text: 'No explicit PASS verdict.' } } },
  ]) assert.equal(developerReturn({ ...run, ...changes }), undefined);
  for (const changes of [{ reason: '  ' }, { reviewId: 'tests' }, { patchId: 'wrong' }, { attempt: undefined }])
    assert.throws(() => engine.retry(run.id, { returnToDeveloper: { ...action, ...changes } }), /Reason|Stale/);
  assert.throws(() => engine.retry(run.id, { returnToDeveloper: action, tokenBudget: 200 }), /budget change/);
  assert.equal(engine.get(run.id).retryCount, 0);
  engine.services.createPatch = async () => 'workspace drift';
  const failed = engine.retry(run.id, { returnToDeveloper: action });
  await until(failed, 'failed');
  assert.match(failed.events.at(-1).message, /Workspace changed/);
  assert.equal(failed.feedback.length, 2);
  assert.equal(engine.artifact(run.id, 'patch').data, 'patch 3');
  await writeFile(join(dirname(run.workspace), 'diagnostic.patch'), 'altered');
  assert.throws(() => engine.retry(run.id, { returnToDeveloper: action }), /diagnostic patch/);
  assert.equal(writers.length, 3);
});

test('developer return requires fresh approval only on the selected route', async (t) => {
  const { engine, run, action } = await exhaustedReview(t, (factory) => {
    const signoff = factory.layers.at(-2).nodes[0];
    factory.layers.splice(-1, 0, {
      id: 'docsApproval', name: 'Docs approval',
      nodes: [{ ...signoff, id: 'docsGate', name: 'Docs signoff' }],
    });
    factory.edges.push(
      { from: 'classify', to: 'signoff', when: 'no' },
      { from: 'classify', to: 'docsGate', when: 'yes' },
      { from: 'review', to: 'docsGate', when: 'success' },
      { from: 'docsGate', to: 'handoff', when: 'success' },
    );
    factory.layers.at(-1).nodes[0].join = 'any';
  });
  const resumed = engine.retry(run.id, { returnToDeveloper: action });
  await until(resumed, 'waiting');
  assert.equal(resumed.results.review.verdict, 'PASS');
  assert.equal(resumed.results.signoff.status, 'skipped');
  assert.equal(resumed.gate, 'docsGate');
  assert.equal(resumed.results.handoff, undefined);
  assert.throws(() => engine.action(run.id, 'approve', 'signoff', '', 1), /not pending/);
  engine.action(run.id, 'approve', 'docsGate', '', 1);
  await until(resumed, 'completed');
  assert.equal(resumed.results.docsGate.status, 'completed');
  assert.equal(resumed.results.handoff.status, 'completed');
});

test('rerouting after developer return cannot skip the requesting reviewer', async (t) => {
  const { engine, run, action } = await exhaustedReview(t, (factory) => {
    factory.edges.find((edge) => edge.from === 'docsPatch').to = 'signoff';
    delete factory.layers.at(-3).nodes[0].contextIds;
    factory.layers.at(-2).nodes[0].join = 'any';
  });
  const resumed = engine.retry(run.id, { returnToDeveloper: action });
  await until(resumed, 'failed');
  assert.equal(resumed.results.review.status, 'skipped');
  assert.match(resumed.results.signoff.error, /requires a fresh Code review/);
  assert.equal(resumed.results.handoff, undefined);
});

test('repeated failed checks stop after one repair, or none when disabled', async (t) => {
  let checks = 0;
  const { engine, request } = await fixture(t, {
    runCheck: async () => {
      checks++;
      throw new Error('Check failed');
    },
  });
  const first = engine.start(request);
  await until(first, 'failed');
  assert.equal(checks, 2);
  assert.equal(first.results.code.attempt, 2);
  assert.equal(first.results.signoff, undefined);
  assert.deepEqual(
    first.files.map((f) => f.name),
    ['diagnostic.patch'],
  );
  const next = structuredClone(engine.config);
  next.factories[0].repair = false;
  const { revision } = engine.save(next);
  const second = engine.start({ ...request, revision });
  await until(second, 'failed');
  assert.equal(checks, 3);
  assert.equal(second.results.code.attempt, 1);
  assert.equal(second.results.signoff, undefined);
});

test('ambiguous review is a hard failure, not permission to continue or spend a repair', async (t) => {
  const { engine, request } = await fixture(t, {
    runCodex: async () => ({ text: 'PASS\nActually not sure.' }),
  });
  const run = engine.start(request);
  await until(run, 'failed');
  assert.match(run.results.review.error, /PASS/);
  assert.equal(run.results.code.attempt, 1);
  assert.equal(run.results.signoff, undefined);
});

test('stop reaches the running service and blocks later layers; one job owns the factory', async (t) => {
  const started = Promise.withResolvers();
  const { engine, request, reopen } = await fixture(t, {
    runCodex: async ({ signal }) => {
      started.resolve(signal);
      await delay(5000, null, { signal });
      return { text: 'Should never reach here' };
    },
  });
  const run = engine.start(request);
  const signal = await started.promise;
  const draft = structuredClone(engine.config);
  draft.factories[0].name = 'Draft while running';
  const saved = engine.save(draft);
  assert.equal(saved.factories[0].name, 'Draft while running');
  assert.equal(run.factory.name, 'Feature delivery');
  assert.notEqual(run.revision, saved.revision);
  assert.throws(() => engine.start(request));
  assert.throws(() => engine.action('wrong-id', 'stop'));
  assert.throws(() => engine.action(run.id, 'approve'));
  assert.equal(signal.aborted, false);
  engine.action(run.id, 'stop');
  assert.equal(signal.aborted, true);
  await until(run, 'stopped');
  assert.equal(reopen().get(run.id).results.planJob.status, 'stopped');
  assert.equal(run.results.code, undefined);
  assert.deepEqual(run.files, []);
});

test('configuration is revision-checked, validates dependencies and survives a restart', async (t) => {
  const { engine, request, reopen } = await fixture(t);
  const stale = structuredClone(engine.config);
  const next = structuredClone(stale);
  next.agents[0].model = 'test-model';
  next.factories[0].layers[1].nodes[0].instructions = 'Look for regression cases.';
  const saved = engine.save(next);
  assert.equal(saved.revision, stale.revision + 1);
  assert.throws(() => engine.save(stale));
  assert.throws(() => engine.start(request));
  for (const mutate of [
    (config) => {
      config.agents[2].access = 'workspace-write';
    },
    (config) => {
      config.agents.shift();
    },
    (config) => {
      config.factories[0].layers[1].nodes[0].id = 'brief';
    },
    (config) => {
      config.factories[0].layers[3].nodes[0].checks = ['unsupported'];
    },
    (config) => {
      config.factories[0].layers.at(-1).nodes[0].filename = '../parent';
    },
  ]) {
    const invalid = structuredClone(saved);
    mutate(invalid);
    assert.throws(() => engine.save(invalid));
  }
  assert.deepEqual(reopen().config, saved);
  assert.throws(() => engine.start({ ...request, revision: saved.revision, brief: '   ' }));
  assert.deepEqual(engine.history, []);
});

test('a normal pause holds the next layer until resumed; stopping at a gate never delivers', async (t) => {
  const { engine, request } = await fixture(t);
  const run = engine.start(request);
  engine.action(run.id, 'pause');
  await until(run, 'paused');
  assert.equal(run.results.brief.status, 'completed');
  assert.equal(run.results.planJob, undefined);
  assert.throws(() => engine.action(run.id, 'approve'));
  engine.action(run.id, 'resume');
  await until(run, 'waiting');
  assert.equal(run.results.planJob.status, 'completed');
  engine.action(run.id, 'stop');
  await until(run, 'stopped');
  assert.equal(run.results.signoff.status, 'stopped');
  assert.equal(run.results.handoff, undefined);
  assert.throws(() => engine.action(run.id, 'approve'));
});

test('a new read-only blueprint dispatches the saved profile and can deliver just a report', async (t) => {
  const calls = [];
  const { engine, reopen } = await fixture(t, {
    runCodex: async (job) => {
      calls.push(job);
      return { text: 'No concerns.' };
    },
    createPatch: async () => {
      throw new Error('No patch expected');
    },
    runCheck: async () => {
      throw new Error('No checks expected');
    },
  });
  const config = structuredClone(engine.config);
  config.agents.push({
    id: 'docs',
    name: 'Documentation',
    icon: 'bot',
    access: 'read-only',
    prompt: 'Assess clarity.',
    model: 'test-model',
    effort: 'low',
    timeout: 55,
  });
  const layers = config.factories[0].layers;
  config.factories.push({
    id: 'docsAudit',
    name: 'Documentation audit',
    source: '',
    repair: false,
    layers: [
      structuredClone(layers[0]),
      {
        id: 'audit',
        name: 'Inspect',
        nodes: [
          {
            id: 'inspect',
            name: 'Audit',
            type: 'agent',
            agentId: 'docs',
            instructions: 'Focus on setup.',
            review: false,
          },
        ],
      },
      {
        id: 'out',
        name: 'Deliver',
        nodes: [{ id: 'report', name: 'Report', type: 'output', filename: 'docs', patch: false }],
      },
    ],
  });
  const { revision } = engine.save(config);
  const restored = reopen();
  const run = restored.start({
    revision,
    mode: 'live',
    factoryId: 'docsAudit',
    brief: 'Study the README.',
    criteria: 'Check commands.',
  });
  await until(run, 'completed');
  assert.equal(calls.length, 1);
  const [job] = calls;
  assert.equal(job.access, 'read-only');
  assert.equal(job.timeoutMs, 55000);
  assert.equal(job.model, 'test-model');
  assert.equal(job.effort, 'low');
  assert.match(job.prompt, /Assess clarity/);
  assert.match(job.prompt, /Focus on setup/);
  assert.deepEqual(
    run.files.map((file) => file.name),
    ['docs-report.json'],
  );
});

test('restart preserves the reviewed patch without restarting work or inventing approval', async (t) => {
  let calls = 0;
  const { engine, request, restartCopy } = await fixture(t, {
    runCodex: async () => {
      calls++;
      return { text: 'PASS' };
    },
  });
  const run = engine.start(request);
  await until(run, 'waiting');
  const countBeforeRestart = calls;
  const restored = await restartCopy();
  const snapshot = restored.get(run.id);
  assert.equal(restored.history[0].status, 'interrupted');
  assert.equal(snapshot.results.signoff.status, 'interrupted');
  assert.equal(snapshot.gate, null);
  assert.equal(snapshot.results.handoff, undefined);
  assert.equal(restored.artifact(run.id, 'patch').data, 'example patch');
  assert.throws(() => restored.action(run.id, 'approve'));
  assert.ok(!restored.active);
  assert.equal(calls, countBeforeRestart);
});

test('a delayed decision for a previous gate cannot approve a subsequent gate in the same run', async (t) => {
  const { engine, request } = await fixture(t);
  const config = structuredClone(engine.config);
  const layers = config.factories[0].layers;
  const secondGate = structuredClone(layers.at(-2));
  secondGate.id = 'releaseGate';
  secondGate.name = 'Release sign-off';
  secondGate.nodes[0].id = 'releaseDecision';
  layers.splice(-1, 0, secondGate);
  const { revision } = engine.save(config);
  const run = engine.start({ ...request, revision });
  await until(run, 'waiting');
  const previousGate = run.gate;
  assert.throws(() => engine.action(run.id, 'approve'));
  engine.action(run.id, 'approve', previousGate);
  await until(run, 'waiting');
  assert.equal(run.gate, 'releaseDecision');
  assert.throws(() => engine.action(run.id, 'approve', previousGate));
  assert.throws(() => engine.action(run.id, 'reject', previousGate));
  assert.equal(run.status, 'waiting');
  assert.equal(run.results.handoff, undefined);
  engine.action(run.id, 'reject', run.gate);
  await until(run, 'rejected');
});

test('an operator may return a new setup failure with a passing baseline; the same check must pass', async (t) => {
  const writers = [];
  let calls = 0;
  const { engine, request } = await fixture(t, {
    managedWorkspace: true,
    prepareWorkspace: async (dir) => {
      const cwd = join(dir, 'workspace');
      await mkdir(cwd);
      await writeFile(join(dir, 'baseline'), 'test');
      return { cwd, revision: 'frozen' };
    },
    runUtility: async () => ({ branch: 'no', text: 'code' }),
    runCodex: async ({ access, prompt }) => {
      if (access === 'workspace-write') writers.push(prompt);
      return { text: 'PASS', usage: tokens(1) };
    },
    createPatch: async () => 'patch ' + writers.length,
    runCheck: async (_, name) => {
      if (name === 'command' && ++calls === 1)
        throw Object.assign(new Error('Fixture write denied.'), { repairable: false });
      return 'ok';
    },
  });
  const factory = routedTemplate();
  const node = allNodes(factory).find(n => n.id === 'tests');
  node.checks = ['changes', 'command'];
  node.argv = ['node', '--test', 'test/example.test.mjs'];
  const baseline = { status: 'passed', results: [{ ok: true, nodeId: node.id, check: 'command', argv: node.argv }] };
  const run = engine.start({ ...request, baseline, snapshot: { factory, agents: engine.config.agents, revision: request.revision } });
  await until(run, 'failed');
  assert.equal(run.repairs, 0);
  assert.equal(writers.length, 1);
  assert.equal(developerReturn({ ...run, baseline: undefined }), undefined);
  assert.equal(developerReturn({ ...run, baseline: { status: 'passed', results: [] } }), undefined);
  assert.equal(developerReturn(run).review.id, node.id);
  const reason = 'Move the fixture to a temp directory.';
  const retried = engine.retry(run.id, { returnToDeveloper: { reason, reviewId: node.id, attempt: 1, patchId: run.checkpoint } });
  await until(retried, 'waiting');
  assert(writers[1].includes(reason));
  assert.equal(calls, 2);
  assert.equal(retried.results.review.status, 'completed');
  assert.equal(retried.results.tests.status, 'completed');
  assert.equal(retried.repairs, 0);
  engine.action(run.id, 'reject', retried.gate);
  await until(retried, 'rejected');
});
