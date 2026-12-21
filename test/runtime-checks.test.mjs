import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { boundaryInputs, runtimePlan, validateRuntime } from '../shared/runtime-checks.mjs';
import { runRuntime } from '../server/runtime-checks.mjs';
import { verifyProject } from '../server/verification.mjs';

const good = () => ({
  entry: 'www/server.mjs',
  checks: [{ path: '/health', status: 200, contains: 'ready' }, { path: '/not-found', status: 404 }],
  boundary: { path: '/cost?subtotal={n}', at: 50, below: 'paid', from: 'free' },
});
const profile = runtime => ({ kind: 'node', project: 'www/package.json', restore: false, build: false, runtime });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'foundry-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const web = join(dir, 'www');
  await mkdir(web);
  await writeFile(join(web, 'package.json'), '{"name":"sample","private":true}');
  await writeFile(join(web, 'basic.test.mjs'), "import { test } from 'node:test';test('unit', () => {});\n");
  await writeFile(join(web, 'server.mjs'), [
    "import { createServer } from 'node:http';",
    "import { writeFileSync } from 'node:fs';",
    "const { HOST, PORT, NODE_ENV } = process.env;",
    "if (HOST !== '127.0.0.1' || !PORT || NODE_ENV !== 'test') process.exit(1);",
    "const app = createServer((req, res) => {",
    "  const url = new URL(req.url, 'http://example.invalid');",
    "  if (url.pathname === '/hang') return;",
    "  if (url.pathname === '/health') return res.end('ready');",
    "  if (url.pathname === '/shop') return res.writeHead(200, {'Content-Type':'text/html'}).end(",
    "    '<button onclick=\"document.querySelector(\\'p\\').hidden=false\">Review</button><p hidden>Cart ready</p>');",
    "  if (url.pathname === '/big') return res.end('x'.repeat(1100000));",
    "  if (url.pathname === '/redirect') return res.writeHead(302, { Location: '/health' }).end();",
    "  if (url.pathname === '/mixed') return res.end('paid free');",
    "  if (url.pathname === '/cost') return res.end(+url.searchParams.get('subtotal') < 50 ? 'paid' : 'free');",
    "  res.writeHead(404).end('redacted body');",
    "});",
    "app.listen(+PORT, HOST, () => writeFileSync('port', PORT));",
  ].join('\n'));
  return { dir, web };
}

async function verifyPortReleased(web) {
  const server = createServer();
  server.listen(+await readFile(join(web, 'port'), 'utf8'), '127.0.0.1');
  await once(server, 'listening');
  await new Promise(done => server.close(done));
}

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|windir|systemroot|temp|tmp)$/i.test(k)));

test('runtime profiles validate a local application, not a command or external target', () => {
  validateRuntime(undefined, 'node');
  validateRuntime(good(), 'node');
  validateRuntime({ ...good(), entry: 'Projects/WWW/bin/Debug/net8.0/App.dll' }, 'dotnet');
  assert.throws(() => validateRuntime(good(), 'dotnet'));
  for (const entry of ['x.cmd', 'x.exe', 'x.dll', '/data.js', 'C:/web.js', '../app.js', 'a\\b.js', '.git/x.js']) {
    assert.throws(() => validateRuntime({ ...good(), entry }, 'node'));
  }
  for (const path of ['https://example.org', '//example.org', '/\\evil', 'foo', '/ok\r\nbad', '/bad#fragment']) {
    assert.throws(() => validateRuntime({ ...good(), checks: [{ path, status: 200 }] }, 'node'));
    assert.throws(() => validateRuntime({ ...good(), browser: { path, text: 'OK' } }, 'node'));
  }
  for (const checks of [[], Array(9).fill(good().checks[0]), [{ path: '/', status: 99 }], [null]]) {
    assert.throws(() => validateRuntime({ ...good(), checks }, 'node'));
  }
  for (const edit of [{ path: '/' }, { path: '/{n}/{n}' }, { at: 1.5 }, { from: 'unpaid' }]) {
    assert.throws(() => validateRuntime({ ...good(), boundary: { ...good().boundary, ...edit } }, 'node'));
  }
  const browser = { path: '/home', click: 'Cart', text: 'Your cart', screenshot: true };
  validateRuntime({ ...good(), browser }, 'node');
  assert.throws(() => validateRuntime({ ...good(), browser: { ...browser, screenshot: 'save' } }, 'node'));
  assert.throws(() => validateRuntime({ ...good(), browser: { ...browser, text: '' } }, 'node'));
  assert.equal(runtimePlan({ ...good(), browser }).length, 3);
  assert.doesNotMatch(runtimePlan({ ...good(), browser }).join(' '), /Your cart|\/cost|\/health|ready/);
});

test('runtime HTTP and threshold checks run against the built disposable copy without changing sources', async t => {
  const { dir, web } = await fixture(t);
  const config = profile(good());
  const report = await verifyProject(dir, config, undefined, {
    runtime: (cwd, env, signal) => runRuntime(cwd, env, signal, config),
  });
  assert.equal(report.ok, true, report.output);
  assert.equal(report.tests, 1);
  assert.equal(report.runtime.tests, 11);
  assert.deepEqual(report.runtime.status, [200, 404]);
  assert.deepEqual(report.runtime.cases, boundaryInputs(50));
  assert.deepEqual(report.runtime.artifacts, []);
  assert.doesNotMatch(JSON.stringify(report), /redacted body|subtotal|\/cost/);
  await assert.rejects(readFile(join(web, 'port')), { code: 'ENOENT' });
});

