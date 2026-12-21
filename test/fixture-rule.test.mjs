import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureRepair } from '../server/fixture-rule.mjs';

const argv = ['node', '--test', '--test-skip-pattern=^known unsupported case$', 'test/*.test.mjs'];
const node = { id: 'tests', type: 'check', checks: ['changes', 'command'], argv };
const check = 'command';
const prior = { nodeId: node.id, check, argv: [...argv], ok: true };
const baseline = { status: 'passed', results: [prior] };
const cwd = 'C:\\runs\\abc\\workspace';
const patch = [
  'diff --git a/test/improvements.test.mjs b/test/improvements.test.mjs',
  'new file mode 100644',
  'index 0000000..123abcd',
  '--- /dev/null',
  '+++ b/test/improvements.test.mjs',
  '@@ -0,0 +1,4 @@',
  '+function fixture(t) {',
  "+  const root = mkdtempSync(join(process.cwd(), '.improvements-'));",
  '+}',
  "+test('recovery', fixture);",
].join('\n');
const error = [
  'Project command: node · exit 1',
  "de: 'EPERM',",
  'test at test\\improvements.test.mjs:4:1',
  '✖ recovery (0.4436ms)',
  "  Error: EPERM: operation not permitted, mkdtemp 'C:\\runs\\abc\\workspace\\.improvements-XXXXXX'",
  '      at mkdtempSync (node:fs:3144:18)',
  '      at fixture (file:///C:/runs/abc/workspace/test/improvements.test.mjs:2:16)',
].join('\n');
const sample = { node, check, baseline, cwd, patch, error };
const reject = (changes) => assert.equal(fixtureRepair({ ...sample, ...changes }), false);

test('new fixture with matching EPERM returns canned advice, not raw test output', () => {
  const advice = fixtureRepair(sample);
  assert.match(advice, /tmpdir\(\)/);
  assert.doesNotMatch(advice, /recovery|improvements|workspace/);
  assert.equal(fixtureRepair({ ...sample, error: new Error(error.slice(17)) }), advice);
});

test('requires an unambiguous prior success of this exact command and node', () => {
  reject({ check: 'syntax' });
  reject({ node: { ...node, id: 'other' } });
  reject({ baseline: { ...baseline, status: 'failed' } });
  for (const results of [[], [prior, prior], [{ ...prior, ok: false }], [{ ...prior, argv: argv.slice(1) }]])
    reject({ baseline: { ...baseline, results } });
  const bad = ['node', '-e', 'test/*.test.mjs'];
  reject({ node: { ...node, argv: bad }, baseline: { ...baseline, results: [{ ...prior, argv: bad }] } });
});

test('rejects preexisting, unrelated, unsafe and missing-tool failures', () => {
  for (const [from, to] of [
    ['new file mode', 'old mode'], ['/dev/null', 'a/test/improvements.test.mjs'],
    ['.improvements-', '../escape-'], ['process.cwd()', 'tmpdir()'], ['.improvements-', '.other-'],
  ]) reject({ patch: patch.replace(from, to) });
  for (const [from, to] of [
    ['test\\improvements', 'test\\other'], ['workspace\\.', 'other\\.'], ['.improvements-', '.misc-'],
    ['EPERM:', 'ENOENT:'], [':2:16', ':3:16'], ['node · exit 1', 'spawn node ENOENT'],
    ['test at', 'Error: missing tool\ntest at'], ['test at', 'test at ../'],
  ]) reject({ error: error.replace(from, to) });
  reject({ error: error + '\ntest at test\\another.test.mjs:10:1\n✖ another\n  AssertionError: not equal' });
});

import { FactoryEngine } from '../server/engine.mjs';
import { routedTemplate, allNodes, configureFoundry } from '../shared/blueprint.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

test('a baseline-green, pinned self-run repairs a new fixture only once, without extra authority', async t => {
  for (const repeat of [true, false]) {
    const root = await mkdtemp(join(tmpdir(), 'foundry-auto-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const writes = [];
    let checks = 0, reviews = 0;
    const engine = new FactoryEngine(root, {
      managedWorkspace: true,
      prepareWorkspace: async () => ({cwd, revision: 'base'}),
      isSelfProject: async () => true,
      createPatch: async () => patch,
      runUtility: async () => ({ branch: 'no', text: 'code' }),
      runCodex: async ({access, prompt}) => {
        if (access === 'workspace-write') writes.push(prompt);
        if (prompt.includes('final standalone line')) reviews++;
        return {text:'PASS',usage:{input_tokens:1,output_tokens:1,cached_input_tokens:0}};
      },
      runCheck: async (_, name) => {
        if (name === 'command' && (++checks === 1 || repeat))
          throw Object.assign(new Error(error.slice(17)), { repairable: false });
        return 'OK';
      },
    });
    const factory = { ...configureFoundry(routedTemplate(), {source:join(root,'test-source'),ref:'main'}),
      fullVerification:true, tokenBudget:1000, reviewReserve:100 };
    const target = allNodes(factory).find(n => n.id === node.id);
    Object.assign(target, { argv, checks: node.checks });
    const snapshot = { factory, revision:1, agents:engine.config.agents };
    const run = engine.start({snapshot, factoryId:factory.id, revision:1, mode:'live',
      brief:'Verify the new fixture', criteria:'Tests must run unchanged', baseline, sourceRevision:'base'});
    for(let i = 0; i < 600 && run.status === 'running'; i++) await delay(5);
    assert.equal(run.status, repeat ? 'failed' : 'waiting', JSON.stringify(run.events.slice(-2)));
    assert.equal(run.repairs, 1, JSON.stringify(run.events.slice(-5)));
    assert.equal(writes.length, 2);
    assert.match(writes[1], /tmpdir/);
    assert.equal(checks, 2);
    assert.equal(reviews, repeat ? 0 : 1);
    assert.equal(run.budgetLimit,1000);
    assert.equal(run.budgetChanges?.length ?? 0,0);
    assert(!run.approval);
    if (!repeat) {
      const done = engine.active.done;
      engine.action(run.id, 'reject', run.gate, '', 1);
      await done;
    }
  }
});
