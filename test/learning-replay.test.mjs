import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoryEngine } from '../server/engine.mjs';
import { allNodes, byId, routedTemplate } from '../shared/blueprint.mjs';

// Script inference only. The writer addresses one example at a time until it
// receives a new plan. Review inspects the actual suite, not the round number.
function workers(marker, cents) {
  const calls = { architect: [], builder: [], audit: [] };
  const matrix = 'Boundary matrix ' + marker;
  const runCodex = async ({ model, prompt, cwd }) => {
    const attempt = calls[model].push(prompt);
    const tests = join(cwd, 'shipping.test.mjs');
    let text;
    if (model === 'architect') text = attempt === 1 ? 'Implement free shipping.' : matrix;
    if (model === 'builder') {
      if (attempt === 1) {
        const file = join(cwd, 'shipping.mjs');
        const source = await readFile(file, 'utf8');
        await writeFile(file, source.replace('return express ? 1500 : 500;',
          'return express ? 1500 : subtotalCents >= 5000 ? 0 : 500;'));
        await appendFile(tests, "\ntest('threshold', () => assert.equal(shippingCents(5000), 0));\n");
      } else {
        if (attempt === 2)
          await appendFile(tests, "test('below', () => assert.equal(shippingCents(4999), 500));\n");
        if (prompt.includes(matrix))
          await appendFile(tests, "test('express', () => assert.equal(shippingCents(" + cents + ", true), 1500));\n");
      }
      text = 'Updated shipping coverage.';
    }
    if (model === 'audit') {
      const suite = await readFile(tests, 'utf8');
      text = !suite.includes('shippingCents(4999)') ? marker + ': missing below-threshold case.\nREVISE'
        : !suite.includes('shippingCents(' + cents + ', true)') ? marker + ': missing express case.\nREVISE'
        : 'PASS';
    }
    return { text, usage: { input_tokens: 8000, output_tokens: 2000 } };
  };
  return { calls, runCodex };
}

test('two approved recoveries teach a fresh run to replan sooner without replaying old instructions', async t => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'foundry-learning-'));
  let team;
  const reopen = () => new FactoryEngine(root, { runCodex: request => team.runCodex(request) });
  let engine = reopen();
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
  const factory = { ...routedTemplate(), tokenBudget: 500000, reviewReserve: 50000 };
  const agents = engine.config.agents.map(agent => ({ ...agent, model: agent.id }));
  const { revision } = engine.save({ ...engine.config, agents, factories: [factory] });
  const { brief, criteria } = byId(allNodes(factory), 'brief');
  const previous = [];
  for (const cents of [6000, 7000, 8000]) {
    const learned = previous.length === 2;
    if (learned) engine = reopen(); // Rebuild from persisted run evidence, not in-process state.
    const marker = 'PrivateBrief' + cents;
    team = workers(marker, cents);
    const run = engine.start({
      factoryId: factory.id, revision, mode: 'live', sourceRevision: 'starter-v1',
      brief: brief + ' ' + marker + ': cover express shipping at ' + cents + ' cents.', criteria,
    });
    const { done } = engine.active;
    const end = Date.now() + 30000;
    while (run.status === 'running' && Date.now() < end) await delay(15);
    assert.equal(run.status, 'waiting', run.events.at(-1)?.message);
    assert.equal(run.gate, 'signoff');
    assert.equal(run.approval, undefined);
    assert.throws(() => engine.artifact(run.id, 'report'));
    assert.equal(run.results.review.verdict, 'PASS');
    const last = run.results.tests;
    const first = learned ? last.previous : last.previous.previous;
    assert.ok(first.testCounts.tests > 0);
    assert.equal(last.testCounts.tests, first.testCounts.tests + 2);
    assert.equal(run.repairMemory.runs, previous.length);
    const kinds = run.feedback.map(entry => entry.strategy.kind);
    assert.deepEqual(kinds, learned ? ['replan'] : ['targeted', 'replan']);
    assert.equal(team.calls.architect.length, 2);
    assert.equal(team.calls.builder.length, learned ? 2 : 3);
    assert.equal(team.calls.audit.length, team.calls.builder.length);
    assert.ok(team.calls.architect[1].includes(marker + ': missing below-threshold case.'));
    for (const old of previous) {
      for (const prompt of Object.values(team.calls).flat()) assert.ok(!prompt.includes(old.marker));
      assert.ok(!JSON.stringify(run.repairMemory).includes(old.marker));
    }
    if (learned) {
      const group = run.repairMemory.groups.find(g => g.writerId === 'code' && g.fromId === 'review');
      assert.equal(group.preferred, 'replan');
      assert.equal(group.tactics.find(tactic => tactic.kind === 'targeted').misses, 2);
      assert.equal(group.tactics.find(tactic => tactic.kind === 'replan').wins, 2);
      assert.deepEqual(new Set(group.evidence.map(item => item.id)), new Set(previous.map(item => item.id)));
      assert.equal(run.feedback[0].strategy.learning.applied, true);
    }
    await engine.action(run.id, 'approve', run.gate, 'Checked the actual test cases.', 1);
    await done;
    assert.equal(run.status, 'completed');
    const report = JSON.parse(engine.artifact(run.id, 'report').data);
    assert.equal(report.patchId, run.approval.patchId);
    assert.equal(report.tokensUsed, learned ? 60000 : 80000);
    if (learned) assert.equal(report.recovery[0].strategy.learning.applied, true);
    previous.push({ id: run.id, marker });
  }
});
