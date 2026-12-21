import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { assessSteps, draftSteps, planPolicy, triage } from '../shared/intake.mjs';
import { routedTemplate, setWorkspace, allNodes, byId, starterAgents } from '../shared/blueprint.mjs';
import { FactoryEngine } from '../server/engine.mjs';
import { Operations } from '../server/operations.mjs';
import { Delivery } from '../server/delivery.mjs';
import { preflight } from '../server/preflight.mjs';
import { Baselines } from '../server/baselines.mjs';

const request = {
  origin: 'request',
  brief: 'Improve inventory search',
  criteria: 'Find a serial number\nPreserve partial matches\nSupport mixed case',
};

async function fixture(t, runner) {
  const base = await realpath(tmpdir()),
    root = await mkdtemp(join(base, 'foundry-intake-'));
  const engine = new FactoryEngine(join(root, 'state'), {
    delay: 1,
    runCodex: runner || (() => assert.fail('Unexpected inference')),
  });
  t.after(async () => {
    for (const job of [...engine.workers(), ...engine.parked.values()]) {
      engine.action(job.r.id, 'stop');
      await job.done;
    }
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { force: true, recursive: true, maxRetries: 3 });
  });
  const queue = new Operations(engine);
  const data = {
    action: 'plan',
    mode: 'preview',
    factoryId: 'feature',
    revision: engine.config.revision,
    request,
    steps: draftSteps(request),
  };
  return { engine, queue, root, data };
}

async function decide(engine, decision) {
  const job = engine.active;
  const end = Date.now() + 20000;
  while (job.r.status === 'running' && Date.now() < end) await delay(10);
  assert.equal(job.r.status, 'waiting', job.r.events.at(-1)?.message);
  if (job.r.mode === 'live' && job.r.factory.verification) {
    const { id, gate, sourceRevision, workspace, checkpoint, results } = job.r;
    const evidence = await engine.verify({
      id,
      gate,
      attempt: results[gate].attempt,
      patchId: checkpoint,
      confirm: true,
      workspace,
      sourceRevision,
    });
    assert.equal(evidence.tests, 1);
  }
  engine.action(job.r.id, decision, job.r.gate, 'Scripted fixture only.', 1);
  await job.done;
  return job.r;
}

test('triage explains scope, distinguishes failures and keeps large acceptance lists intact', () => {
  assert.equal(triage('request', 'Correct a typo', 'No behavior change').risk, 'Low');
  const incident = triage('incident', 'Search outage', 'Available again');
  assert.equal(incident.kind, 'Bug fix');
  assert.equal(incident.risk, 'High');
  assert.match(draftSteps({ ...request, origin: 'ci' })[0].brief, /regression test/);
  const steps = draftSteps(request);
  assert.deepEqual(
    steps.map((s) => s.criteria),
    request.criteria.split('\n'),
  );
  assert.equal(assessSteps(request, steps).size, 'Initiative');
  assert.equal(draftSteps({ ...request, combine: true }).length, 1);
  assert.equal(assessSteps({ ...request, requireReview: true }, steps).risk, 'High');
  assert.equal(triage('request', 'Search misses serials', 'Matched').kind, 'Bug fix');
  const criteria = Array.from({ length: 9 }, (_, i) => 'Goal ' + i).join('\n');
  assert.deepEqual(
    draftSteps({ ...request, criteria }).map((s) => s.criteria),
    [criteria],
  );
  assert.throws(() => assessSteps(request, [steps[0], steps[0]]), /distinct/);
  assert.throws(() => assessSteps(request, []), /1–8/);
  assert.throws(() => assessSteps(request, [{ ...steps[0], independent: 'true' }]), /dependency/);
  const two = { ...request, criteria: 'One\nTwo' };
  assert.equal(draftSteps(two).length, 1);
  assert.equal(draftSteps({ ...two, split: true }).length, 2);
  assert.throws(() => assessSteps({ ...request, origin: '__proto__' }, steps), /source/);
  steps[2].brief += ' Change permissions.';
  assert.equal(assessSteps(request, steps).risk, 'High');
});

