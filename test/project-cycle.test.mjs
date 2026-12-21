/**
 * Independent acceptance test for a cross-project improvement cycle.
 * No live API calls. Real workspaces, git, tests, queue persistence, approval
 * gate and branch receipts. Model responses and operator decisions are scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, realpath, rename, rm, writeFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { Operations } from '../server/operations.mjs';
import { Improvements } from '../server/improvements.mjs';
import { Delivery } from '../server/delivery.mjs';
import { preflight } from '../server/preflight.mjs';
import { setWorkspace, allNodes, byId, routedTemplate } from '../shared/blueprint.mjs';
import { putProject, switchProject } from '../shared/projects.mjs';

const product = fileURLToPath(new URL('../', import.meta.url));
const files = ['bins.mjs', 'bins.test.mjs'];
const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.hooksPath=' + join(cwd, 'absent-hooks'),
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=local@example.invalid',
      ...args,
    ],
    { cwd, windowsHide: true, encoding: 'utf8' },
  ).trim();
const firstSource = 'export const bins=(count,capacity)=>Math.ceil(count/capacity);\n';
const firstTests =
  "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport {bins} from './bins.mjs';\n" +
  "test('partial bin',()=>assert.equal(bins(5,4),2));\n";
const regressionTest =
  "test('one past full bins',()=>{ for(let n=1;n<=20;n++) assert.equal(bins(4*n+1,4),n+1); });\n";

async function fixture(t) {
  const parent = await realpath(tmpdir()),
    root = await mkdtemp(join(parent, 'foundry-project-cycle-'));
  const sourceA = join(root, 'blue', 'Inventory'),
    sourceB = join(root, 'red', 'Inventory');
  let engine,
    queue,
    delivery,
    loop,
    script = [];
  const open = () => {
    engine = new FactoryEngine(join(root, 'state'), {
      runCodex: async ({ cwd, access }) => {
        if (access === 'workspace-write') {
          assert.equal(await realpath(cwd), join(root, 'state', 'runs', engine.active.r.id, 'workspace'));
          const action = script.shift();
          assert(action, 'unexpected extra writer dispatch');
          await action(cwd);
        }
        return { text: 'PASS', usage: { input_tokens: 42, output_tokens: 8, cached_input_tokens: 8 } };
      },
    });
    queue = new Operations(engine);
    delivery = new Delivery(engine);
    loop = new Improvements(engine, queue, delivery, product);
  };
  t.after(async () => {
    if (engine?.active) {
      const job = engine.active;
      engine.action(job.r.id, 'stop');
      await job.done;
    }
    assert.equal(dirname(root), parent);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await mkdir(sourceA, { recursive: true });
  await mkdir(dirname(sourceB), { recursive: true });
  git(sourceA, 'init', '--quiet', '--template=', '--initial-branch=main');
  await writeFile(join(sourceA, files[0]), firstSource);
  await writeFile(join(sourceA, files[1]), firstTests);
  git(sourceA, 'add', '--all');
  git(sourceA, 'commit', '--quiet', '-m', 'Count partially used bins');
  // Independent object databases, no transport, shell or hard links.
  await cp(sourceA, sourceB, { recursive: true, force: false, errorOnExist: true });
  assert.equal(git(sourceA, 'rev-parse', 'HEAD'), git(sourceB, 'rev-parse', 'HEAD'));
  open();
  const factory = setWorkspace(routedTemplate(), sourceA, 'main');
  factory.name = 'Inventory delivery';
  const scan = await preflight(factory);
  for (const { id, checks, argv } of scan.updates) Object.assign(byId(allNodes(factory), id), { checks, argv });
  assert(byId(allNodes(factory), 'tests').checks.includes('tests'));
  const other = { ...structuredClone(factory), id: 'different', source: sourceB };
  const initial = queue.saveConfig({ ...engine.config, factories: [factory, other] });
  const setTarget = (source, options = {}) => {
    const project = initial.projects.find(p => p.source === source);
    const draft = putProject(engine.config, { ...project, ref: options.ref || project.ref });
    const next = switchProject(draft, factory.id, project.id);
    const selected = byId(next.factories, factory.id);
    const suite = byId(allNodes(selected), 'tests');
    suite.checks = [...byId(allNodes(factory), 'tests').checks];
    delete suite.argv;
    if (options.unverified) byId(allNodes(selected), 'tests').checks = ['changes', 'syntax'];
    if (options.command)
      Object.assign(byId(allNodes(selected), 'tests'), { checks: ['changes', 'command'], argv: options.command });
    const cfg = queue.saveConfig(next);
    return byId(cfg.factories, factory.id);
  };
  async function finish(job) {
    const r = job.r,
      end = Date.now() + 20000;
    while (!r.finished && r.status !== 'waiting' && Date.now() < end) await delay(20);
    assert.equal(r.status, 'waiting', r.events.at(-1).message);
    assert.equal(r.results.review.status, 'completed');
    assert.equal(r.results.tests.status, 'completed');
    assert.equal(r.results.classify.branch, 'no');
    assert(!r.approval && !r.results.handoff);
    assert.equal(script.length, 0);
    engine.action(r.id, 'approve', r.gate, 'Local test fixture only', 1);
    await job.done;
    assert.equal(r.status, 'completed');
    assert.equal(r.results.handoff.patchId, r.approval.patchId);
    loop.scan();
    return r;
  }
  async function work(source, n = 1) {
    const selected = setTarget(source);
    const proof = await preflight(selected, { baseline: true });
    assert.equal(proof.baseline.status, 'passed', proof.errors.join('; '));
    const original = await readFile(join(source, files[0]), 'utf8');
    const changed = original.includes('capacity=4')
      ? original.replace('capacity=4', 'capacity=6')
      : original.replace('capacity)', 'capacity=4)');
    script = [
      ...Array.from(
        { length: n },
        (_, i) => async (cwd) =>
          writeFile(
            join(cwd, files[0]),
            original.replace('Math.ceil', 'Math.floor') + '// controlled failing attempt ' + i + '\n',
          ),
      ),
      async (cwd) => writeFile(join(cwd, files[0]), changed),
    ];
    engine.start({
      mode: 'live',
      brief: 'Update the default bin size. PRIVATE_JOB_MARKER',
      criteria: 'Preserve explicit capacities.',
      factoryId: selected.id,
      revision: engine.config.revision,
      baseline: proof.baseline,
      sourceRevision: proof.revision,
    });
    const run = await finish(engine.active);
    assert.equal(run.repairs, n);
    if (n) assert.equal(run.results.tests.previous.failureClass, 'regression');
    return run;
  }
  function forRun(r) {
    return loop.list().items.filter((i) => i.evidence.some((e) => e.id === r.id));
  }
  function current(item) {
    return loop.list().items.find((i) => i.id === item.id);
  }
  function act(item, action, extras = {}) {
    const f = current(item);
    return loop.act({ ...f, action, factoryId: factory.id, revision: engine.config.revision, ...extras });
  }
  async function execute(item, fixNegative = false) {
    const qid = current(item).task.queuedId;
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0].id, qid);
    assert.equal(queue.items[0].snapshot.factory.source, sourceA);
    assert.equal(queue.running, false);
    script = [
      async (cwd) => {
        if (fixNegative) {
          const original = await readFile(join(cwd, files[0]), 'utf8');
          await writeFile(join(cwd, files[0]), original.replace('Math.ceil', 'count < 0 ? 0 : Math.ceil'));
        }
        const test = fixNegative ? "test('negative count',()=>assert.equal(bins(-5,4),0));\n" : regressionTest;
        await writeFile(join(cwd, files[1]), (await readFile(join(cwd, files[1]), 'utf8')) + test);
      },
    ];
    const { runId } = queue.command({ action: 'run', id: qid });
    assert.equal(engine.active.r.id, runId);
    const run = await finish(engine.active);
    assert.equal(run.factory.source, sourceA);
    assert.match(run.results.tests.text, /2 Node test|pass 2/);
    return run;
  }
  const replaceA = async () => {
    assert.equal(await realpath(sourceA), join(root, 'blue', 'Inventory'));
    assert.equal(await realpath(sourceB), join(root, 'red', 'Inventory'));
    assert.equal(await realpath(dirname(sourceA)), join(root, 'blue'));
    const previous = join(root, 'blue', 'original');
    const revision = git(sourceA, 'rev-parse', 'HEAD');
    await rename(sourceA, previous);
    await cp(sourceB, sourceA, { recursive: true, force: false, errorOnExist: true });
    assert.equal(git(sourceA, 'rev-parse', 'HEAD'), revision);
  };
  return {
    sourceA,
    sourceB,
    other,
    open,
    setTarget,
    work,
    execute,
    act,
    forRun,
    current,
    replaceA,
    get engine() {
      return engine;
    },
    get loop() {
      return loop;
    },
    get queue() {
      return queue;
    },
    get delivery() {
      return delivery;
    },
  };
}

test('project feedback follows a specific repository, not the current source or display name', async (t) => {
  const c = await fixture(t);
  const { sourceA: a, sourceB: b, other } = c;
  const first = await c.work(a, 1);
  const findings = c.forRun(first);
  t.diagnostic(
    'after one corrected regression: ' + JSON.stringify(findings.map((i) => [i.kind, i.scope, i.title])),
  );
  const item = findings.find((i) => i.scope === 'project' && i.kind === 'rework');
  assert(item, 'No project improvement proposed on a real, recovered test regression');
  assert.equal(item.source, a);
  assert.equal(item.ref, 'main');
  assert.equal(item.evidence[0].sourceRevision, first.sourceRevision);
  assert.doesNotMatch(item.brief + item.criteria, /PRIVATE_JOB_MARKER|Foundry Analytics|improve Foundry/i);
  assert.equal(c.queue.items.length, 0);
  const next = await c.work(b, 1);
  assert(c.forRun(next).some((i) => i.kind === item.kind && i.id !== item.id));
  assert.equal(c.current(item).count, 1);
  assert.equal(c.current(item).evidence[0].id, first.id);
  await assert.rejects(c.act(item, 'queue'), /original project|repository|source/i);
  await assert.rejects(c.act(item, 'queue', { factoryId: other.id }), /original project|repository|source/i);
  const stale = c.engine.config.revision;
  c.setTarget(a, { ref: 'HEAD' });
  await assert.rejects(c.act(item, 'queue', { revision: stale }), /Configuration changed/);
  await assert.rejects(c.act(item, 'queue'), /original project|ref/i);
  c.setTarget(a, { unverified: true });
  await assert.rejects(c.act(item, 'queue'), /checks|tests/i);
  assert.equal(c.queue.items.length, 0);
  c.setTarget(a);
  const mainA = git(a, 'rev-parse', 'main'),
    mainB = git(b, 'rev-parse', 'main');
  const featureBranch = 'foundry/bin-feature';
  await c.delivery.perform({
    id: first.id,
    action: 'branch',
    branch: featureBranch,
    title: 'Default to four',
    patchId: first.approval.patchId,
  });
  git(a, 'merge', '--ff-only', featureBranch);
  const targetCommit = git(a, 'rev-parse', 'HEAD');
  assert.notEqual(targetCommit, mainA);
  await c.act(item, 'queue');
  const task = c.current(item).task;
  assert.equal(task.source, a);
  assert.equal(task.sourceRevision, targetCommit);
  assert.equal(c.queue.items.length, 1);
  await assert.rejects(c.act(item, 'queue'));
  c.setTarget(b);
  c.open();
  const proof = await c.execute(item);
  assert.equal(c.current(item).status, 'eligible', JSON.stringify(c.current(item).blockers));
  await assert.rejects(
    c.act(item, 'promote', { branch: 'foundry/wrong', runId: proof.id, patchId: 'f'.repeat(64) }),
  );
  const branch = 'foundry/guard-bins';
  await c.act(item, 'promote', { branch, runId: proof.id, patchId: proof.approval.patchId });
  c.open();
  assert.equal(c.current(item).status, 'branch-ready');
  assert.equal(git(a, 'rev-parse', branch + '^'), targetCommit);
  assert.match(git(a, 'show', branch + ':bins.test.mjs'), /one past full bins/);
  assert.equal(git(b, 'branch', '--list', branch), '');
  assert.equal(git(b, 'rev-parse', 'main'), mainB);
  assert.equal(git(a, 'rev-parse', 'main'), targetCommit);
  assert.equal(git(a, 'status', '--porcelain'), '');
  assert.equal(git(b, 'status', '--porcelain'), '');
  await c.act(item, 'close', { note: 'The new check covers partial bins across 20 boundary cases.' });
  c.open();
  assert.equal(c.current(item).status, 'closed');
  assert(!c.current(item).resolution.integration);
  await assert.rejects(c.act(item, 'inspectIntegration'), /approved commit is not in main/);
  git(a, 'merge', '--ff-only', branch);
  const target = await c.act(item, 'inspectIntegration');
  assert.deepEqual(target.guards, ['bins.test.mjs']);
  await assert.rejects(c.act(item, 'verifyIntegration', { expectedRevision: target.revision, guard: files[1] }),
    /No isolated assertion regression/);
  assert.equal(c.current(item).status, 'closed');
  await c.act(item, 'verifyIntegration', { expectedRevision: target.revision });
  assert.equal(c.current(item).status, 'integrated');
  assert.equal(c.current(item).resolution.integration.passed, 2);
  assert.equal(c.current(item).resolution.integration.guard, null);
  const healthy = await c.work(a, 0);
  assert(!c.forRun(healthy).some((i) => i.id === item.id));
  assert.equal(c.current(item).status, 'integrated');
  const recurrence = await c.work(a, 1);
  c.open();
  assert.equal(c.current(item).status, 'draft');
  assert(c.forRun(recurrence).some((i) => i.id === item.id));
  assert.equal(c.current(item).history.at(-1).resolution.status, 'integrated');
  assert.equal(c.current(item).history.at(-1).resolution.integration.revision, target.revision);
  assert.equal(c.current(item).count, 2);
  assert.equal(c.queue.items.length, 0);
  t.diagnostic(
    'Approved feature, two identical-commit repositories, frozen queue after config swap, branch, restart, closure, clean run, later recurrence: all confirmed.',
  );
});

test('a reviewed guard must fail on the original code and pass on the exact integrated revision', async t => {
  const c = await fixture(t);
  const source = c.sourceA;
  const first = await c.work(source, 1);
  const [item] = c.forRun(first);
  const prevention = { strategy: 'api', invariant: 'A negative count must never yield a negative bin count.' };
  await c.act(item, 'queue', { prevention });
  assert(c.queue.items[0].task.brief.includes(prevention.invariant));
  const proof = await c.execute(item, true);
  const branch = 'foundry/guard-negative';
  await c.act(item, 'promote', { branch, runId: proof.id, patchId: proof.approval.patchId });
  const original = git(source, 'rev-parse', 'main');
  git(source, 'merge', '--ff-only', branch);
  const inspected = await c.act(item, 'inspectIntegration');
  const testPath = join(source, files[1]);
  const reviewed = await readFile(testPath, 'utf8');
  await writeFile(testPath, firstTests);
  git(source, 'commit', '--quiet', '-am', 'Drop the regression test in a later change');
  await assert.rejects(c.act(item, 'inspectIntegration'), /reverted/);
  assert.equal(c.current(item).status, 'branch-ready');
  await writeFile(testPath, reviewed);
  git(source, 'commit', '--quiet', '-am', 'Restore the exact reviewed test');
  await assert.rejects(c.act(item, 'verifyIntegration', { guard: files[1], expectedRevision: inspected.revision }),
    /changed/);
  const target = await c.act(item, 'inspectIntegration');
  await assert.rejects(c.act(item, 'verifyIntegration', { guard: '../escape.test.mjs', expectedRevision: target.revision }),
    /changed Node test/);
  await c.act(item, 'verifyIntegration', { guard: files[1], expectedRevision: target.revision });
  c.open();
  const current = c.current(item);
  assert.equal(current.status, 'verified');
  assert.equal(current.resolution.integration.revision, target.revision);
  assert.deepEqual(current.resolution.integration.guard, { path: files[1], reproduced: 1, passed: 2 });
  assert.deepEqual(current.prevention, prevention);
  assert.equal(git(source, 'status', '--porcelain'), '');
  assert.equal(git(source, 'show', original + ':' + files[0]), firstSource.trim());
  const recurring = await c.work(source, 1);
  assert(c.forRun(recurring).some(i => i.id === item.id));
  assert.equal(c.current(item).status, 'draft');
  assert.deepEqual(c.current(item).history.at(-1).prevention, prevention);
  assert.equal(c.current(item).history.at(-1).resolution.status, 'verified');
  assert.notDeepEqual(c.current(item).prevention, prevention);
  assert.equal(c.queue.items.length, 0);
});

test('queue approval pins the project revision; new commits before dispatch stop the run before writing', async (t) => {
  const c = await fixture(t);
  const r = await c.work(c.sourceA, 1);
  const item = c.forRun(r).find((i) => i.scope === 'project');
  await c.act(item, 'queue');
  const id = c.current(item).task.queuedId;
  git(c.sourceA, 'commit', '--quiet', '--allow-empty', '-m', 'Unrelated change');
  const { runId } = c.queue.command({ action: 'run', id });
  await c.engine.active.done;
  const run = c.engine.get(runId);
  assert.equal(run.status, 'failed');
  assert(!run.results.code);
  assert(!run.approval);
  assert.equal(c.current(item).status, 'blocked');
  assert.equal(c.queue.items.length, 0);
  const note = Object.values(run.results).find((result) => result.error)?.error;
  assert.match(note, /source changed|revision|commit/i);
  t.diagnostic('Moved source stopped before writing: ' + note.slice(0, 100));
});

test('a source change after approval blocks promotion and leaves the reviewed artifact alone', async (t) => {
  const c = await fixture(t);
  const r = await c.work(c.sourceA, 1);
  const item = c.forRun(r).find((i) => i.scope === 'project');
  await c.act(item, 'queue');
  const proof = await c.execute(item);
  assert.equal(c.current(item).status, 'eligible');
  git(c.sourceA, 'commit', '--quiet', '--allow-empty', '-m', 'New change after approval');
  const branch = 'foundry/stale-improvement';
  await assert.rejects(
    c.act(item, 'promote', { branch, runId: proof.id, patchId: proof.approval.patchId }),
    /moved|source|revision/i,
  );
  c.open();
  assert.equal(c.current(item).status, 'blocked');
  assert.equal(c.current(item).editable, true);
  assert.equal(git(c.sourceA, 'branch', '--list', branch), '');
  assert.equal(git(c.sourceB, 'branch', '--list', branch), '');
  await assert.rejects(c.act(item, 'close', { note: 'Not validated' }));
  assert.equal(c.queue.items.length, 0);
});

test(
  'a Node command that runs no tests cannot authorize an improvement; a valid command can',
  {
    skip: process.platform !== 'win32' || process.env.FOUNDRY_TEST_SANDBOX !== '1',
  },
  async (t) => {
    const c = await fixture(t);
    const r = await c.work(c.sourceA, 1);
    const item = c.forRun(r).find((i) => i.scope === 'project');
    const argv = ['node', '--test', '--test-isolation=none'];
    c.setTarget(c.sourceA, { command: [...argv, '--test-name-pattern=^does_not_exist$', files[1]] });
    await assert.rejects(c.act(item, 'queue'), /baseline|no passing|environment/i);
    assert.equal(c.queue.items.length, 0);
    assert.equal(c.current(item).status, 'draft');
    c.setTarget(c.sourceA, { command: [...argv, files[1]] });
    await c.act(item, 'queue');
    const run = await c.execute(item);
    assert.equal(c.current(item).status, 'eligible', JSON.stringify(c.current(item).blockers));
    assert.deepEqual(run.baseline.results[0].argv, [...argv, files[1]]);
    assert.equal(c.queue.items.length, 0);
  },
);

for (const stage of ['before queue', 'before dispatch', 'before promotion']) {
  test('a different clone at the same path and commit cannot inherit an improvement ' + stage, async (t) => {
    // This test gets a fresh directory per case, never an operator checkout.
    const c = await fixture(t);
    const r = await c.work(c.sourceA, 1);
    const item = c.forRun(r).find((i) => i.scope === 'project');
    assert(item.checkout);
    if (stage !== 'before queue') await c.act(item, 'queue');
    const proof = stage === 'before promotion' ? await c.execute(item) : null;
    await c.replaceA();
    c.open();
    if (stage === 'before queue') {
      await assert.rejects(c.act(item, 'queue'), /checkout|replaced/i);
      const fresh = await c.work(c.sourceA, 1);
      const separate = c.forRun(fresh).find((i) => i.scope === 'project');
      assert.notEqual(item.id, separate.id);
      assert.notEqual(item.checkout, separate.checkout);
      assert.equal(c.current(item).count, 1);
    } else if (stage === 'before dispatch') {
      const { runId } = c.queue.command({ action: 'run', id: c.current(item).task.queuedId });
      await c.engine.active.done;
      const run = c.engine.get(runId);
      assert.equal(run.status, 'failed');
      assert(!run.results.code);
      assert.match(run.results.brief.error, /checkout|replaced/i);
    } else {
      const branch = 'foundry/replaced-checkout';
      await assert.rejects(
        c.act(item, 'promote', { branch, runId: proof.id, patchId: proof.approval.patchId }),
        /checkout|replaced/i,
      );
      assert.equal(git(c.sourceA, 'branch', '--list', branch), '');
    }
    assert.equal(c.queue.items.length, 0);
  });
}
