import assert from 'node:assert/strict';
import childProcess, { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { allNodes, example } from '../shared/blueprint.mjs';
import { preflight, preflightWorkspace } from '../server/preflight.mjs';
import { committedTests, prepareWorkspace, resolveSource, runCheck, verifyProjectCommand } from '../server/workspace.mjs';

const execute = promisify(execFile);

async function inventoryFixture(t) {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), '.inventory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'project');
  await mkdir(cwd);
  await writeFile(path.join(dir, 'revision'), 'fixture');
  return cwd;
}

test('static inventory reports nested manifests and locks without names or specifications from declarations', async t => {
  const cwd = await inventoryFixture(t);
  const files = [
    ['Node', 'package.json', 'pnpm-lock.yaml'],
    ['Python', 'pyproject.toml', 'uv.lock'],
    ['.NET', 'app.csproj', 'packages.lock.json'],
    ['Go', 'go.mod', 'go.sum', 'checksum'],
    ['Go', 'go.work', 'go.work.sum', 'checksum'],
    ['Rust', 'Cargo.toml', 'Cargo.lock'],
    ['Java', 'build.gradle.kts', 'gradle.lockfile'],
  ];
  await mkdir(path.join(cwd, 'nested'));
  await writeFile(path.join(cwd, 'nested', 'unrelated.lockfile'), '');
  for (const [ecosystem, manifest, lock] of files) {
    for (const name of [manifest, lock]) await writeFile(path.join(cwd, 'nested', name), ecosystem);
  }
  await writeFile(path.join(cwd, 'package.json'), JSON.stringify({
    dependencies: { privateName: 'privateSpec', other: '*' }, devDependencies: { other: '*' },
    optionalDependencies: { extra: '*' },
  }));
  const report = await preflightWorkspace(cwd, example);
  const { manifests, lockfiles, checksums, entries, overflow, declared } = report.inventory;
  assert.deepEqual([manifests, lockfiles, checksums, overflow], [8, 5, 2, 0]);
  assert.equal(entries.some(e => e.file === 'nested/unrelated.lockfile'), false);
  for (const [ecosystem, manifest, lock, kindLabel = 'lockfile'] of files) {
    for (const [kind, file] of [['manifest', manifest], [kindLabel, lock]]) {
      assert.deepEqual(entries.find(e => e.file === 'nested/' + file), { ecosystem, kind, file: 'nested/' + file });
    }
  }
  assert.deepEqual(declared, { dependencies: 2, devDependencies: 1, peerDependencies: 0, optionalDependencies: 1 });
  assert.doesNotMatch(JSON.stringify(report), /privateName|privateSpec/);
  assert.equal(report.baseline.status, 'not-run');
});

test('inventory keeps totals beyond the sample and does not guess absent, malformed or oversized counts', async t => {
  const cwd = await inventoryFixture(t);
  for (let i = 0; i < 40; i++) await writeFile(path.join(cwd, 'requirements-' + i + '.txt'), '');
  for (const content of [null, '{', '{"dependencies":[]}', '{}'.padEnd(65537)]) {
    if (content !== null) await writeFile(path.join(cwd, 'package.json'), content);
    const { inventory } = await preflightWorkspace(cwd, example);
    assert.equal(inventory.declared, null);
    assert.equal(inventory.manifests, content === null ? 40 : 41);
    assert.equal(inventory.entries.length, 32);
    assert.equal(inventory.overflow, inventory.manifests - 32);
  }
});

test('Foundry suite discovery uses the selected commit rather than checkout files', async (t) => {
  const { source } = await fixture(t, { 'test/metrics.test.mjs': 'throw Error()' });
  await writeFile(path.join(source, 'test', 'custom.test.mjs'), '');
  await rm(path.join(source, 'test', 'metrics.test.mjs'));
  assert.deepEqual(await committedTests({ source, ref: 'main' }), ['test/metrics.test.mjs']);
});