test('high-risk planning checks verification routes, never drops required review or operator approval', () => {
  const factory = routedTemplate();
  assert.equal(planPolicy(factory, starterAgents, 1, 'High'), '');
  assert.match(planPolicy(factory, starterAgents, 2, 'Normal'), /Git project/);
  factory.requireApproval = false;
  assert.match(planPolicy(factory, starterAgents, 1, 'High'), /approval/);
  factory.requireApproval = true;
  byId(allNodes(factory), 'review').review = false;
  assert.match(planPolicy(factory, starterAgents, 1, 'High'), /review/i);
  const noTests = setWorkspace(routedTemplate(), 'test', 'main');
  assert.match(planPolicy(noTests, starterAgents, 1, 'High'), /tests/i);
});

test('nothing executes on intake; invalid plans are atomic and a running queue protects its slots', async (t) => {
  const { engine, queue, data } = await fixture(t);
  await assert.rejects(queue.intake({ ...data, mode: 'live' }), /confirm live/);
  await assert.rejects(queue.intake({ ...data, notBefore: 'stale' }), /future/);
  await assert.rejects(queue.intake({ ...data, steps: [...data.steps, { brief: 'last', criteria: ' ' }] }));
  assert.equal(queue.items.length, 0);
  assert.throws(() => queue.command({ action: 'parallel', limit: 4 }), /1–3/);
  queue.command({ action: 'parallel', limit: 2 });
  assert.equal(queue.state().parallelLimit, 2);
  const review = await queue.intake(data);
  assert.equal(engine.active, null);
  assert.equal(review.running, false);
  assert.equal(review.items.length, 3);
  assert.equal(review.items[0].eligible, true);
  assert.equal(review.items[1].eligible, false);
  assert.throws(() => queue.command({ action: 'start', limit: 1 }), /slots changed/);
  queue.command({ action: 'start', limit: 2 });
  assert.throws(() => queue.command({ action: 'parallel', limit: 1 }), /Pause the queue/);
  await assert.rejects(queue.intake(data), /Pause/);
  assert.equal((await decide(engine, 'reject')).status, 'rejected');
  queue.tick();
  assert.equal(engine.active, null);
  assert.equal(queue.running, false);
  const next = new Operations(engine);
  const held = next.state().items[0];
  assert.equal(held.dependency.status, 'rejected');
  assert.throws(() => next.command({ action: 'run', id: held.id }), /predecessor/);
});

test('preview steps survive restart and reordering cannot skip approvals', async (t) => {
  const { engine, queue, data } = await fixture(t);
  await queue.intake(data);
  const tasks = queue.state().items;
  assert.throws(() => queue.command({ action: 'remove', id: tasks[0].id }), /dependent/);
  queue.command({ action: 'first', id: tasks[2].id });
  const next = new Operations(engine);
  next.command({ action: 'parallel', limit: 2, allowSameProject: true });
  next.command({ action: 'start' });
  for (const step of tasks) {
    assert.equal(engine.active.r.queuedId, step.id);
    next.tick();
    assert.equal(engine.workers().length, 1);
    assert.equal((await decide(engine, 'approve')).status, 'completed');
    next.tick();
  }
  assert.equal(next.items.length, 0);
});

test('independent tasks can share a factory only by explicit opt-in, with separate approvals', async (t) => {
  const { engine, queue, data } = await fixture(t);
  const task = {
    mode: 'preview',
    revision: data.revision,
    factoryId: 'feature',
    criteria: 'Check each result.',
  };
  await queue.enqueue({ ...task, brief: 'First' });
  await queue.enqueue({ ...task, brief: 'Second' });
  assert.equal(queue.state().allowSameProject, false);
  assert.throws(
    () => queue.command({ action: 'parallel', limit: 1, allowSameProject: true }),
    /two or three/,
  );
  assert.throws(
    () => queue.command({ action: 'parallel', limit: 2, allowSameProject: 'true' }),
    /independent/,
  );
  queue.command({ action: 'parallel', limit: 2, allowSameProject: true });
  assert.throws(
    () => queue.command({ action: 'start', limit: 2, allowSameProject: false }),
    /concurrency changed/,
  );
  queue.command({ action: 'start', limit: 2, allowSameProject: true });
  queue.tick();
  assert.equal(engine.workers().length, 2);
  const [first, second] = engine.workers();
  assert.notEqual(first.r.id, second.r.id);
  assert.equal((await decide(engine, 'approve')).brief, 'First');
  assert.equal(engine.active, second);
  assert.equal((await decide(engine, 'reject')).brief, 'Second');
  assert.equal(first.r.status, 'completed');
  assert.equal(second.r.status, 'rejected');
  const fresh = new Operations(new FactoryEngine(engine.root));
  assert.equal(fresh.state().parallelLimit, 1);
  assert.equal(fresh.state().allowSameProject, false);
});

