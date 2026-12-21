import test from 'node:test';
import assert from 'node:assert/strict';
import { allNodes, example, routedTemplate, setWorkspace, starterAgents } from '../shared/blueprint.mjs';
import { factoryHealth } from '../shared/health.mjs';
import { edgesFor } from '../shared/graph.mjs';

const git = () => setWorkspace(routedTemplate(), 'project', 'main');
const node = (factory, id) => allNodes(factory).find(n => n.id === id);
const inspect = (factory, agents = starterAgents) => factoryHealth({ factory, agents, cli: { available: true } });
const gaps = factory => inspect(factory).rows.filter(row => row.gap);

test('path assertions are named but do not count as code tests', () => {
  const factory = git();
  const suite = node(factory, 'tests');
  delete suite.checks;
  suite.type = 'scenario';
  suite.assertions = [{ operator: 'within', path: 'src/' }, { operator: 'protected', path: 'src/vendor/' }];
  assert.ok(gaps(factory).some(row => /No code tests.*Change scope.*Protected paths/.test(row.detail)));
  suite.assertions.push({ operator: 'jsonType', path: 'result.json', pointer: '', value: 'object' });
  assert.ok(gaps(factory).some(row => /No code tests.*Change scope.*Protected paths.*JSON contract/.test(row.detail)));
});

test('switching source leaves valid wiring but removes example coverage; selecting tests closes the gap', () => {
  const factory = git();
  const snapshot = structuredClone(factory);
  assert.deepEqual(gaps(routedTemplate()), []);
  const { rows, summary } = inspect(factory);
  assert.equal(summary, '1 gap');
  assert.equal(rows[0].detail, 'Valid graph');
  const gap = rows.find(r => r.gap);
  assert.match(gap.title, /Docs only\? no/);
  assert.match(gap.detail, /No code tests.*Code checks: Patch integrity/);
  assert.equal(gap.action.node.id, 'tests');
  assert.ok(rows.some(r => r.detail.includes('code tests exempt')));
  assert.deepEqual(factory, snapshot);
  node(factory, 'tests').checks.push('tests');
  assert.deepEqual(gaps(factory), []);
});

test('missing tests lead design sections once with both shortcuts, never in history', () => {
  const factory = git();
  const { findings, coverage, configuration, rows } = inspect(factory);
  const grouped = [...findings, ...coverage, ...configuration];
  assert.equal(grouped.length, rows.length);
  assert.deepEqual(new Set(grouped), new Set(rows));
  assert.match(grouped[0].title, /^Code checks · Missing tests · .*Docs only\? no/);
  assert.equal(grouped[0].action.node, node(factory, 'tests'));
  assert.equal(grouped[0].secondary.kind, 'factory');
  const frozen = factoryHealth({ run: { factory, agents: starterAgents, mode: 'live' } });
  assert.ok(frozen.rows.every(row => !row.action && !row.secondary));
});

test('only enabled preflight Python selections count as configured, never measured', () => {
  const factory = git();
  const check = node(factory, 'tests');
  const discover = ['python', '-B', '-m', 'unittest', 'discover'];
  const pytest = ['python', '-B', '-m', 'pytest', '-p', 'no:cacheprovider'];
  check.argv = discover;
  assert.equal(gaps(factory).length, 1);
  check.checks.push('command');
  for (const argv of [discover, [...discover, '-s', 'src/tests'], [...discover, '-p', '*_test.py'],
    [...discover, '-s', 'tests', '-p', '*_test.py'], pytest]) {
    check.argv = argv;
    const health = inspect(factory);
    assert.equal(health.summary, 'Configured');
    assert.ok(health.coverage.some(row => /Python (unittest|pytest) configured · not run/.test(row.detail)));
    const run = { factory, agents: starterAgents, mode: 'live', results: {
      tests: { status: 'completed', text: 'Custom command\nNode tests\n3 Node test(s) passed.' },
    } };
    const result = factoryHealth({ run }).evidenceRows.find(row => row.title === check.name);
    assert.match(result.detail, /coverage unverified/);
    assert.doesNotMatch(result.detail, /passed/);
  }
  for (const argv of [['node', '--test'], ['dotnet', 'sln', 'list'], [...pytest, '-q'],
    pytest.slice(0, 4), [...discover, '-s'], [...discover, '-p', '*.py'],
    ...['../tests', '..\\tests', 'src\\..\\tests', 'C:\\tests', 'C:/tests', 'C:tests',
      '\\\\server\\tests', '/tests'].map(directory => [...discover, '-s', directory])]) {
    check.argv = argv;
    const [finding] = gaps(factory);
    assert.match(finding.title, /^Code checks · Custom command · Test coverage unknown · .*Docs only\? no/);
    assert.equal(finding.action.node, check);
    assert.match(finding.detail, /coverage unknown/);
  }
});

