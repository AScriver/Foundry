import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { FactoryEngine } from '../server/engine.mjs';
import { Delivery, githubRepo, newBranchPush, readIssue } from '../server/delivery.mjs';
import { createPatch, prepareWorkspace } from '../server/workspace.mjs';
import { allNodes, defaultConfig } from '../shared/blueprint.mjs';

const execute = promisify(execFile);

// All Git work is inside fresh test-owned directories. Only inspect and
// branch actions are exercised here. Issue reads use an injected fake.
async function fixture(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(path.join(temp, 'foundry-delivery-'));
  t.after(async () => {
    const dir = await realpath(root);
    assert.equal(dir, root);
    assert.equal(path.dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = path.join(root, 'my local repository');
  await mkdir(source);
  const git = async (...args) => {
    const { stdout } = await execute(
      'git',
      [
        '-c',
        'user.email=test@foundry.invalid',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: source, windowsHide: true },
    );
    return stdout.trim();
  };
  await git('init', '--quiet', '--template=', '--initial-branch=main');
  await git('config', 'core.autocrlf', 'false');
  await writeFile(path.join(source, 'same.txt'), 'base\n');
  await writeFile(path.join(source, 'old.txt'), 'old\n');
  await git('add', '--all');
  await git('commit', '-m', 'Original revision');
  // The developer is editing the same files that the agent will change.
  await writeFile(path.join(source, 'same.txt'), 'local staged\n');
  await git('add', 'same.txt');
  await writeFile(path.join(source, 'same.txt'), 'local unstaged\n');
  await writeFile(path.join(source, 'old.txt'), 'also changed locally\n');
  await writeFile(path.join(source, 'new.bin'), 'mine, not tracked\n');

  const id = randomUUID();
  const dir = path.join(root, 'runs', id);
  const { cwd, revision } = await prepareWorkspace(dir, source);
  await writeFile(path.join(cwd, 'same.txt'), 'approved implementation\n');
  await rm(path.join(cwd, 'old.txt'));
  await writeFile(path.join(cwd, 'new.bin'), Buffer.from([0, 1, 2, 250]));
  const patch = await createPatch(cwd);
  const patchId = createHash('sha256').update(patch).digest('hex');
  const {
    agents,
    factories: [factory],
  } = defaultConfig();
  factory.source = source;
  const decision = { action: 'approve', nodeId: 'signoff', attempt: 1 };
  const results = Object.fromEntries(
    allNodes(factory).map((node) => [node.id, { status: 'completed', attempt: 1 }]),
  );
  Object.assign(results.signoff, { patchId, decision });
  results.handoff.patchId = patchId;
  const run = {
    id,
    mode: 'live',
    status: 'completed',
    factory,
    agents,
    results,
    sourceRevision: revision,
    workspace: cwd,
    decisions: [decision],
    approval: { ...decision, patchId },
  };
  const engine = {
    root,
    get(key) {
      assert.equal(key, id);
      return run;
    },
    artifact(key, kind) {
      assert.equal(key, id);
      assert.equal(kind, 'patch');
      return { data: patch };
    },
  };
  const delivery = new Delivery(engine);
  const request = {
    id,
    action: 'branch',
    branch: 'foundry/reviewed-change',
    title: 'A reviewed local change',
    patchId,
  };
  const inspect = () => delivery.perform({ id, action: 'inspect' });
  async function developerState() {
    return {
      head: await git('rev-parse', 'HEAD'),
      branch: await git('branch', '--show-current'),
      staged: await git('diff', '--cached', '--binary'),
      unstaged: await git('diff', '--binary'),
      status: await git('status', '--porcelain'),
      untracked: await readFile(path.join(source, 'new.bin'), 'utf8'),
    };
  }
  return { engine, delivery, request, run, git, dir, inspect, developerState };
}

test('a completed engine gate authorizes exactly its own artifact after restart', async (t) => {
  const { engine: fixtureEngine, run: fixtureRun } = await fixture(t);
  const data = path.join(fixtureEngine.root, 'engine');
  const services = {
    runCodex: async ({ cwd, access }) => {
      if (access === 'workspace-write') await writeFile(path.join(cwd, 'same.txt'), 'simulated writer\n');
      return { text: 'PASS' };
    },
  };
  const engine = new FactoryEngine(data, services);
  const config = structuredClone(engine.config);
  const factory = config.factories[0];
  factory.source = fixtureRun.factory.source;
  allNodes(factory).find((n) => n.type === 'check').checks = ['changes'];
  engine.save(config);
  const run = engine.start({
    factoryId: factory.id,
    revision: engine.config.revision,
    mode: 'live',
    brief: 'Make a small test edit',
    criteria: 'A nonempty patch',
  });
  const job = engine.active;
  const until = Date.now() + 10000;
  while (!run.finished && run.status !== 'waiting' && Date.now() < until) await pause(10);
  if (!run.finished && run.status !== 'waiting') engine.action(run.id, 'stop');
  if (run.status === 'waiting')
    engine.action(run.id, 'approve', run.gate, 'Reviewed', run.results[run.gate].attempt);
  await job.done;
  assert.equal(run.status, 'completed', JSON.stringify(run.events.slice(-4)));
  const reopened = new FactoryEngine(data, services);
  const inspected = await new Delivery(reopened).perform({ id: run.id, action: 'inspect' });
  assert.equal(inspected.patchId, run.approval.patchId);
});

test('local delivery creates exactly the reviewed Git tree without disturbing a dirty index or working tree', async (t) => {
  const { engine, delivery, request, git, dir, inspect, developerState } = await fixture(t);
  const before = await developerState();
  assert.match(before.staged, /local staged/);
  assert.match(before.unstaged, /local unstaged/);
  const info = await inspect();
  assert.equal(info.patchId, request.patchId);
  assert.equal(info.base, 'main');
  assert.equal(info.repository, null);
  assert.deepEqual(info.receipt, {});
  const receipt = await delivery.perform(request);
  assert.equal(receipt.branch, request.branch);
  assert.equal(receipt.patchId, request.patchId);
  assert.equal(receipt.commit, await git('rev-parse', request.branch));
  assert.equal(await git('rev-parse', receipt.commit + '^'), before.head);
  assert.equal(await git('show', '-s', '--format=%s', receipt.commit), request.title);
  assert.equal(await git('show', receipt.commit + ':same.txt'), 'approved implementation');
  assert.equal(await git('ls-tree', '--name-only', receipt.commit), 'new.bin\nsame.txt');
  assert.equal(
    await git('rev-parse', receipt.commit + ':new.bin'),
    await git('hash-object', path.join(dir, 'workspace', 'new.bin')),
  );
  assert.deepEqual(await developerState(), before);
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name.startsWith('delivery-')),
    [],
  );
  const restarted = new Delivery(engine);
  assert.deepEqual((await restarted.perform({ id: request.id, action: 'inspect' })).receipt, receipt);
  await assert.rejects(restarted.perform({ ...request, branch: 'foundry/replay' }), /already created/);
  assert.equal(await git('branch', '--list', 'foundry/*'), request.branch);
});

test('restart reconciles a created ref after interruption before the final receipt', async t => {
  const { engine, delivery, request, git } = await fixture(t);
  const save = delivery.saveReceipt.bind(delivery);
  delivery.saveReceipt = (id, receipt) => {
    if (receipt.commit) throw Error('simulated interruption');
    save(id, receipt);
  };
  await assert.rejects(delivery.perform(request), /simulated interruption/);
  const { pending } = delivery.receipt(request.id);
  assert.equal(pending.commit, await git('rev-parse', 'refs/heads/' + request.branch));
  assert.equal(pending.patchId, request.patchId);
  const restarted = new Delivery(engine);
  engine.history = [{ id: request.id }];
  await restarted.recoverPending();
  assert.deepEqual(restarted.receipt(request.id), pending);
  await assert.rejects(restarted.perform({ ...request, branch: 'foundry/duplicate' }), /already created/);
  assert.equal(await git('branch', '--list', 'foundry/*'), request.branch);
});

test('restart preserves the intent and blocks replay when the branch moved', async t => {
  const { engine, delivery, request, git, run } = await fixture(t);
  engine.history = [{ id: request.id }];
  const pending = await delivery.perform(request);
  delivery.saveReceipt(request.id, { pending });
  await git('update-ref', 'refs/heads/' + request.branch, run.sourceRevision, pending.commit);

  const restarted = new Delivery(engine);
  const log = t.mock.method(console, 'error', () => {});
  await restarted.recoverPending();
  assert.match(log.mock.calls[0].arguments[0], /differs from the pending delivery/);
  assert.deepEqual(restarted.receipt(request.id), { pending });
  await assert.rejects(restarted.perform({ ...request, branch: 'foundry/replay' }), /awaiting reconciliation/);
  assert.equal(await git('rev-parse', request.branch), run.sourceRevision);
  assert.equal(await git('branch', '--list', 'foundry/*'), request.branch);
});

test('restart without a created ref permits retry but never creates a branch itself', async t => {
  const { engine, delivery, request, git, run } = await fixture(t);
  engine.history = [{ id: request.id }];
  delivery.saveReceipt(request.id, { pending: { branch: request.branch, commit: run.sourceRevision, patchId: request.patchId } });
  const restarted = new Delivery(engine);
  await restarted.recoverPending();
  assert.deepEqual(restarted.receipt(request.id), {});
  assert.equal(await git('branch', '--list', 'foundry/*'), '');
  assert.equal((await restarted.perform(request)).branch, request.branch);
});

test('delivery rejects an unapproved run, stale patch, invalid branch, altered scratch files and changed base', async (t) => {
  const { delivery, request, run, inspect, git } = await fixture(t);
  for (const [key, value] of [
    ['mode', 'preview'],
    ['status', 'rejected'],
  ]) {
    const original = run[key];
    run[key] = value;
    await assert.rejects(inspect(), /completed live/);
    run[key] = original;
  }
  run.results.signoff.status = 'skipped';
  await assert.rejects(inspect(), /approve/);
  run.results.signoff.status = 'completed';
  const original = run.factory.layers;
  run.factory.layers = [original[0], original[4], original[2], original[5]];
  await assert.rejects(inspect(), /after the last writer/);
  run.factory.layers = original;
  const approval = run.approval;
  run.approval = { ...approval, patchId: 'stale' };
  await assert.rejects(inspect(), /reviewed patch|fingerprint/);
  for (const invalid of [{ action: 'reject' }, { nodeId: 'not-the-final-gate' }, { attempt: 2 }]) {
    run.approval = { ...approval, ...invalid };
    await assert.rejects(inspect(), /final gate and attempt/);
  }
  run.approval = approval;
  run.results.signoff.decision.action = 'revise';
  await assert.rejects(inspect(), /final gate and attempt/);
  run.results.signoff.decision.action = 'approve';
  run.results.signoff.patchId = 'wrong artifact';
  await assert.rejects(inspect(), /final gate and attempt/);
  run.results.signoff.patchId = request.patchId;
  await assert.rejects(delivery.perform({ ...request, patchId: 'stale' }), /Patch changed/);
  for (const branch of ['main', 'foundry/', 'foundry/a..b', 'foundry/.hidden', 'foundry/test.lock', '--all'])
    await assert.rejects(delivery.perform({ ...request, branch }), /branch|namespace/);
  await writeFile(path.join(run.workspace, 'same.txt'), 'unreviewed changes\n');
  await assert.rejects(delivery.perform(request), /no longer matches/);
  await git('commit', '-m', 'Developer advances the selected branch');
  await assert.rejects(delivery.perform(request), /source moved/);
  assert.equal(await git('branch', '--list', 'foundry/*'), '');
  assert.equal(delivery.busy.size, 0);
});

test('only real branch names become PR base suggestions for pinned revisions', async (t) => {
  const { git, run, inspect } = await fixture(t);
  await git('branch', 'release/next');
  await git('tag', 'v1');
  for (const [ref, expected] of [
    ['HEAD', 'main'],
    ['v1', 'main'],
    ['refs/tags/v1', 'main'],
    [run.sourceRevision, 'main'],
    ['release/next', 'release/next'],
    ['refs/heads/release/next', 'release/next'],
  ]) {
    run.factory.ref = ref;
    assert.equal((await inspect()).base, expected);
  }
  await git('update-ref', 'refs/remotes/origin/trunk', run.sourceRevision);
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  run.factory.ref = 'v1';
  assert.equal((await inspect()).base, 'trunk');
});

test('remote creation plan leases a nonexistent exact ref, never an unconditional update', () => {
  const commit = '1'.repeat(40);
  const branch = 'foundry/local-review';
  const ref = 'refs/heads/' + branch;
  assert.deepEqual(newBranchPush(commit, branch), [
    'push',
    '--no-follow-tags',
    '--force-with-lease=' + ref + ':',
    'origin',
    commit + ':' + ref,
  ]);
  assert.throws(() => newBranchPush(commit, 'main'), /namespace/);
  assert.throws(() => newBranchPush('HEAD', branch), /commit/);
});

test('branch creation is create-only and serializes requests for a single run', async (t) => {
  const { delivery, git, request, inspect, developerState } = await fixture(t);
  await git('branch', request.branch);
  const before = await developerState();
  const inspectOne = inspect();
  await assert.rejects(inspect(), /in progress/);
  await inspectOne;
  await assert.rejects(delivery.perform(request), /exists|lock ref|already/i);
  assert.equal(await git('rev-parse', request.branch), before.head);
  assert.deepEqual((await inspect()).receipt, {});
  assert.deepEqual(await developerState(), before);
});

test('destination inspection requires matching GitHub origins without making a network request', async (t) => {
  const { git, inspect } = await fixture(t);
  await git('remote', 'add', 'origin', 'git@github.com:example/demo.git');
  assert.equal((await inspect()).repository, 'example/demo');
  await git('remote', 'set-url', '--push', 'origin', 'https://github.com/example/other.git');
  assert.equal((await inspect()).repository, null);
  assert.equal(githubRepo('ssh://git@github.com/example/demo.git'), 'example/demo');
  for (const url of [
    'https://github.com.example.org/org/project',
    'https://example.org/org/project',
    'https://github.com/a/../b',
  ])
    assert.throws(() => githubRepo(url), /GitHub/);
});

test('issue intake parses a bounded brief and rejects nonissue URLs before calling the mock', async () => {
  const url = 'https://github.com/example/project/issues/14';
  const calls = [];
  const mock = async (_, args) => {
    calls.push(args);
    return JSON.stringify({
      title: 'A new task',
      body: 'Acceptance criteria\n' + 'x'.repeat(15000),
      number: 14,
      url,
    });
  };
  for (const bad of [
    url + '?query=1',
    url.replace('issues', 'pull'),
    url.replace('14', '0'),
    url.replace('github.com', 'github.com.example.org'),
  ])
    await assert.rejects(readIssue(bad, mock), /issue URL/);
  assert.equal(calls.length, 0);
  const issue = await readIssue(url, mock);
  assert.equal(issue.url, url);
  assert.match(issue.brief, /^A new task\n\nAcceptance criteria/);
  assert.equal(issue.brief.length, 12000);
  assert.deepEqual(calls, [
    ['issue', 'view', '14', '-R', 'example/project', '--json', 'title,body,number,url'],
  ]);
  const empty = await readIssue(url, async () =>
    JSON.stringify({ title: 'Title only', body: null, number: 14, url }),
  );
  assert.equal(empty.brief, 'Title only');
});