test('preflight checks the actual runs directory and rejects foreign full verification', async (t) => {
  const { factory } = await fixture(t, pyFiles);
  const runRoot = path.join(factory.source, 'runs');
  await mkdir(runRoot);
  const nested = await preflight(factory, { runRoot });
  assert.equal(nested.ok, false);
  assert.match(nested.errors.join(), /outside the source/);
  const foreign = await preflight({ ...factory, fullVerification: true }, { installation: runRoot });
  assert.equal(foreign.ok, false);
  assert.match(foreign.errors.join(), /linked worktree/);
});
const suite = (factory) => allNodes(factory).find((item) => item.type === 'check');
const python = ['python', '-B', '-m', 'unittest', 'discover'];
const pyFiles = {
  'shipping.py': 'def free_shipping(amount): return amount >= 5000\n',
  'tests/test_shipping.py': [
    'import unittest',
    'from shipping import free_shipping',
    'class Shipping(unittest.TestCase):',
    '    def test_boundary(self): self.assertTrue(free_shipping(5000))',
  ].join('\n'),
  'README.md': 'Training fixture\n',
};

async function fixture(t, contents, checks = ['changes', 'syntax', 'tests']) {
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(root, 'foundry-scan-test-'));
  t.after(async () => {
    const target = await realpath(dir);
    assert.equal(path.dirname(target), root);
    assert.equal(target, dir);
    await rm(target, { recursive: true, force: true, maxRetries: 3 });
  });
  const source = path.join(dir, 'example repository');
  await mkdir(source);
  const git = async (...args) => {
    const { stdout } = await execute(
      'git',
      [
        '-c',
        'user.email=test@foundry.invalid',
        '-c',
        'user.name=Test',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: source, windowsHide: true },
    );
    return stdout.trim();
  };
  await git('init', '--quiet', '--template=', '--initial-branch=main');
  for (const [name, data] of Object.entries(contents)) {
    const file = path.join(source, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  await git('add', '--all');
  await git('commit', '-m', 'Fixture');
  const factory = { ...structuredClone(example), source };
  suite(factory).checks = checks;
  return { dir, source, factory, git };
}

test('static scan finds the committed stack, rejects inherited JS checks and suggests a Python suite', async (t) => {
  const { source, factory, git } = await fixture(t, pyFiles);
  await writeFile(path.join(source, 'untracked.test.js'), 'throw new Error("Do not execute");');
  const before = await git('status', '--porcelain');
  const spawn = t.mock.method(childProcess, 'spawn', () =>
    assert.fail('Static scan launched a project tool'),
  );
  const scan = await preflight(factory);
  assert.equal(scan.ok, false);
  assert.deepEqual(scan.stacks, ['Python']);
  assert.equal(scan.files, 3);
  assert.equal(scan.revision, await git('rev-parse', 'HEAD'));
  assert.match(scan.errors.join(' '), /JavaScript.*Node/);
  assert.deepEqual(scan.updates[0].checks, ['changes', 'command']);
  assert.deepEqual(scan.updates[0].argv, [...python, '-s', 'tests']);
  assert.equal(scan.baseline.status, 'not-run');
  assert.equal(await git('status', '--porcelain'), before);
  assert.equal(spawn.mock.callCount(), 0);
});

test('scan does not run configured commands; execution waits for an explicit baseline request', async (t) => {
  const { factory } = await fixture(t, pyFiles, ['changes', 'command']);
  suite(factory).argv = [...python, '-s', 'tests'];
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('Unapproved command'));
  const scan = await preflight(factory);
  assert.equal(scan.baseline.status, 'not-run');
  assert.equal(scan.baselineChecks.length, 1);
  assert.deepEqual(scan.updates, []);
  assert.equal(spawn.mock.callCount(), 0);
});

