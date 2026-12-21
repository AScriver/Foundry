import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import {
  routedTemplate,
  byId,
  allNodes,
  validateConfig,
  validateStart,
  defaultConfig,
} from '../shared/blueprint.mjs';
import { FactoryEngine } from '../server/engine.mjs';
import { preflight } from '../server/preflight.mjs';
import { prepareWorkspace } from '../server/workspace.mjs';
import { runUtility } from '../server/nodes.mjs';

async function project(t) {
  const base = await realpath(tmpdir()),
    root = await mkdtemp(join(base, 'foundry-routes-'));
  const source = join(root, 'Python');
  await mkdir(source);
  t.after(async () => {
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Foundry', '-c', 'user.email=test@foundry.invalid', '-c', 'commit.gpgSign=false', ...args],
      { cwd: source, windowsHide: true },
    );
  git('init', '--quiet', '--template=', '--initial-branch=main');
  await writeFile(join(source, 'app.py'), 'def answer(): return 41\n');
  await writeFile(
    join(source, 'test_app.py'),
    'import unittest\nfrom app import answer\nclass Contract(unittest.TestCase):\n    def test_answer(self): self.assertEqual(answer(), 42)\n',
  );
  git('add', '--all');
  git('commit', '--quiet', '-m', 'Test example');
  const factory = routedTemplate();
  factory.source = source;
  for (const node of allNodes(factory).filter((n) => n.type === 'check')) node.checks = ['changes'];
  return { source, root, factory };
}
test('routed starter rejects disguised changes including code renamed to documentation', async (t) => {
  const { factory, root, source } = await project(t);
  const cfg = defaultConfig();
  cfg.factories = [factory];
  validateConfig(cfg);
  validateStart(factory, 'x', 'y', cfg.agents);
  const node = byId(allNodes(factory), 'classify');
  const run = join(root, 'route');
  await mkdir(run);
  const { cwd } = await prepareWorkspace(run, source);
  const branch = async () => (await runUtility({ node, cwd })).branch;
  assert.equal(await branch(), 'no');
  await writeFile(join(cwd, 'GUIDE.md'), '# Docs\n');
  assert.equal(await branch(), 'yes');
  await rename(join(cwd, 'app.py'), join(cwd, 'app.md'));
  assert.equal(await branch(), 'no');
});
for (const docs of [true, false]) {
  test(
    docs
      ? 'documentation bypasses code commands but not review or approval'
      : 'Python mismatch stops before inference; suggested checks run once and reach approval',
    { skip: !docs && process.env.FOUNDRY_TEST_SANDBOX !== '1' },
    async (t) => {
      const { source, root, factory } = await project(t);
      let writes = 0,
        calls = 0;
      const engine = new FactoryEngine(join(root, 'state'), {
        runCodex: async ({ cwd, access }) => {
          calls++;
          if (access === 'workspace-write') {
            writes++;
            await writeFile(
              join(cwd, docs ? 'README.md' : 'app.py'),
              docs ? '# Project\n' : 'def answer(): return 42\n',
            );
          }
          return { text: 'PASS' };
        },
      });
      t.after(async () => {
        if (engine.active) {
          const j = engine.active;
          engine.action(j.r.id, 'stop');
          await j.done;
        }
      });
      const run = () => {
        const cfg = engine.save({ ...engine.config, factories: [factory] });
        engine.start({
          mode: 'live',
          revision: cfg.revision,
          factoryId: factory.id,
          brief: docs ? 'Write README' : 'Fix answer',
          criteria: docs ? 'Document this project' : 'answer() returns 42',
        });
        return engine.active;
      };
      const tests = byId(allNodes(factory), 'tests');
      if (!docs) {
        tests.checks = ['changes', 'syntax', 'tests'];
        const first = run();
        await first.done;
        assert.equal(first.r.status, 'failed');
        assert.equal(calls, 0);
        assert.match(first.r.results.brief.error, /preflight/i);
      }
      const scan = await preflight(factory);
      const fix = scan.updates.find((n) => n.id === 'tests');
      assert.ok(fix?.argv);
      tests.checks = fix.checks;
      tests.argv = fix.argv;
      const job = run(),
        r = job.r;
      const end = Date.now() + 25000;
      while (!r.finished && r.status !== 'waiting' && Date.now() < end) await delay(10);
      assert.equal(r.status, 'waiting', r.events.at(-1).message);
      assert.equal(r.results.classify.branch, docs ? 'yes' : 'no');
      assert.equal(r.results.tests.status, docs ? 'skipped' : 'completed');
      assert.equal(r.results.docsPatch.status, docs ? 'completed' : 'skipped');
      assert.equal(r.results.review.status, 'completed');
      assert.equal(writes, 1);
      assert.equal(calls, 3);
      assert.equal(r.repairs, 0);
      assert.equal(r.gate, 'signoff');
      engine.action(r.id, 'approve', r.gate, 'Reviewed fixture.', 1);
      await job.done;
      assert.equal(r.status, 'completed');
      assert.ok(r.approval.patchId);
      assert.match(await readFile(join(source, 'app.py'), 'utf8'), /41/);
    },
  );
}
