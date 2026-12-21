import test from 'node:test';
import assert from 'node:assert/strict';
import { commandPasses, evaluateImprovement } from '../server/improvement-evidence.mjs';

// Synthetic version of the routed project run, augmented with gate verification.
function fixture(docs = false) {
  const check = docs ? 'docsPatch' : 'tests';
  const layers = [
    [{ id: 'brief', type: 'input' }],
    [{ id: 'code', type: 'agent', agentId: 'builder' }],
    [{ id: 'classify', type: 'condition', target: 'docs' }],
    [
      { id: 'tests', type: 'check', checks: ['changes', 'syntax', 'command'], argv: ['node', '--test'] },
      { id: 'docsPatch', type: 'check', checks: ['changes'] },
    ],
    [{ id: 'review', type: 'agent', agentId: 'audit', review: true }],
    [{ id: 'signoff', type: 'gate' }],
    [{ id: 'handoff', type: 'output' }],
  ].map((nodes) => ({ nodes }));
  const time = (s) => new Date(s * 1000).toISOString();
  const patchId = 'a'.repeat(64), sourceRevision = 'b'.repeat(40);
  const decision = { nodeId: 'signoff', attempt: 1, action: 'approve', time: time(11), waitMs: 500 };
  const route = ['brief', 'code', 'classify', check, 'review', 'signoff', 'handoff'];
  const results = { [docs ? 'tests' : 'docsPatch']: { status: 'skipped' } };
  route.forEach((id, i) => {
    results[id] = {
      status: 'completed', attempt: 1, started: time(i * 2), finished: time(i * 2 + 1),
      matchedEdges: i ? [{ from: route[i - 1], to: id }] : [],
    };
  });
  results.classify.branch = docs ? 'yes' : 'no';
  results.code.usage = results.review.usage = { input_tokens: 100, output_tokens: 10 };
  results.review.text = 'Verified.\nPASS';
  results.signoff.decision = { ...decision };
  results.signoff.patchId = results.handoff.patchId = patchId;
  results.signoff.verification = { passed: true, tests: 8, skipped: 0, sourceRevision, patchId, built: true };
  return {
    mode: 'live', status: 'completed', started: time(0), finished: time(13), sourceRevision,
    factory: { layers, fullVerification: true }, results, checkpoint: patchId,
    agents: [{ id: 'builder', access: 'workspace-write' }, { id: 'audit', access: 'read-only' }],
    decisions: [decision], approval: { ...decision, patchId },
  };
}

test('current evidence supersedes failed attempts but retains their costs', () => {
  const r = fixture();
  r.results.code.previous = { status: 'completed', usage: r.results.code.usage };
  r.results.code.attempt++;
  r.results.tests.previous = { status: 'failed', error: 'Regression' };
  r.retryCount = 1;
  const copy = structuredClone(r);
  assert.deepEqual(evaluateImprovement(r), {
    eligible: true, blockers: [], patchId: r.checkpoint,
    metrics: { workMs: 12500, waitMs: 500, tokens: 330, partial: false, repairs: 1, retries: 1 },
  });
  assert.deepEqual(r, copy);
});

test('only a completed docs branch can omit the local project command', () => {
  const r = fixture(true);
  assert.ok(evaluateImprovement(r).eligible);
  r.results.classify.branch = 'no';
  assert.equal(evaluateImprovement(r).eligible, false);
});

const tap = '# tests 3\n# suites 1\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n';
const dotnet = 'Passed!  - Failed: 0, Passed: 3, Skipped: 0, Total: 3, Duration: 9 ms - Example.dll';

test('test counts require a recognized test runner and positive summary, not executable name or exit code', () => {
  for (const [argv, output, passed] of [
    [['node', '--test'], tap, 2],
    [['node', '--test'], tap.replaceAll('#', 'ℹ'), 2],
    [['python', '-B', '-m', 'unittest', 'discover'], 'Ran 4 tests in 0.5s\n\nOK (skipped=1)', 3],
    [['python', '-m', 'pytest'], '=== 1 passed in 0.03s ===', 1],
    [['dotnet', 'test', 'Example.csproj'], dotnet, 3],
    [['cargo', 'test'], 'test result: ok. 5 passed; 0 failed; 0 ignored;', 5],
    [['go', 'test', '-v'], '--- PASS: TestBoundary (0.00s)\nPASS\nok  packages', 1],
    [['node', 'print.mjs', '--test'], tap, 0],
    [['node', '--test'], tap + tap.replace('pass 2', 'pass 0'), 0],
    [['node', '--test'], 'Exit 0', 0],
    [['python', '-B', '-m', 'unittest'], 'Ran 2 tests in 0.1s\n\nOK (skipped=2)', 0],
    [['dotnet', 'sln', 'Example.sln', 'list'], dotnet, 0],
    [['dotnet', 'build'], dotnet, 0],
    [['dotnet', 'test'], 'Total tests: 0', 0],
    [['git', 'status'], tap, 0],
  ]) assert.equal(commandPasses('command', argv, output), passed, argv.join(' ') + ' · ' + output);
});