test('starter can baseline the existing suite without testing future behavior or requiring a patch', async () => {
  const scan = await preflight(example);
  assert.ok(scan.ok, scan.errors.join('\n'));
  assert.deepEqual(scan.stacks, ['JavaScript']);
  assert.deepEqual(scan.updates, []);
  assert.equal(scan.revision, 'starter-v1');
  assert.equal(await resolveSource(''), scan.revision);
  const checked = await preflight(example, { baseline: true, expectedRevision: scan.revision });
  assert.ok(checked.ok, checked.errors.join('\n'));
  assert.equal(checked.baseline.status, 'passed');
  assert.deepEqual(
    checked.baseline.results.map((r) => r.check),
    ['tests'],
  );
  assert.match(checked.baseline.results[0].output, /3 Node test/);
});

test('pin a local branch, tag or SHA; reject revision drift and unsafe or missing refs', async (t) => {
  const { dir, factory, git, source } = await fixture(t, pyFiles, ['changes']);
  const first = await resolveSource(source);
  await git('branch', 'stable/1');
  await git('tag', 'v1');
  await writeFile(path.join(source, 'README.md'), 'new work\n');
  await git('commit', '-am', 'Next');
  const second = await resolveSource(source, 'main');
  assert.notEqual(first, second);
  for (const ref of [first, 'v1', 'stable/1']) assert.equal(await resolveSource(source, ref), first);
  const stale = await preflight(factory, { baseline: true, expectedRevision: first });
  assert.equal(stale.ok, false);
  assert.match(stale.errors[0], /revision changed/);
  assert.equal(stale.baseline.results.length, 0);
  await assert.rejects(
    prepareWorkspace(path.join(dir, 'moved'), source, undefined, 'HEAD', first),
    /revision changed/,
  );
  const { cwd } = await prepareWorkspace(path.join(dir, 'pinned'), source, undefined, 'stable/1', first);
  const scan = await preflightWorkspace(cwd, factory);
  assert.equal(scan.revision, first);
  assert.match(await readFile(path.join(cwd, 'README.md'), 'utf8'), /Training/);
  assert.equal(await readFile(path.join(source, 'README.md'), 'utf8'), 'new work\n');
  await assert.rejects(resolveSource(source, '--help'), /local branch/);
  await assert.rejects(resolveSource(source, 'absent'), /Cannot resolve/);
  await assert.rejects(preflight(factory, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('mixed JS, Python and .NET scans spot build requirements; docs-only changes skip JS parsing', async (t) => {
  const { factory, source, dir } = await fixture(t, {
    ...pyFiles,
    'service.csproj': '<Project/>',
    'test/check.mjs': 'import "node:test";',
  });
  const scan = await preflight(factory);
  assert.ok(scan.ok, scan.errors.join('\n'));
  assert.deepEqual(scan.stacks, ['JavaScript', 'Python', '.NET']);
  assert.ok(scan.tools.some((runtime) => runtime.name === 'dotnet'));
  assert.match(scan.warnings.join(), /restore or build/);
  const { cwd } = await prepareWorkspace(path.join(dir, 'copy'), source);
  await writeFile(path.join(cwd, 'README.md'), 'Documentation update\n');
  assert.match(await runCheck(cwd, 'syntax'), /Skipped/);
  suite(factory).checks = ['command'];
  suite(factory).argv = ['dotnet', 'build'];
  assert.match((await preflightWorkspace(cwd, factory)).errors.join(), /writable outputs/);
});

test('Node command rejects a zero-pass default or TAP summary without changing other commands', async () => {
  const check = (text, argv = ['node', '--test']) => verifyProjectCommand('.', argv, undefined, async () => text);
  for (const prefix of ['#', 'ℹ']) {
    const summary = (count, pass) => [prefix + ' tests ' + count, prefix + ' suites 0', prefix + ' pass ' + pass,
      prefix + ' fail 0', prefix + ' skipped ' + (count - pass)].join('\r\n');
    await assert.rejects(check(summary(0, 0)), { repairable: false });
    await assert.rejects(check(summary(2, 0)), { repairable: false });
    const passed = summary(0, 0) + '\n' + summary(2, 1);
    assert.equal(await check(passed), passed);
    assert.equal(await check(summary(0, 0), ['node', 'check.mjs']), summary(0, 0));
  }
});

test('Python zero or skipped tests and missing prerequisites are not successful or repairable', async () => {
  for (const value of ['Ran 0 tests in 0.01s\nOK', 'Ran 1 test in 0.1s\nOK (skipped=1)', 'Python started.']) {
    await assert.rejects(
      verifyProjectCommand('.', python, undefined, async () => value),
      { repairable: false },
    );
  }
  const failed = (message) =>
    verifyProjectCommand('.', python, undefined, async () => {
      throw new Error(message);
    });
  await assert.rejects(failed('Ran 0 tests\nNO TESTS RAN'), { repairable: false });
  await assert.rejects(failed('ModuleNotFoundError: No module named flask'), { repairable: false });
  await assert.rejects(failed('AssertionError: False is not true\nRan 2 tests'), { repairable: true });
  assert.match(
    await verifyProjectCommand('.', python, undefined, async () => 'Ran 1 test in 0.1s\nOK'),
    /1 test/,
  );
});

test('a Python command retained on a Node project can be replaced without executing it', async (t) => {
  const { factory } = await fixture(t, { 'shipping.test.js': 'require("node:test");' }, [
    'changes',
    'command',
  ]);
  suite(factory).argv = python;
  const scan = await preflight(factory);
  assert.equal(scan.ok, false);
  assert.deepEqual(scan.updates[0].checks, ['changes', 'syntax', 'tests']);
  assert.equal(scan.updates[0].argv, undefined);
});

test('a .NET solution can opt into a read-only inventory, not a build', async (t) => {
  const { factory } = await fixture(
    t,
    {
      'Inventory.sln': [
        'Microsoft Visual Studio Solution File, Format Version 12.00',
        '# Visual Studio Version 17',
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Inventory", "Inventory.csproj", "{888FB045-7847-41FC-B177-F756B785255F}"',
        'EndProject',
        'Global',
        'EndGlobal',
      ].join('\n'),
      'Inventory.csproj': '<Project Sdk="Microsoft.NET.Sdk" />',
    },
    ['changes'],
  );
  const scan = await preflight(factory);
  assert.deepEqual(scan.stacks, ['.NET']);
  assert.deepEqual(scan.updates[0].argv, ['dotnet', 'sln', './Inventory.sln', 'list']);
  assert.match(scan.warnings.join(), /does not compile/);
  const trusted = await preflight({ ...factory, requireApproval: true,
    verification: { kind: 'dotnet', project: 'Inventory.csproj', tests: 'Inventory.csproj', restore: true, build: true } });
  assert.deepEqual(trusted.suggested.checks, ['changes']);
  assert.equal(trusted.baselineChecks[0].check, 'profile');
  assert.equal(trusted.baseline.projectVerification, undefined);
  if (process.platform !== 'win32' || process.env.FOUNDRY_TEST_SANDBOX !== '1') return;
  Object.assign(suite(factory), scan.updates[0]);
  const inventory = await preflight(factory, { baseline: true, expectedRevision: scan.revision });
  assert.equal(inventory.baseline.status, 'passed', JSON.stringify(inventory));
  assert.match(inventory.baseline.results[0].output, /Inventory\.csproj/);
});

test(
  'read-only Python unittest baseline executes in a real temporary snapshot',
  {
    skip: process.platform !== 'win32' || process.env.FOUNDRY_TEST_SANDBOX !== '1',
  },
  async (t) => {
    const { factory, git } = await fixture(t, pyFiles);
    const scan = await preflight(factory);
    Object.assign(suite(factory), scan.updates[0]);
    const checked = await preflight(factory, { baseline: true, expectedRevision: scan.revision });
    assert.equal(checked.baseline.status, 'passed', JSON.stringify(checked));
    assert.match(checked.baseline.results[0].output, /Ran 1 test/);
    suite(factory).argv.push('-p', 'nonexistent_*.py');
    const empty = await preflight(factory, { baseline: true });
    assert.equal(empty.ok, false);
    assert.equal(empty.baseline.status, 'failed');
    assert.equal(empty.baseline.results[0].setup, true);
    assert.equal(await git('status', '--porcelain'), '');
  },
);