test('wider seeded samples replay across runs and expose a failure beyond the immediate boundary', async t => {
  const { dir, web } = await fixture(t);
  const runtime = good();
  const sample = { min: 0, max: 10000, seed: 42 };
  runtime.boundary.sample = sample;
  const inputs = boundaryInputs(50, sample);
  assert.equal(new Set(inputs).size, 27);
  assert.ok(inputs.includes(0) && inputs.includes(10000) && inputs.every(n => n >= 0 && n <= 10000));
  assert.notDeepEqual(inputs, boundaryInputs(50, { ...sample, seed: 43 }));
  for (const invalid of [{ min: 42 }, { max: 58 }, { seed: -1 }, { seed: '42' }]) {
    const boundary = { ...runtime.boundary, sample: { ...sample, ...invalid } };
    assert.throws(() => validateRuntime({ ...runtime, boundary }, 'node'), /sample/i);
  }
  const result = await runRuntime(dir, env, undefined, profile(runtime));
  assert.deepEqual(result.cases, inputs);
  const problem = inputs.at(-1);
  const file = join(web, 'server.mjs');
  await writeFile(file, (await readFile(file, 'utf8')).replace("if (url.pathname === '/cost')",
    "if (+url.searchParams.get('subtotal') === " + problem + ") return res.end('paid');\nif (url.pathname === '/cost')"));
  await assert.rejects(runRuntime(dir, env, undefined, profile(runtime)), new RegExp('n=' + problem + ' '));
  await verifyPortReleased(web);
});

test('a failed threshold gives a reproducible input but no response data; mixed markers do not pass', async t => {
  const { dir, web } = await fixture(t);
  const value = good();
  value.boundary.at = 51;
  await assert.rejects(runRuntime(dir, env, undefined, profile(value)), /Reproduce with n=50/);
  await verifyPortReleased(web);
  value.boundary.path = '/mixed?n={n}';
  await assert.rejects(runRuntime(dir, env, undefined, profile(value)), /Reproduce with n=50/);
  await verifyPortReleased(web);
});

test('HTTP assertions reject unexpected redirects, oversized responses and missing text', async t => {
  const { dir, web } = await fixture(t);
  for (const [check, message] of [
    [{ path: '/redirect', status: 200 }, /received HTTP 302/],
    [{ path: '/big', status: 200 }, /size limit/],
    [{ path: '/not-found', status: 404, contains: 'private marker' }, /expected response text/],
  ]) {
    await assert.rejects(runRuntime(dir, env, undefined, profile({ ...good(), checks: [check] })), error => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /private marker|redacted body|not-found/);
      return true;
    });
    await verifyPortReleased(web);
  }
});

test('cancellation closes a hanging runtime', async t => {
  const { dir, web } = await fixture(t);
  const controller = new AbortController();
  const config = profile({ ...good(), checks: [{ path: '/hang', status: 200 }] });
  const done = assert.rejects(runRuntime(dir, env, controller.signal, config), /canceled/);
  for (let i = 0; i < 100; i++) {
    if (await readFile(join(web, 'port'), 'utf8').catch(() => '')) break;
    await delay(25);
  }
  controller.abort();
  await done;
  await verifyPortReleased(web);
});

test('a hard-linked entry cannot be run', async t => {
  const { dir, web } = await fixture(t);
  try {
    await link(join(web, 'server.mjs'), join(web, 'linked.mjs'));
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM' && process.env.FOUNDRY_TEST_SANDBOX !== '1')
      return t.skip('Hard-link creation denied in quick check; required by full verification.');
    throw error;
  }
  await assert.rejects(runRuntime(dir, env, undefined, profile(good())), /missing or linked/);
});

// Opt in with FOUNDRY_TEST_BROWSER=1 and node --test test/runtime-checks.test.mjs.
// Requires Playwright >=1.48 resolvable by the host and its matching managed Chromium.
const installed = (() => {
  try { return createRequire(import.meta.url).resolve('playwright'); } catch { return false; }
})();
const browser = { path: '/shop', click: 'Review', text: 'Cart ready', screenshot: true };

if (!installed) test('an unavailable browser driver blocks verification and closes the app', async t => {
  const { dir, web } = await fixture(t);
  await assert.rejects(runRuntime(dir, env, undefined, profile({ ...good(), browser })), /Playwright 1\.48/);
  await verifyPortReleased(web);
});

if (process.env.FOUNDRY_TEST_BROWSER === '1') test('managed Chromium verifies a click, saves evidence and refuses redirects', async t => {
  assert.ok(installed, 'Install Playwright and its managed Chromium on the Foundry host.');
  const { dir, web } = await fixture(t);
  const artifactDir = join(dir, 'private', 'evidence');
  const run = changes => {
    const config = profile({ ...good(), browser: { ...browser, ...changes } });
    return verifyProject(dir, config, undefined, {
      runtime: (cwd, isolated, signal) => runRuntime(cwd, isolated, signal, config, { artifactDir }),
    });
  };
  const { runtime } = await run({});
  assert.equal(runtime.ok, true);
  assert.equal(runtime.tests, 12);
  assert.match(runtime.output, /browser passed/);
  assert.equal(runtime.artifacts.length, 1);
  const [name] = runtime.artifacts;
  assert.match(name, /^runtime-[a-f0-9-]{36}\.png$/);
  const bytes = await readFile(join(artifactDir, name));
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  await assert.rejects(run({ text: 'Review' }), /already visible/);
  await assert.rejects(run({ path: '/redirect' }), /Browser check failed/);
  assert.deepEqual(await readdir(artifactDir), [name]);
  await assert.rejects(readFile(join(web, 'port')), { code: 'ENOENT' });
});