function project() {
  const r = fixture();
  Object.assign(r.factory, { source: 'project', fullVerification: false, requireApproval: true });
  r.expectedRevision = r.sourceRevision;
  r.baseline = { status: 'passed', results: [
    { nodeId: 'tests', check: 'command', argv: ['node', '--test'], ok: true, output: tap },
  ] };
  r.results.tests.testCounts = { command: 2 };
  return r;
}

test('project eligibility binds both test counts to the verified path; a solution listing does not count', () => {
  const r = project();
  const check = r.factory.layers[3].nodes[0];
  const result = r.baseline.results[0];
  const eligible = () => evaluateImprovement(r, true).eligible;
  assert(eligible());
  delete r.results.tests.testCounts;
  assert(!eligible());
  r.results.tests.testCounts = { command: 1 };
  result.output = tap.replace('pass 2','pass 0');
  assert(!eligible());
  result.output = dotnet;
  check.argv = result.argv = ['dotnet', 'sln', './Example.sln', 'list'];
  assert(!eligible());
  check.argv = result.argv = ['dotnet', 'test', './Tests.csproj'];
  assert(eligible());
  result.argv = ['dotnet', 'test', 'Other.csproj'];
  assert(!eligible());
});

test('project profiles require matching, nonempty, unskipped evidence on the base and reviewed candidate', () => {
  const r = project();
  const eligible = () => evaluateImprovement(r, true).eligible;
  r.factory.layers[3].nodes[0].checks = ['changes'];
  r.factory.verification = { kind: 'dotnet', project: 'App.csproj', tests: 'Tests.csproj', restore: true, build: true };
  r.baseline.results = [{ check: 'profile', ok: true }];
  const proof = { sourceRevision: r.sourceRevision, tests: 1, skipped: 0, passed: true, restored: true, built: true };
  r.baseline.projectVerification = { ...proof };
  const gate = r.results.signoff;
  assert(!eligible());
  gate.projectVerification = { ...proof, patchId: r.approval.patchId };
  assert(eligible());
  for (const choice of [r.baseline, gate]) {
    for (const invalid of [{ passed:false }, { built:false }, { restored:false }, { tests:0 }, { skipped:1 }, { sourceRevision:'wrong' }]) {
      const before = choice.projectVerification;
      choice.projectVerification = { ...before, ...invalid };
      assert(!eligible());
      choice.projectVerification = before;
    }
  }
  gate.projectVerification.patchId = 'stale';
  assert(!eligible());
});

test('reject missing, stale, disconnected or untrusted evidence', () => {
  const edits = [
    (r) => r.mode = 'preview',
    (r) => r.status = 'running',
    (r) => r.invalidated = { code: {} },
    (r) => r.results.docsPatch.status = 'failed',
    (r) => r.results.tests.started = r.results.code.started,
    (r) => r.results.review.matchedEdges = [{ from: 'classify' }],
    (r) => r.factory.layers[3].nodes[0].checks = ['changes', 'syntax'],
    (r) => r.factory.layers[3].nodes[0].checks = ['tests'],
    (r) => r.agents[1].access = 'workspace-write',
    (r) => r.results.review.text = 'PASS\nREVISE',
    (r) => r.results.signoff.decision.action = 'revise',
    (r) => r.decisions.at(-1).attempt++,
    (r) => r.approval.patchId = 'stale',
    (r) => r.results.handoff.patchId = 'stale',
    (r) => r.checkpoint = 'stale',
    (r) => r.factory.fullVerification = false,
    (r) => delete r.results.signoff.verification,
    (r) => r.results.signoff.verification.skipped++,
    (r) => r.results.signoff.verification.tests = 0,
    (r) => r.results.signoff.verification.built = false,
    (r) => r.results.signoff.verification.passed = false,
    (r) => r.results.signoff.verification.patchId = 'stale',
    (r) => r.results.signoff.verification.sourceRevision = 'stale',
  ];
  for (const edit of edits) {
    const r = fixture();
    edit(r);
    assert.equal(evaluateImprovement(r).eligible, false, String(edit));
  }
});
