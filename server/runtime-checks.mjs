import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { boundaryInputs, validateRuntime } from '../shared/runtime-checks.mjs';
import { dotnetPath } from './verification.mjs';

const windows = process.platform === 'win32';
const loopback = '127.0.0.1';
const MiB = 1024 * 1024;
const safe = message => Object.assign(Error(message), { runtimeCheck: true });
const fromHost = createRequire(import.meta.url);

async function localPort() {
  const server = createServer();
  server.listen(0, loopback);
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(done => server.close(done));
  return port;
}

// Validate the built output too. A build can create links not present at intake.
async function member(root, name, directory = false) {
  const file = resolve(root, name);
  const child = relative(root, file);
  if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) throw Error();
  let current = root;
  for (const part of name.split('/')) {
    if (directory && part === '.' && name === '.') continue;
    current = join(current, part);
    const stat = await lstat(current);
    if (current !== file || directory) {
      if (!stat.isDirectory()) throw Error();
    } else if (!stat.isFile() || stat.nlink !== 1) throw Error();
  }
  return file;
}

async function stop(child, closed) {
  if (!child.pid) return;
  if (!windows) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  } else if (child.exitCode === null && child.signalCode === null) {
    await new Promise(done => {
      execFile(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 5000 }, error => {
          if (error) child.kill('SIGKILL');
          done();
        });
    });
  }
  const stopped = await Promise.race([closed.then(() => true), delay(5000, false, { ref: false })]);
  if (!stopped) throw safe('Runtime application did not stop. Review local processes before retrying.');
}

