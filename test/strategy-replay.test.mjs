import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { allNodes, byId, routedTemplate } from '../shared/blueprint.mjs';

// Script only inference. Real Git patches change on every write and the Node
// suite stays green and grows, despite two distinct reviewer counterexamples.
async function replay(t, { direct, changeRoute, earlyGate, tightBudget } = {}) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'foundry-strategy-'));
  const factory = routedTemplate();
  factory.tokenBudget = tightBudget ? 105000 : 500000;
  factory.reviewReserve = 50000;
  if (direct) factory.repairMode = 'direct';
  const nodes = allNodes(factory);
  if (earlyGate) {
    const gate = { ...byId(nodes, 'signoff'), id: 'draftGate', name: 'Inspect draft' };
    factory.layers.splice(3, 0, { id: 'draftCheck', name: 'Draft check', nodes: [gate] });
    factory.edges.find(edge => edge.from === 'code').to = gate.id;
    factory.edges.push({ from: gate.id, to: 'classify', when: 'success' });
  }
  if (changeRoute) {
    // Code normally gets a review; documentation normally goes straight to
    // approval. Switching branches must not erase the pending REVISE.
    byId(nodes, 'docsPatch').checks = ['changes'];
    byId(nodes, 'signoff').join = 'any';
    const reviewer = byId(nodes, 'review');
    reviewer.contextIds = reviewer.contextIds.filter(id => id !== 'docsPatch');
    factory.edges.find(edge => edge.from === 'docsPatch').to = 'signoff';
  }
  const calls = { architect: [], builder: [], audit: [] };
  let source, suite;
  const engine = new FactoryEngine(root, {
    runCodex: async ({ model, access, prompt, cwd }) => {
      const attempt = calls[model].push(prompt);
      assert.equal(access, model === 'builder' ? 'workspace-write' : 'read-only');
      let text;
      if (model === 'architect') text = attempt === 1 ? 'Initial approach.' : 'Try a BoundaryMatrix.';
      if (model === 'builder') {
        const file = join(cwd, 'shipping.mjs'), tests = join(cwd, 'shipping.test.mjs');
        source ??= await readFile(file, 'utf8');
        suite ??= await readFile(tests, 'utf8');
        if (changeRoute && attempt === 3) {
          await writeFile(file, source);
          await writeFile(tests, suite);
          await writeFile(join(cwd, 'README.md'), 'Documentation instead of a fix.\n');
        } else {
          await writeFile(file, source.replace('return express ? 1500 : 500;',
            'return express ? 1500 : subtotalCents >= 5000 ? 0 : 500;'));
          const cases = [
            "test('threshold', () => assert.equal(shippingCents(5000), 0));",
            "test('below', () => assert.equal(shippingCents(4999), 500));",
            "test('express', () => assert.equal(shippingCents(5000, true), 1500));",
          ];
          await writeFile(tests, suite + '\n' + cases.slice(0, attempt).join('\n') + '\n');
        }
        text = 'Changed the implementation and coverage.';
      }
      if (model === 'audit') text = [
        'NearMissX: show the price just below the threshold.\nREVISE',
        'ExpressY: cover express at the cutoff.\nREVISE',
        'PASS',
      ][attempt - 1];
      const compact = tightBudget && model === 'builder' && attempt === 3;
      return { text, usage: { input_tokens: compact ? 2000 : 8000, output_tokens: 2000 } };
    },
  });
  t.after(async () => {
    const job = engine.active;
    if (job) {
      engine.action(job.r.id, 'stop');
      await job.done;
    }
    assert.equal(dirname(root), base);
    assert.equal(await realpath(root), root);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const agents = engine.config.agents.map(agent => ({ ...agent, model: agent.id }));
  const { revision } = engine.save({ ...engine.config, agents, factories: [factory] });
  const { brief, criteria } = byId(nodes, 'brief');
  const run = engine.start({ factoryId: factory.id, revision, mode: 'live', brief, criteria, sourceRevision: 'starter-v1' });
  const done = engine.active.done;
  const settle = async () => {
    const end = Date.now() + 30000;
    while (run.status === 'running' && Date.now() < end) await delay(15);
    assert.notEqual(run.status, 'running', 'Timed out waiting for a decision or stop.');
  };
  await settle();
  return { engine, calls, run, done, settle };
}

test('new rejection on a greener patch triggers fresh planning and review before handoff', async t => {
  const { engine, calls, run, done, settle } = await replay(t, { earlyGate: true });
  const patches = new Set();
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(run.gate, 'draftGate', run.events.at(-1)?.message);
    assert.equal(run.approval, undefined, 'a new draft cannot inherit the last decision');
    patches.add(run.checkpoint);
    assert.equal(run.results.draftGate.attempt, attempt);
    await engine.action(run.id, 'approve', run.gate, 'Inspect this draft only.', attempt);
    await settle();
  }
  assert.equal(patches.size, 3);
  assert.equal(run.gate, 'signoff', run.events.at(-1)?.message);
  assert.equal(run.repairs, 2);
  assert.equal(calls.architect.length, 2);
  assert.equal(calls.builder.length, 3);
  assert.equal(calls.audit.length, 3);
  for (const prompt of [calls.architect[1], calls.builder[2]]) {
    assert.match(prompt, /NearMissX/);
    assert.match(prompt, /ExpressY/);
  }
  assert.match(calls.builder[2], /BoundaryMatrix/);
  assert.equal(run.feedback[1].strategy.kind, 'replan');
  assert.equal(run.feedback[1].strategy.plannerId, 'planJob');
  const checks = run.results.tests;
  const counts = [checks.previous.previous, checks.previous, checks].map(step => step.testCounts.tests);
  assert.ok(counts[0] > 0 && counts[0] < counts[1] && counts[1] < counts[2]);
  assert.equal(run.results.review.verdict, 'PASS');
  assert.throws(() => engine.artifact(run.id, 'report'));
  assert.equal(run.results.handoff, undefined);
  await engine.action(run.id, 'approve', run.gate, 'Final patch reviewed.', 1);
  await done;
  assert.equal(run.status, 'completed');
  const report = JSON.parse(engine.artifact(run.id, 'report').data);
  assert.equal(report.patchId, run.approval.patchId);
  assert.equal(run.approval.nodeId, 'signoff');
  assert.equal(report.tokensUsed, 80000);
  const saved = engine.get(run.id);
  assert.equal(saved.tokensUsed, report.tokensUsed);
  assert.equal(saved.feedback[1].strategy.kind, 'replan');
});