test('a paused empty queue permits an increase during a run but not a downgrade or implicit dispatch', async (t) => {
  const { engine, queue, data } = await fixture(t);
  const task = { mode: 'preview', revision: data.revision, factoryId: 'feature', criteria: 'Pass.' };
  engine.start({ ...task, brief: 'Existing job' });
  queue.command({ action: 'parallel', limit: 2 });
  assert.equal(queue.state().allowSameProject, false);
  assert.equal(queue.engine.canQueue(engine.active.r.factory), false);
  queue.command({ action: 'parallel', limit: 2, allowSameProject: true });
  assert.equal(queue.running, false);
  assert.throws(() => queue.command({ action: 'parallel', limit: 1 }), /reduce/);
  assert.throws(() => queue.command({ action: 'parallel', limit: 3, allowSameProject: false }), /reduce/);
  await queue.enqueue({ ...task, brief: 'Independent follow-on' });
  assert.equal(engine.workers().length, 1);
  assert.throws(() => queue.command({ action: 'parallel', limit: 3, allowSameProject: true }), /empty/);
  queue.command({ action: 'start', limit: 2, allowSameProject: true });
  assert.equal(engine.workers().length, 2);
  await decide(engine, 'approve');
  await decide(engine, 'approve');
  queue.command({ action: 'parallel', limit: 1 });
  assert.equal(queue.state().allowSameProject, false);
});