// Fixed destination. No redirects, proxies or process logs. A response is bounded
// even if it is chunked, has no Content-Length, or never terminates.
function request(port, path, signal, max = MiB) {
  return new Promise((resolve, reject) => {
    const req = get({
      hostname: loopback, port, path, agent: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    }, res => {
      let length = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', bytes => {
        length += bytes.length;
        if (length > max) res.destroy(safe('Runtime response exceeds its size limit.'));
        else chunks.push(bytes);
      });
      res.once('end', () => resolve({
        status: res.statusCode, contentType: res.headers['content-type'], body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
  });
}

async function firstResponse(port, path, signal) {
  const end = Date.now() + 12000;
  do {
    try { return await request(port, path, signal); }
    catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error;
      await delay(100, undefined, { signal });
    }
  } while (Date.now() < end);
  throw safe('Runtime startup timed out. Bind to HOST and PORT or the supplied ASP.NET Core URL.');
}

async function checkBrowser(spec, port, env, signal) {
  // Resolve from the host installation, never from the candidate project.
  let chromium;
  try {
    ({ chromium } = fromHost('playwright'));
  } catch {
    throw safe('Browser checks need Playwright 1.48+ and its managed Chromium on the Foundry host.');
  }
  const origin = 'http://' + loopback + ':' + port;
  signal.throwIfAborted();
  const browser = await chromium.launch({ headless: true, env, timeout: 10000, chromiumSandbox: true })
    .catch(() => { throw safe('Could not launch the Playwright-managed Chromium browser.'); });
  const close = () => browser.close().catch(() => {});
  const abort = () => { void close(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    if (!context.routeWebSocket) throw safe('Browser checks require Playwright 1.48 or newer.');
    context.setDefaultTimeout(5000);
    await context.routeWebSocket('**/*', socket => socket.close());
    // A read-only UI smoke check: fulfill requests from our exact local origin
    // rather than letting browser requests follow a redirect to another host.
    let count = 0;
    await context.route('**/*', async route => {
      try {
        const req = route.request(), url = new URL(req.url());
        if (req.method() !== 'GET' || url.origin !== origin || ++count > 128) throw Error();
        const result = await request(port, url.pathname + url.search, signal, 8 * MiB);
        if (result.status >= 300 && result.status < 400) throw Error();
        await route.fulfill(result);
      } catch { await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const response = await page.goto(origin + spec.path, { waitUntil: 'domcontentloaded' });
    if (!response?.ok()) throw Error();
    const target = page.getByText(spec.text, { exact: true });
    if (spec.click) {
      const button = page.getByRole('button', { name: spec.click, exact: true });
      await button.waitFor({ state: 'visible' });
      if (await target.isVisible()) throw safe('Browser target was already visible before the click.');
      await button.click();
    }
    await target.waitFor({ state: 'visible' });
    if (new URL(page.url()).origin !== origin) throw Error();
    if (spec.screenshot) return await page.screenshot({ type: 'png', animations: 'disabled' });
  } catch (error) {
    if (error.runtimeCheck) throw error;
    throw safe('Browser check failed. Check the local GET route, optional button and exact visible text.');
  } finally {
    signal.removeEventListener('abort', abort);
    await close();
  }
}

export async function runRuntime(dir, env, signal, profile, { artifactDir } = {}) {
  const { runtime, kind } = profile;
  validateRuntime(runtime, kind);
  if (!runtime) throw Error('No runtime checks configured.');
  signal?.throwIfAborted();
  const started = Date.now();
  const exited = new AbortController();
  const timeout = AbortSignal.timeout(45000);
  const cancel = AbortSignal.any([timeout, exited.signal, ...(signal ? [signal] : [])]);
  const entry = await member(dir, runtime.entry).catch(() => {
    throw safe('Runtime entry missing or linked. Check the built output path.');
  });
  const cwd = await member(dir, dirname(profile.project || 'package.json').replaceAll('\\', '/'), true)
    .catch(() => { throw safe('Runtime project directory unavailable.'); });
  const port = await localPort();
  const url = 'http://' + loopback + ':' + port;
  const applicationEnv = {
    ...env, HOST: loopback, PORT: String(port), NODE_ENV: 'test',
    ASPNETCORE_URLS: url, ASPNETCORE_ENVIRONMENT: 'Testing', DOTNET_ENVIRONMENT: 'Testing',
  };
  cancel.throwIfAborted();
  if (kind === 'dotnet' && !dotnetPath) throw safe('Runtime requires the installed dotnet executable.');
  const child = spawn(kind === 'node' ? process.execPath : dotnetPath,
    kind === 'node' ? ['--', entry] : [entry, '--urls', url], {
      cwd, env: applicationEnv, stdio: 'ignore', windowsHide: true, detached: !windows, shell: false,
    });
  const closed = new Promise(done => child.once('close', done));
  child.once('exit', () => exited.abort());
  child.once('error', () => exited.abort());
  const status = [], cases = [], artifacts = [];
  try {
    for (const [i, check] of runtime.checks.entries()) {
      const result = await (i === 0 ? firstResponse : request)(port, check.path, cancel);
      const label = 'Runtime HTTP check ' + (i + 1);
      if (result.status !== check.status) throw safe(label + ' received HTTP ' + result.status + '.');
      if (check.contains && !result.body.toString().includes(check.contains))
        throw safe(label + ' did not find the expected response text.');
      status.push(result.status);
    }
    const { boundary, browser } = runtime;
    if (boundary) {
      for (const n of boundaryInputs(boundary.at, boundary.sample)) {
        const { status, body } = await request(port, boundary.path.replace('{n}', String(n)), cancel);
        const below = n < boundary.at;
        const value = body.toString();
        if (status !== 200 || !value.includes(below ? boundary.below : boundary.from) ||
          value.includes(below ? boundary.from : boundary.below))
          throw safe('Runtime boundary mismatch. Reproduce with n=' + n + ' (HTTP ' + status + ').');
        cases.push(n);
      }
    }
    if (browser) {
      const image = await checkBrowser(browser, port, env, cancel);
      if (image && artifactDir) {
        if (image.length > 4 * MiB) throw safe('Runtime screenshot exceeded 4 MiB.');
        const file = 'runtime-' + randomUUID() + '.png';
        await mkdir(artifactDir, { recursive: true });
        await writeFile(join(artifactDir, file), image, { flag: 'wx', mode: 0o600, signal: cancel });
        artifacts.push(file);
      }
    }
    cancel.throwIfAborted();
    const tests = status.length + cases.length + Number(!!browser);
    const output = 'HTTP: ' + status.join(', ') + (cases.length ? ' · ' + cases.length + ' boundary cases' : '') +
      (browser ? ' · browser passed' : '');
    return { ok: true, output, tests, status, cases, artifacts, durationMs: Date.now() - started };
  } catch (error) {
    if (signal?.aborted) throw safe('Runtime verification canceled.');
    if (timeout.aborted) throw safe('Runtime verification exceeded 45 seconds.');
    if (exited.signal.aborted) throw safe('Runtime application stopped before verification completed.');
    if (error.runtimeCheck) throw error;
    throw safe('Runtime request failed or timed out. Check startup, binding and local dependencies.');
  } finally {
    await stop(child, closed);
  }
}
