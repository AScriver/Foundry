import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { preflight } from '../server/preflight.mjs';
import { routedTemplate, allNodes, byId } from '../shared/blueprint.mjs';

const fixture = (dir) => [
  "import test from 'node:test';",
  "import { mkdtempSync, rmSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "import { tmpdir } from 'node:os';",
  "test('temporary fixture', () => {",
  "  const root = mkdtempSync(join(" + dir + ", '.fixture-'));",
  "  rmSync(root, { recursive: true, force: true });",
  "});",
  '',
].join('\n');

// Real Git, preflight, routing, Codex read-only sandbox and decision gate.
// Only Codex model responses are replaced; no inference calls.
for (const fixes of [true, false]) {
  test('new Node fixture in a read-only project: ' + (fixes ? 'recover without approval bypass' : 'stop on recurrence'), {
    skip: process.env.FOUNDRY_TEST_SANDBOX !== '1' || process.platform !== 'win32',
  }, async (t) => {
    const base = await realpath(tmpdir());
    const root = await mkdtemp(join(base, 'foundry-fixture-repair-'));
    const source = join(root, 'source');
    await mkdir(join(source, 'test'), { recursive: true });
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Foundry', '-c',
      'user.email=test@foundry.invalid', '-c', 'commit.gpgSign=false', ...args], {
      cwd: source, windowsHide: true, encoding: 'utf8',
    }).trim();
    let writes = 0;
    const engine = new FactoryEngine(join(root, 'state'), {
      installation: source,
      runCodex: async ({ cwd, access, prompt }) => {
        if (access === 'workspace-write') {
          writes++;
          if (writes > 1) assert.match(prompt, /tmpdir/);
          await writeFile(join(cwd, 'test', 'example.test.mjs'),
            fixture(fixes && writes > 1 ? 'tmpdir()' : 'process.cwd()'));
        }
        return { text: 'PASS', usage: { input_tokens: 16, output_tokens: 4, cached_input_tokens: 2 } };
      },
    });
    t.after(async () => {
      if (engine.active) {
        const job = engine.active;
        engine.action(job.r.id, 'stop');
        await job.done;
      }
      assert.equal(dirname(root), base);
      assert.equal(await realpath(root), root);
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    });
    git('init', '--quiet', '--template=', '--initial-branch=main');
    await writeFile(join(source, 'test', 'original.test.mjs'), fixture('tmpdir()'));
    git('add', '--all');
    git('commit', '--quiet', '-m', 'Clean original fixture');
    const factory = routedTemplate();
    factory.source = join(root, 'external');
    git('worktree', 'add', '--quiet', '--detach', factory.source, 'HEAD');
    factory.ref = 'main';
    factory.fullVerification = true;
    factory.tokenBudget = 5000;
    factory.reviewReserve = 500;
    factory.maxRepairs = 2;
    const tests = byId(allNodes(factory), 'tests');
    tests.checks = ['changes', 'syntax', 'command'];
    tests.argv = ['node', '--test', 'test/*.test.mjs'];
    byId(allNodes(factory), 'docsPatch').checks = ['changes'];
    const cfg = engine.save({ ...engine.config, factories: [factory] });
    const scan = await preflight(factory, { installation: source, baseline: true });
    assert.equal(scan.baseline.status, 'passed', JSON.stringify(scan.errors));
    const r = engine.start({ factoryId: factory.id, revision: cfg.revision,
      mode: 'live', sourceRevision: scan.revision, baseline: scan.baseline,
      brief: 'Add one new test fixture', criteria: 'Preserve the existing suite.' });
    const job = engine.active;
    const end = Date.now() + 45000;
    while (!r.finished && r.status !== 'waiting' && Date.now() < end) await delay(25);
    assert.equal(writes, 2);
    assert.equal(r.repairs, 1);
    assert.equal(r.retryCount, 0);
    assert.equal(r.budgetLimit, factory.tokenBudget);
    assert.match(r.feedback[0].message, /tmpdir/);
    assert.equal(r.results.tests.attempt, 2);
    assert.equal(r.results.tests.previous.status, 'failed');
    assert.equal(r.results.tests.previous.failureClass, 'regression');
    assert.equal(r.results.tests.previous.fixtureRepair, true);
    assert.match(r.results.tests.previous.error, /EPERM: .*mkdtemp/);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(await readFile(join(source, 'test', 'original.test.mjs'), 'utf8'), fixture('tmpdir()'));
    if (!fixes) {
      assert.equal(r.status, 'failed');
      assert.equal(r.results.tests.failureClass, 'environment');
      assert.equal(r.results.tests.repairable, false);
      assert(!r.results.review);
      assert(!r.approval);
      return;
    }
    assert.equal(r.results.tests.status, 'completed');
    assert.equal(r.results.review.status, 'completed');
    assert.equal(r.results.review.attempt, 1);
    assert.equal(r.status, 'waiting');
    assert.equal(r.gate, 'signoff');
    assert(!r.approval && !r.results.handoff);
    assert.throws(() => engine.action(r.id, 'approve', r.gate, 'No verification yet', 1), /verification/);
    engine.action(r.id, 'reject', r.gate, 'Test stops before executing project code on host.', 1);
    await job.done;
    assert.equal(r.status, 'rejected');
    assert(!r.approval && !r.results.handoff);
  });
}