test('live steps wait for the reviewed branch, validate its tip and inherit its exact contents', async (t) => {
  let writes = 0;
  const { engine, root, queue, data } = await fixture(t, async ({ access, cwd }) => {
    if (access === 'workspace-write') {
      const file = join(cwd, 'inventory.mjs');
      assert.equal(await readFile(file, 'utf8'), 'export default ' + writes + ';\n');
      await writeFile(file, 'export default ' + ++writes + ';\n');
    }
    return { text: 'PASS' };
  });
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'package.json'), '{}\n');
  await writeFile(join(source, 'excluded.txt'), 'not visible to the worker\n');
  const git = (...argv) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.hooksPath=' + join(source, 'absent-hooks'),
        ...argv,
      ],
      { cwd: source, encoding: 'utf8', windowsHide: true },
    ).trim();
  git('init', '--quiet', '--template=', '--initial-branch=main');
  await writeFile(join(source, 'inventory.mjs'), 'export default 0;\n');
  await writeFile(
    join(source, 'inventory.test.mjs'),
    "import test from 'node:test';import assert from 'node:assert/strict';import n from './inventory.mjs';test('valid id',()=>assert(Number.isInteger(n)));\n",
  );
  git('add', '--all');
  git('commit', '--quiet', '-m', 'Initial');
  const original = git('rev-parse', 'HEAD');
  const f = setWorkspace(routedTemplate(), source, 'main');
  f.scope = ['inventory.mjs', 'inventory.test.mjs', 'package.json'];
  f.verification = { kind: 'node', project: 'package.json', restore: false, build: false };
  byId(allNodes(f), 'tests').checks = ['changes', 'tests'];
  const saved = queue.saveConfig({ ...engine.config, factories: [f] });
  const plan = { ...data, revision: saved.revision, mode: 'live', authorize: true, sourceRevision: original };
  const baselines = new Baselines();
  async function verified(factory, revision) {
    const report = await preflight(factory, { baseline: true, trustHost: true, expectedRevision: revision });
    assert.equal(report.baseline.status, 'passed', JSON.stringify(report.baseline));
    const baselineId = baselines.remember(factory, report);
    return (f, sourceRevision) => baselines.resolve({ baselineId, factory: f, sourceRevision });
  }
  const baseline = await verified(saved.factories[0], original);
  await assert.rejects(queue.intake({ ...plan, sourceRevision: '1'.repeat(40) }, baseline), /revision/);
  await assert.rejects(queue.intake({ ...plan, baseline: { status: 'passed' } }), /passing baseline/);
  const pending = await queue.intake(plan, baseline);
  assert.deepEqual(pending.items[0].scope, f.scope);
  assert.deepEqual(pending.items[1].verification, f.verification);
  assert.equal(pending.items.length, 3);
  const second = pending.items[1].id;
  await assert.rejects(queue.intake({ action: 'inspect', id: second }), /Complete/);
  queue.command({ action: 'start' });
  const first = await decide(engine, 'approve');
  queue.tick();
  assert.equal(queue.running, false);
  assert.equal(writes, 1);
  assert.throws(() => queue.command({ action: 'run', id: second }), /predecessor/);
  await assert.rejects(queue.intake({ action: 'inspect', id: second }), /Create local branch/);
  const receipt = await new Delivery(engine).perform({
    id: first.id,
    action: 'branch',
    branch: 'foundry/first',
    title: 'First step',
    patchId: first.approval.patchId,
  });
  const preview = await queue.intake({ action: 'inspect', id: second });
  assert.equal(preview.sourceRevision, receipt.commit);
  assert.equal(preview.factory.ref, 'refs/heads/foundry/first');
  const adopt = { action: 'adopt', id: second, authorize: true, sourceRevision: receipt.commit };
  await assert.rejects(queue.intake({ ...adopt, sourceRevision: original }), /exact delivered/);
  git('update-ref', preview.factory.ref, original);
  await assert.rejects(queue.intake(adopt), /moved/);
  git('update-ref', preview.factory.ref, receipt.commit);
  const before = queue.items.map((i) => i.id);
  await assert.rejects(queue.intake(adopt, baseline), /changed/);
  const after = await queue.intake(adopt, await verified(preview.factory, receipt.commit));
  assert.equal(after.running, false);
  assert.equal(after.items[0].eligible, true);
  assert.notEqual(after.items[0].id, second);
  assert.equal(after.items[1].plan.after, after.items[0].id);
  assert.throws(() => queue.command({ action: 'start', entries: before }), /queue changed/);
  const restarted = new Operations(engine);
  restarted.command({ action: 'start' });
  const next = await decide(engine, 'approve');
  assert.equal(next.sourceRevision, receipt.commit);
  assert.equal(writes, 2);
  assert.equal(git('rev-parse', 'HEAD'), original);
  assert.equal(git('status', '--porcelain'), '');
});