test('preview failures stay simulated; failed live runs need no failed step or patch proof', () => {
  const run = { factory: routedTemplate(), agents: starterAgents, mode: 'preview', status: 'failed',
    baseline: { status: 'passed' }, results: { tests: { status: 'failed' } } };
  const preview = factoryHealth({ run });
  assert.equal(preview.summary, 'Preview');
  assert.ok(preview.evidenceRows.some(row => /Preview · failed/.test(row.detail)));
  assert.ok(!preview.evidenceRows.some(row => /baseline/.test(row.title)));
  run.mode = 'live';
  run.results = { tests: { status: 'skipped' } };
  const live = factoryHealth({ run });
  assert.equal(live.summary, 'Failed');
  assert.equal(live.alert, true);
  assert.ok(live.evidenceRows.some(row => row.gap && /No failed step/.test(row.detail)));
  assert.ok(live.evidenceRows.some(row => /skipped · unverified/.test(row.detail)));
  assert.ok(live.evidenceRows.some(row => /No result · unverified/.test(row.detail)));
  assert.ok(live.evidenceRows.some(row => /baseline/.test(row.title) && /passed · not patch verification/.test(row.detail)));
  run.status = 'completed';
  assert.equal(factoryHealth({ run }).summary, 'Unverified');
});

test('continuing after a failed check is diagnostic, not a test bypass', () => {
  const factory = structuredClone(example);
  factory.edges = edgesFor(factory);
  const connection = factory.edges.find(edge => edge.from === 'tests');
  for (const when of ['always', 'failure']) {
    connection.when = when;
    // Keep the successful route open via the parallel review on failure-only wiring.
    if (when === 'failure') node(factory, 'signoff').join = 'any';
    const { rows } = inspect(factory);
    assert.equal(rows[0].detail, 'Valid graph');
    assert.deepEqual(rows.filter(row => row.gap), []);
    assert.ok(rows.some(row => row.detail.includes('Tests configured')));
    const run = { factory, agents: starterAgents, mode: 'live', results: { tests: { status: 'failed' } } };
    const health = factoryHealth({ run });
    assert.equal(health.summary, 'Failed');
    assert.ok(health.evidenceRows.some(row => row.title === 'Test suite' && row.gap && /failed/.test(row.detail)));
  }
});

test('a name is not a docs predicate; syntax and a custom command do not establish tests', () => {
  const factory = git();
  node(factory, 'classify').target = 'brief';
  node(factory, 'tests').checks.push('tests');
  const bypass = node(factory, 'docsPatch');
  bypass.checks.push('syntax');
  assert.equal(gaps(factory).length, 1);
  assert.match(gaps(factory)[0].detail, /No code tests.*Docs checks.*syntax/);
  bypass.checks.push('command');
  bypass.argv = ['node', '--test'];
  assert.match(gaps(factory)[0].detail, /Custom command configured.*unknown/);
  bypass.checks.push('tests');
  assert.deepEqual(gaps(factory), []);
});

test('report-only handoff flags every writing route and links to the output editor only in design', () => {
  const factory = routedTemplate();
  const output = allNodes(factory).find(n => n.type === 'output');
  output.patch = false;
  const findings = gaps(factory);
  assert.equal(findings.length, 2);
  for (const row of findings) {
    assert.match(row.title, /Docs only\? (yes|no) · Handoff/);
    assert.ok(row.detail.includes(output.name));
    assert.match(row.detail, /patch export disabled/);
    assert.equal(row.action.kind, 'node');
    assert.equal(row.action.node, output);
  }
  const run = { factory: structuredClone(factory), agents: starterAgents, mode: 'live' };
  output.patch = true;
  assert.deepEqual(gaps(factory), []);
  const frozen = factoryHealth({ factory, run }).rows.filter(r => r.gap);
  assert.equal(frozen.length, 2);
  assert.ok(frozen.every(r => !r.action));
});

test('read-only analysis needs neither a patch nor approvals; missing output path is a wiring issue', () => {
  const factory = git();
  allNodes(factory).find(n => n.type === 'output').patch = false;
  const agents = starterAgents.map(a => ({ ...a, access: 'read-only' }));
  for (const n of allNodes(factory)) delete n.repairTo;
  const { rows } = inspect(factory, agents);
  assert.ok(rows.some(r => r.detail.includes('Read-only')));
  assert.ok(!rows.some(r => r.gap));
  factory.edges.pop();
  assert.equal(inspect(factory, agents).rows[0].action.kind, 'wiring');
  assert.match(inspect(factory, agents).rows[0].detail, /output/);
});