test('direct repairs preserve the original plan, retry limits and reviewer', async t => {
  const { engine, calls, run, done } = await replay(t, { direct: true });
  assert.equal(run.gate, 'signoff', run.events.at(-1)?.message);
  assert.equal(run.repairs, 2);
  assert.equal(calls.architect.length, 1);
  assert.equal(calls.builder.length, 3);
  assert.equal(calls.audit.length, 3);
  assert.equal(run.tokensUsed, 70000);
  await engine.action(run.id, 'reject', run.gate, 'Control run.', 1);
  await done;
  assert.equal(run.status, 'rejected');
});

test('a tight budget changes tactics in the writer without consuming the review reserve', async t => {
  const { engine, calls, run, done } = await replay(t, { tightBudget: true });
  assert.equal(run.gate, 'signoff', run.events.at(-1)?.message);
  const strategy = run.feedback[1].strategy;
  // Five calls at 10k each leave 5k for this edit, plus a protected 50k for review.
  assert.equal(strategy.available, 5000);
  assert.equal(strategy.priorCost, 10000);
  assert.equal(strategy.compact, true);
  assert.equal(strategy.kind, 'redesign');
  assert.equal(calls.architect.length, 1);
  assert.equal(calls.builder.length, 3);
  assert.match(calls.builder[2], /NearMissX/);
  assert.match(calls.builder[2], /ExpressY/);
  assert.equal(calls.audit.length, 3);
  assert.equal(run.results.review.verdict, 'PASS');
  assert.equal(run.tokensUsed, 64000);
  assert.equal(run.tokensRemaining, 41000);
  await engine.action(run.id, 'reject', run.gate, 'Budget control.', 1);
  await done;
});

test('switching to a documentation-only patch cannot bypass the reviewer who requested changes', async t => {
  const { engine, calls, run, done } = await replay(t, { changeRoute: true });
  assert.equal(run.results.classify.branch, 'yes');
  assert.equal(run.results.docsPatch.status, 'completed');
  assert.equal(calls.audit.length, 2);
  assert.equal(run.status, 'failed', 'without fresh review the gate must be blocked');
  await done;
  assert.equal(run.results.review.status, 'skipped');
  assert.equal(run.results.signoff.status, 'failed');
  assert.equal(run.approval, undefined);
  assert.throws(() => engine.artifact(run.id, 'report'));
});
