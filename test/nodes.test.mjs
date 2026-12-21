import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile, link, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runUtility } from '../server/nodes.mjs';
import { summarizeRun } from '../shared/metrics.mjs';
import { hash } from 'node:crypto';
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
const json = (pointer, value, operator = 'jsonEquals') => ({ path: 'result.json', operator, pointer, value });

test('JSON contracts select own properties, array elements and root alongside file checks', async t => {
  const { cwd } = await fixture(t);
  await writeFile(join(cwd, 'result.json'),
    '{"a/b~":[false,null,"false",2.5],"__proto__":"private","~1":{"":true}}');
  const node = scenario(
    { path: 'src/sample.txt', operator: 'exists' },
    json('', 'object', 'jsonType'), json('/a~1b~0', 'array', 'jsonType'),
    json('/a~1b~0/0', 'false'), json('/a~1b~0/1', 'null'), json('/a~1b~0/2', '"false"'),
    json('/a~1b~0/3', '2.5'), json('/__proto__', '"private"'), json('/~01/', 'true'),
    ...['boolean', 'null', 'string', 'number'].map((type, i) => json('/a~1b~0/' + i, type, 'jsonType')),
  );
  const { text } = await runUtility({ cwd, node });
  assert.equal(text.match(/PASS/g).length, node.assertions.length);
  assert.doesNotMatch(text, /private|false|__proto__/);
  await writeFile(join(cwd, 'result.json'), 'false');
  await runUtility({ cwd, node: scenario(json('', 'false')) });
});

test('JSON failures are distinct, repairable and redact inputs and parser diagnostics', async t => {
  const { cwd } = await fixture(t);
  const file = join(cwd, 'result.json');
  const fail = async (rule, reason) => assert.rejects(runUtility({ cwd, node: scenario(rule) }), err => {
    assert.equal(err.repairable, true);
    assert.match(err.message, reason);
    assert.match(err.message, /result\.json/);
    assert.doesNotMatch(err.message, /secret|SyntaxError|Unexpected|actual|expected/i);
    assert.ok(err.message.length < 200);
    return true;
  });
  const rule = json('/secret', '"expected"');
  await fail(rule, /Missing file/);
  await writeFile(file, '{"secret":"actual" invalid}');
  await fail(rule, /Invalid JSON/);
  await writeFile(file, '{"secret":"actual","list":[false,null,"false"]}');
  await fail(rule, /Wrong JSON value/);
  await fail(json('/list', 'object', 'jsonType'), /Wrong JSON type/);
  for (const pointer of ['/constructor', '/list/00', '/list/length', '/list/-', '/list/3', '/secret/0'])
    await fail(json(pointer, 'null'), /Pointer not found/);
  for (const [index, literal] of ['"false"', 'false', 'false'].entries())
    await fail(json('/list/' + index, literal), /Wrong JSON value/);
});

test('only failed JSON assertions share their hint, without changing proof identity', async t => {
  const { cwd } = await fixture(t);
  await writeFile(join(cwd, 'result.json'), '{"secret":"actual"}');
  const pass = { ...json('/secret', 'string', 'jsonType'), failureHint: 'Passing hint' };
  const fail = { ...json('/secret', '"expected"'), failureHint: 'Check item readiness.' };
  const node = scenario(pass, fail);
  assert.doesNotMatch((await runUtility({ node, preview: true })).text, /hint|readiness/i);
  assert.doesNotMatch((await runUtility({ cwd, node: scenario(pass) })).text, /Passing hint/);
  await assert.rejects(runUtility({ cwd, node }), err => {
    assert.equal(err.repairable, true);
    assert.match(err.message, /Wrong JSON value · Hint: Check item readiness\./);
    assert.doesNotMatch(err.message, /Passing hint|secret|actual|expected/);
    return true;
  });
  const proof = () => summarizeRun({
    factory: { layers: [{ nodes: [{ id: 'suite', ...node }] }] },
    results: { suite: { status: 'completed' } },
  }).evidence;
  const original = proof();
  delete node.assertions[1].failureHint;
  assert.deepEqual(proof(), original);
});