test('parallel checks and independent review count together, but not before a later edit', () => {
  const factory = structuredClone(example);
  assert.deepEqual(gaps(factory), []);
  factory.layers.splice(-1, 0, { id: 'late', nodes: [{ ...node(factory, 'code'), id: 'edit', name: 'Late edit' }] });
  assert.deepEqual(gaps(factory).map(r => r.detail), [
    'No code tests after Late edit', 'No independent review after Late edit', 'No approval gate after Late edit',
  ]);
});

test('run uses frozen roles and factory, never offers edits, and distinguishes live reports from simulation', () => {
  const run = { factory: git(), agents: starterAgents, mode: 'preview', results: {
    tests: { status: 'completed', text: 'Node tests\n3 Node test(s) passed.' },
    docsPatch: { status: 'skipped' },
  } };
  node(run.factory, 'tests').checks.push('tests');
  const project = () => factoryHealth({ run, factory: example, agents: [] });
  const report = () => project().evidenceRows.find(r => r.title === 'Code checks').detail;
  assert.match(report(), /Preview.*unverified/);
  assert.doesNotMatch(report(), /passed/);
  assert.ok(project().rows.some(r => r.detail.includes('Local Git')));
  assert.ok(project().rows.every(r => !r.action && !r.gap));
  run.mode = 'live';
  assert.match(report(), /Node tests passed/);
  assert.match(project().evidenceRows.find(r => r.title === 'Docs checks').detail, /skipped.*unverified/);
  run.results.tests.text = 'JavaScript syntax\nSkipped: no changed JavaScript files to check.';
  assert.match(report(), /skips reported.*unverified/);
  run.results.tests.status = 'failed';
  assert.equal(project().summary, 'Failed');
  assert.match(report(), /failed/);
  delete run.results.tests;
  assert.match(report(), /unverified/);
});

test('live custom command reports Node skips without proving test coverage', () => {
  const factory = git();
  const check = node(factory, 'tests');
  check.checks.push('command');
  check.argv = ['node', '--test'];
  const run = { factory, agents: starterAgents, mode: 'live', results: {} };
  for (const marker of ['ℹ', '#']) {
    for (const count of [6, 0]) {
      run.results.tests = { status: 'completed', text: 'Custom command\n' + marker + ' pass 215\n' + marker + ' skipped ' + count };
      const row = factoryHealth({ run }).evidenceRows.find(r => r.title === check.name);
      assert.equal(row.skipped, count > 0);
      assert.equal(row.detail.includes('skips reported'), count > 0);
      assert.match(row.detail, /test coverage unverified/);
      assert.doesNotMatch(row.detail, /passed/);
    }
  }
});

test('full verification at a waiting gate requires matching measured patch and revision', () => {
  const factory = git();
  factory.fullVerification = true;
  const gate = { status: 'waiting', patchId: 'patch', verificationError: 'Build failed' };
  const run = { factory, agents: starterAgents, mode: 'live', sourceRevision: 'rev', results: { signoff: gate } };
  const report = () => factoryHealth({ run }).evidenceRows.find(r => r.title === node(factory, 'signoff').name);
  assert.equal(factoryHealth({ run }).summary, 'Failed');
  assert.match(report().detail, /Build failed/);
  delete gate.verificationError;
  gate.verification = { passed: true, built: true, tests: 5, skipped: 0, patchId: 'old', sourceRevision: 'rev' };
  assert.match(report().detail, /unverified/);
  gate.verification.patchId = 'patch';
  assert.match(report().detail, /waiting.*verification passed/);
});

test('project verification health reports regressions and only counts proof for this checkpoint', () => {
  const factory = git();
  factory.verification = { kind: 'node', project: 'package.json', build: false, restore: false };
  const gate = { status: 'waiting', patchId: 'patch', verificationError: 'More tests were skipped.' };
  const run = { factory, agents: starterAgents, mode: 'live', checkpoint: 'patch',
    sourceRevision: 'rev', results: { signoff: gate } };
  const row = () => factoryHealth({ run }).evidenceRows.find(r => r.title === node(factory, 'signoff').name);
  assert.equal(row().gap, true);
  assert.match(row().detail, /More tests were skipped/);
  delete gate.verificationError;
  gate.projectVerification = { passed: true, tests: 4, skipped: 1, patchId: 'patch', sourceRevision: 'rev' };
  assert.match(row().detail, /4 project tests passed · 1 skipped/);
  run.checkpoint = 'different';
  assert.equal(row().unverified, true);
});
