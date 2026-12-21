import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile, link, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runUtility } from '../server/nodes.mjs';
import { defaultConfig, pruneReferences, validateConfig, validateStart } from '../shared/blueprint.mjs';
import { edgesFor, incomingFor } from '../shared/graph.mjs';

async function fixture(t) {
  const base = await realpath(tmpdir());
  const dir = await mkdtemp(join(base, 'foundry-scenarios-'));
  t.after(async () => {
    assert.equal(dirname(dir), base);
    assert.equal(await realpath(dir), dir);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const cwd = join(dir, 'workspace');
  await mkdir(join(cwd, 'src'), { recursive: true });
  await writeFile(join(cwd, 'src', 'sample.txt'), 'First line\r\nSecond line\r\n');
  return { cwd, dir };
}
const condition = (changes) => ({
  type: 'condition',
  target: 'brief',
  operator: 'includes',
  value: 'billing',
  ...changes,
});
const scenario = (...assertions) => ({ type: 'scenario', assertions });

test('text routing uses literal, case-sensitive phrases and only the provided input texts', async () => {
  const cases = [
    [condition(), { brief: 'Fix billing tests.' }, 'yes'],
    [condition(), { brief: 'Fix Billing tests.' }, 'no'],
    [
      condition({ target: 'criteria', operator: 'excludes' }),
      { brief: 'billing', criteria: 'Docs only' },
      'yes',
    ],
    [condition({ target: 'inputs', value: '.*' }), { inputs: [{ name: '.*', text: 'Words' }] }, 'no'],
    [condition({ target: 'inputs' }), { inputs: [{ text: 'One' }, { text: 'billing' }] }, 'yes'],
  ];
  for (const [node, args, branch] of cases)
    assert.equal((await runUtility({ node, ...args })).branch, branch);
});

test('preview does not read a workspace or pass off simulated file checks as evidence', async () => {
  const node = condition({ target: 'file', path: 'missing', previewBranch: 'no' });
  const routing = await runUtility({ node, preview: true });
  assert.equal(routing.branch, 'no');
  assert.match(routing.text, /simulated/i);
  const result = await runUtility({ node: scenario({ path: 'missing', operator: 'exists' }), preview: true });
  assert.match(result.text, /preview only/i);
  assert.equal((await runUtility({ node: condition(), brief: 'billing', preview: true })).branch, 'yes');
  await assert.rejects(runUtility({ node, preview: true, signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
});

test('all acceptance checks must pass; missing files do not satisfy text exclusion', async (t) => {
  const { cwd } = await fixture(t);
  const path = 'src/sample.txt';
  const node = scenario(
    { path: 'src\\sample.txt', operator: 'exists' },
    { path, operator: 'includes', value: 'line\nSecond' },
    { path, operator: 'excludes', value: 'unrelated' },
    { path: 'src/missing.txt', operator: 'absent' },
  );
  assert.equal((await runUtility({ node, cwd })).text.split('\n').length, 4);
  const failed = scenario(
    { path: 'src/missing.txt', operator: 'excludes', value: 'secret text' },
    { path, operator: 'absent' },
    { path, operator: 'includes', value: 'secret text' },
  );
  await assert.rejects(runUtility({ node: failed, cwd }), (err) => {
    assert.equal(err.repairable, true);
    assert.match(err.message, /3 acceptance/);
    assert.doesNotMatch(err.message, /secret text|Second line/);
    return true;
  });
  assert.equal(
    (await runUtility({ node: condition({ target: 'file', path, operator: 'exists' }), cwd })).branch,
    'yes',
  );
  assert.equal(
    (await runUtility({ node: condition({ target: 'file', path, operator: 'absent' }), cwd })).branch,
    'no',
  );
});

test('paths outside the snapshot, links and non-text inputs stop the check even for negative rules', async (t) => {
  const { cwd, dir } = await fixture(t);
  const check = (path, operator = 'absent') =>
    runUtility({ cwd, node: scenario({ path, operator, value: 'never' }) });
  for (const path of [
    '../file',
    'folder/../../x',
    'C:\\x',
    '\\\\server\\share',
    '/absolute',
    '.Git/config',
    'a:b',
    'LPT1.js',
    'x/.',
    'x/*',
  ]) {
    await assert.rejects(check(path), /regular file inside/);
  }
  await writeFile(join(dir, 'outside.txt'), 'test');
  await link(join(dir, 'outside.txt'), join(cwd, 'hard.txt'));
  await assert.rejects(check('hard.txt'), /without links/);
  const outside = join(dir, 'sibling');
  await mkdir(outside);
  await symlink(outside, join(cwd, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(check('shortcut/anything'), /without links/);
  await writeFile(join(cwd, 'binary'), Buffer.alloc(10));
  await assert.rejects(check('binary', 'excludes'), /UTF-8/);
  await writeFile(join(cwd, 'large'), Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(check('large', 'excludes'), /1 MiB/);
});

test('legacy layouts remain runnable; invalid drafts cannot dispatch', () => {
  const config = defaultConfig();
  const f = config.factories[0];
  delete f.maxRepairs;
  delete f.tokenBudget;
  validateConfig(config);
  validateStart(f, 'Brief', 'Done');
  f.edges = [];
  validateConfig(config);
  assert.throws(() => validateStart(f, 'Brief', 'Done'), /unreachable|path/);
  f.edges = edgesFor({ ...f, edges: undefined });
  f.edges[0].when = 'yes';
  assert.throws(() => validateStart(f, 'Brief', 'Done'), /condition/);
  f.edges[0].when = 'success';
  f.edges.push({ ...f.edges[0] });
  assert.throws(() => validateConfig(config), /duplicate connection/);
});

test('route-aware configuration validates references, budgets, policy and learning limits', () => {
  const config = defaultConfig();
  const f = config.factories[0];
  Object.assign(f, {
    ref: 'release/v1',
    lessons: ['Verify every threshold.'],
    requireApproval: true,
    tokenBudget: 50000,
    maxRepairs: 3,
    edges: edgesFor(f),
  });
  const tests = f.layers[3].nodes[0];
  Object.assign(tests, {
    join: 'any',
    contextIds: ['planJob', 'code'],
    position: { x: 14, y: -12 },
    repairTo: 'code',
    outputName: 'Audit',
  });
  validateConfig(config);
  validateStart(f, 'Brief', 'Done', config.agents);
  for (const mutation of [
    (draft) => {
      draft.ref = '--not-a-reference';
    },
    (draft) => {
      draft.ref = 'refs/../anything';
    },
    (draft) => {
      draft.tokenBudget = -1;
    },
    (draft) => {
      draft.maxRepairs = 4;
    },
    (draft) => {
      draft.lessons = Array(13).fill('wrong');
    },
    (draft) => {
      draft.requireApproval = 1;
    },
    (_, n) => {
      n.position = { x: Infinity, y: 0 };
    },
    (_, n) => {
      n.join = 'sometimes';
    },
    (_, n) => {
      n.contextIds = ['handoff'];
    },
    (_, n) => {
      n.repairTo = 'planJob';
    },
    (_, n) => {
      n.type = 'scenario';
      n.assertions = [];
    },
  ]) {
    const next = structuredClone(config),
      draft = next.factories[0];
    mutation(draft, draft.layers[3].nodes[0]);
    assert.throws(() => validateConfig(next));
  }
  f.layers.splice(2, 1);
  pruneReferences(f, config.agents);
  assert.equal(
    f.edges.some((e) => e.from === 'code' || e.to === 'code'),
    false,
  );
  assert.equal(tests.repairTo, undefined);
  assert.deepEqual(tests.contextIds, []);
  validateConfig(config);
  assert.throws(() => validateStart(f, 'Brief', 'Done'), /unreachable|path/);
});

test('condition branches feed the selected route and a matching any-join', async () => {
  const node = { ...condition(), id: 'choose', name: 'Scope' };
  const route = await runUtility({ node, brief: 'Update billing' });
  const edges = [
    { from: node.id, to: 'charge', when: 'yes' },
    { from: node.id, to: 'docs', when: 'no' },
    { from: 'charge', to: 'handoff', when: 'success' },
    { from: 'docs', to: 'handoff', when: 'success' },
  ];
  const results = { choose: { status: 'completed', ...route } };
  assert.equal(incomingFor({ id: 'charge' }, edges, results).run, true);
  assert.equal(incomingFor({ id: 'docs' }, edges, results).run, false);
  results.charge = { status: 'completed' };
  results.docs = { status: 'skipped' };
  assert.equal(incomingFor({ id: 'handoff', join: 'any' }, edges, results).run, true);
  assert.equal(incomingFor({ id: 'handoff', join: 'all' }, edges, results).run, false);
});
