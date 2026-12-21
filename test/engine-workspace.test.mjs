import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, appendFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';

// Only inference is replaced. Use the real bundled project, Git snapshot,
// preflight, four test tools, gate, on-disk checkpoint and delivery report.
async function setup(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'foundry-retry-'));
  let writes = 0;
  let engine;
  const open = () =>
    (engine = new FactoryEngine(root, {
      runCodex: async ({ cwd, access, prompt }) => {
        if (access === 'workspace-write') {
          const file = join(cwd, 'shipping.mjs');
          const original = await readFile(file, 'utf8');
          writes++;
          if (writes === 1)
            await writeFile(
              file,
              original.replace(
                'return express ? 1500 : 500;',
                'return express ? 1500 : subtotalCents >= 5000 ? 0 : 500;',
              ),
            );
          else {
            assert.match(prompt, /document the threshold/);
            await writeFile(file, '// Free standard shipping begins at 5000 cents.\n' + original);
          }
        }
        return { text: 'PASS', usage: { input_tokens: 45, output_tokens: 10 } };
      },
    }));
  t.after(async () => {
    if (engine?.active) {
      const job = engine.active;
      engine.action(job.r.id, 'stop');
      await job.done;
    }
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const current = open();
  const factory = current.config.factories[0],
    input = factory.layers[0].nodes[0];
  const r = current.start({
    mode: 'live',
    brief: input.brief,
    criteria: input.criteria,
    revision: current.config.revision,
    factoryId: factory.id,
    sourceRevision: 'starter-v1',
  });
  return { open, engine: current, r, writes: () => writes };
}
async function gate(run) {
  const limit = Date.now() + 12000;
  while (run.status === 'running' && Date.now() < limit) await delay(10);
  assert.equal(run.status, 'waiting', JSON.stringify(run.events.slice(-3)));
}

test('a real snapshot is verified again after requested changes, preserved on rejection and approved on retry', async (t) => {
  const { engine, open, r, writes } = await setup(t);
  await gate(r);
  assert.equal(r.preflight.ok, true);
  assert.match(r.results.tests.text, /Shipping scenarios passed/);
  const first = r.results.signoff.patchId;
  engine.action(r.id, 'revise', r.gate, 'Please document the threshold.', 1);
  await gate(r);
  assert.notEqual(first, r.results.signoff.patchId);
  assert.equal(r.results.tests.attempt, 2);
  const done = engine.active.done;
  engine.action(r.id, 'reject', r.gate, 'Reconsider later.', 2);
  await done;
  const restored = open(),
    resumed = restored.retry(r.id);
  await gate(resumed);
  assert.equal(resumed.workspace, r.workspace);
  assert.equal(writes(), 2);
  const delivered = restored.active.done;
  restored.action(resumed.id, 'approve', resumed.gate, 'Reviewed the corrected diff.', 3);
  await delivered;
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.approval.patchId, resumed.results.signoff.patchId);
  const report = JSON.parse(restored.artifact(r.id, 'report').data);
  assert.equal(report.patchId, resumed.approval.patchId);
  assert.equal(report.steps.find((n) => n.nodeId === 'tests').attempt, 2);
  assert.match(restored.artifact(r.id, 'patch').data, /Free standard shipping begins/);
  assert.doesNotMatch(
    await readFile(new URL('../example/shipping.mjs', import.meta.url), 'utf8'),
    /Free standard shipping begins/,
  );
});

test('external changes to a preserved workspace invalidate the checkpoint before retrying', async (t) => {
  const { engine, open, r, writes } = await setup(t);
  await gate(r);
  const done = engine.active.done;
  engine.action(r.id, 'reject', r.gate, 'Waiting for feedback.', 1);
  await done;
  await appendFile(join(r.workspace, 'shipping.mjs'), '// Other local edit\n');
  const restored = open(),
    resumed = restored.retry(r.id);
  await restored.active.done;
  assert.equal(resumed.status, 'failed');
  assert.match(resumed.events.at(-1).message, /changed since the checkpoint/);
  assert.equal(writes(), 1);
  assert.throws(() => restored.artifact(r.id, 'report'));
});