test('parallel workers respect real project identity without resolving preview aliases', async t => {
  const { root, engine } = await fixture(t);
  const source = join(root, 'checkout');
  const alias = join(root, 'alias');
  await mkdir(source);
  try {
    await symlink(source, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM' && process.env.FOUNDRY_TEST_SANDBOX !== '1')
      return t.skip('Junction creation denied in quick check; required by full verification.');
    throw error;
  }
  const worker = { r: { factory: { source }, mode: 'live' }, project: engine.projectKey({ source }, 'live') };
  engine.parked.set('peer', worker);
  try {
    engine.parallelLimit = 2;
    assert.equal(engine.canQueue({ source: alias }, 'live'), false);
    assert.equal(engine.canStart({ source: alias }, 'live'), false);
    assert.equal(engine.canQueue({ source: alias }, 'preview'), true);
    engine.allowSameProject = true;
    assert.equal(engine.canQueue({ source: alias }, 'live'), true);
  } finally {
    engine.parked.clear();
  }
});

test('live siblings compare frozen paths but never share work, passing counts or decisions', async t => {
  const tests = "import test from 'node:test';test('first',()=>{});test('second',()=>{});\n";
  const { engine, root, queue } = await fixture(t, async ({ access, cwd, prompt }) => {
    if (access === 'workspace-write') {
      const reduce = prompt.includes('Drop one case');
      assert.equal((await readFile(join(cwd, 'api.mjs'), 'utf8')).trim(), 'export default 0;');
      await writeFile(join(cwd, 'api.mjs'), reduce ? 'export default 1;\n' : 'export default 2;\n');
      if (reduce) await writeFile(join(cwd, 'api.test.mjs'), tests.replace("test('second'", "test.skip('second'"));
    }
    return { text: 'PASS' };
  });
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'api.mjs'), 'export default 0;\n');
  await writeFile(join(source, 'api.test.mjs'), tests);
  await writeFile(join(source, 'package.json'), '{}\n');
  const git = (...argv) => execFileSync('git', ['-c', 'core.autocrlf=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=' + join(source, 'absent-hooks'), ...argv],
    { cwd: source, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '--quiet', '--template=', '--initial-branch=main');
  git('add', '--all');
  git('commit', '--quiet', '-m', 'Initial');
  const sourceRevision = git('rev-parse', 'HEAD');
  const f = setWorkspace(routedTemplate(), source, 'main');
  f.verification = { kind: 'node', project: 'package.json', restore: false, build: false };
  byId(allNodes(f), 'tests').checks = ['changes', 'tests'];
  const { revision } = queue.saveConfig({ ...engine.config, factories: [f] });
  const task = { revision, factoryId: f.id, mode: 'live', criteria: 'Keep both tests green.', sourceRevision };
  const dry = await preflight(f, { baseline: true, expectedRevision: sourceRevision });
  assert.equal(dry.baseline.projectVerification, undefined);
  await assert.rejects(queue.enqueue({ ...task, brief: 'First' }, dry.baseline), /trusted project baseline/);
  const { baseline } = await preflight(f, { baseline: true, trustHost: true, expectedRevision: sourceRevision });
  assert.equal(baseline.projectVerification.tests, 2);
  const slots = { limit: 2, allowSameProject: true };
  queue.command({ action: 'parallel', ...slots });
  const steps = ['Drop one case', 'Keep both cases'].map((brief, i) =>
    ({ brief, criteria: task.criteria, independent: i === 1 }));
  const plan = await queue.intake({ ...task, action: 'plan', request, steps, authorize: true }, () => baseline);
  assert.equal(plan.items[1].eligible, true);
  queue.command({ action: 'start', ...slots });
  queue.tick();
  const jobs = engine.workers();
  assert.equal(jobs.length, 2);
  const [a, b] = jobs.map(j => j.r);
  assert.equal(a.plan.id, b.plan.id);
  assert.equal(engine.history.find(i => i.id === b.id).plan.independent, true);
  const end = Date.now() + 30000;
  while (jobs.some(j => j.r.status === 'running') && Date.now() < end) await delay(20);
  for (const { r } of jobs) {
    assert.equal(r.status, 'waiting', r.events.at(-1)?.message);
    assert.deepEqual(engine.publicRun(r.id).comparisons[0].paths, ['api.mjs']);
  }
  assert.notEqual(a.workspace, b.workspace);
  assert.notEqual(a.checkpoint, b.checkpoint);
  const proof = r => ({ id: r.id, gate: r.gate, attempt: 1, sourceRevision, workspace: r.workspace,
    patchId: r.checkpoint, confirm: true });
  await assert.rejects(engine.verify({ ...proof(b), patchId: a.checkpoint }), /Stale/);
  await assert.rejects(engine.verify(proof(a)), /Fewer tests passed.*More tests were skipped/);
  assert.equal((await engine.verify(proof(b))).tests, 2);
  assert.throws(() => engine.action(a.id, 'approve', a.gate, '', 1), /Passing full verification/);
  await engine.action(b.id, 'approve', b.gate, '', 1);
  await jobs[1].done;
  assert.equal(b.status, 'completed');
  assert.deepEqual(engine.publicRun(a.id).comparisons[0].paths, ['api.mjs']);
  engine.action(a.id, 'reject', a.gate, '', 1);
  await jobs[0].done;
  assert.equal(a.status, 'rejected');
  assert.equal(engine.publicRun(b.id).comparisons[0].count, undefined);
  assert.equal(git('status', '--porcelain'), '');
});