test('JSON validation runs on config, preview and execution; unsafe reads fail closed', async t => {
  const rule = json('', 'false');
  const config = defaultConfig();
  const suite = config.factories[0].layers[3].nodes[0];
  Object.assign(suite, scenario(rule));
  delete suite.checks;
  validateConfig(config);
  await runUtility({ node: suite, preview: true });
  for (const invalid of [
    { failureHint: 42 }, { failureHint: 'x'.repeat(161) }, { failureHint: 'secret\nPASS' },
    { operator: 'jsonType', value: 'boolean', failureHint: 'secret\u001b' },
    { pointer: undefined }, { pointer: 'name' }, { pointer: '/~' }, { pointer: '/~2' },
    { pointer: '/' + 'x'.repeat(500) }, { path: '../file' }, { operator: 'jsonType', value: 'date' },
    ...[null, false, '[]', '{}', '1e999', '9007199254740992', 'secret', '"' + 'x'.repeat(1999) + '"']
      .map(value => ({ value })),
  ]) {
    suite.assertions = [{ ...rule, ...invalid }];
    assert.throws(() => validateConfig(config));
    for (const preview of [true, false])
      await assert.rejects(runUtility({ node: suite, preview }), err => !/secret|cwd|path argument/i.test(err.message));
  }
  for (const operator of ['jsonEquals', 'jsonType'])
    await assert.rejects(runUtility({ node: condition({ ...rule, operator, target: 'file' }), preview: true }), /file comparison/);
  const { cwd } = await fixture(t);
  const file = join(cwd, rule.path);
  const run = () => runUtility({ cwd, node: scenario(rule) });
  await writeFile(file, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(run(), /1 MiB/);
  await writeFile(file, Buffer.from([255]));
  await assert.rejects(run(), /utf-8/i);
  await assert.rejects(runUtility({ cwd, node: scenario({ ...rule, path: 'src' }) }), /regular workspace file/);
});

test('proof identity includes JSON selector and predicate without changing old signatures', () => {
  const assertions = [json('', 'null'), json('/a', 'null'), json('/a', 'false'), json('/a', 'null', 'jsonType'),
    { operator: 'exists', path: 'result.json' }];
  const { evidence } = summarizeRun({
    factory: { layers: [{ nodes: [{ id: 'suite', ...scenario(...assertions) }] }] },
    results: { suite: { status: 'completed' } },
  });
  assert.equal(new Set(evidence).size, assertions.length);
  assert.equal(evidence.at(-1), hash('sha256', '["assertion","result.json","exists",null]'));
});
const router = path => ({ type: 'condition', target: 'changes', operator: 'changed', path });
const scope = path => ({ operator: 'within', path });
const protectedPaths = path => ({ operator: 'protected', path });

test('diff routing and mixed assertions use one snapshot, literal files and subtree boundaries', async t => {
  const { cwd } = await fixture(t);
  let reads = 0;
  const readChanges = () => {
    reads++;
    return ['src/deep/new.js', 'README.md', 'src-old/deleted.js'];
  };
  const run = node => runUtility({ cwd, node, readChanges });
  const result = await run(router('docs/\r\nsrc/'));
  assert.equal(result.branch, 'yes');
  assert.match(result.text, /3 changed · 1 matched: "src\/deep\/new.js"/);
  assert.equal(reads, 1);
  assert.equal((await run(router('Src/\nREADME\nsrc/deep'))).branch, 'no');
  reads = 0;
  await run(scenario(scope('src/\r\nREADME.md\r\nsrc-old/'), protectedPaths('config/'),
    { operator: 'includes', path: 'src/sample.txt', value: 'First line' }));
  assert.equal(reads, 1);
  reads = 0;
  await assert.rejects(run(scenario(scope('src/\nREADME.md'), protectedPaths('src-old/'))), err => {
    assert.equal(err.repairable, true);
    assert.match(err.message, /2 acceptance assertion/);
    assert.match(err.message, /Change scope.*1 outside scope: "src-old\/deleted.js"/);
    assert.match(err.message, /Protected paths.*1 matched: "src-old\/deleted.js"/);
    return true;
  });
  assert.equal(reads, 1);
});

test('empty diffs, simulated branches and unavailable snapshots are distinct', async () => {
  const empty = node => runUtility({ node, readChanges: () => [] });
  assert.equal((await empty(router('src/'))).branch, 'no');
  await empty(scenario(protectedPaths('src/')));
  await assert.rejects(empty(scenario(scope('src/'))), /nonempty diff required/);
  const readChanges = () => { throw new Error('diff unavailable'); };
  for (const previewBranch of ['yes', 'no']) {
    const node = { ...router('src/'), previewBranch };
    assert.equal((await runUtility({ node, preview: true, readChanges })).branch, previewBranch);
  }
  const node = scenario(scope('src/'), protectedPaths('docs/'), { operator: 'exists', path: 'missing' });
  await runUtility({ node, preview: true, readChanges });
  for (const live of [node, router('src/')])
    await assert.rejects(runUtility({ node: live, readChanges }), /diff unavailable/);
});

test('diff lists reject unsafe or excessive entries and operators stay source-specific', async () => {
  const preview = node => runUtility({ node, preview: true });
  for (const path of ['', ' ', '/tmp', 'C:/file', 'a\\b', 'a//b', './a', '../', 'a/.Git/x', '*', 'a?',
    '[ab]', 'a\tb', 'a\rb', 'a\x7f', 'a\n\nb', 'a\n', 'a'.repeat(501), 'a\n'.repeat(32) + 'b',
    ('a'.repeat(450) + '\n').repeat(10) + 'b']) {
    await assert.rejects(preview(router(path)), /Git path/);
    await assert.rejects(preview(scenario(scope(path))), /Git path/);
  }
  await assert.rejects(preview({ ...router('src/'), operator: 'within' }), /changed paths/);
  await assert.rejects(preview(condition({ target: 'file', ...protectedPaths('a') })), /file comparison/);
  await assert.rejects(preview(scenario(router('a'))), /file comparison/);
  await assert.rejects(preview(condition({ operator: 'changed' })), /text comparison/);
});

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
  await assert.rejects(runUtility({ cwd, node: scenario({ ...json('', 'null'), path: 'hard.txt' }) }), /without links/);
  const outside = join(dir, 'sibling');
  await mkdir(outside);
  await symlink(outside, join(cwd, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(check('shortcut/anything'), /without links/);
  await assert.rejects(runUtility({ cwd, node: scenario({ ...json('', 'null'), path: 'shortcut/anything' }) }), /without links/);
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
