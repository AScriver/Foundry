import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, lstat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FactoryEngine } from './engine.mjs';
import { detectCodex } from './codex.mjs';
import { ensure } from '../shared/blueprint.mjs';
import { Operations, userTask } from './operations.mjs';
import { Observations } from './observations.mjs';
import { Improvements } from './improvements.mjs';
import { Delivery, readIssue } from './delivery.mjs';
import { preflight } from './preflight.mjs';
import { selfProject } from './self-project.mjs';
import { committedTests } from './workspace.mjs';
import { Baselines } from './baselines.mjs';
import { summarizeRun } from '../shared/metrics.mjs';
const base = fileURLToPath(new URL('../', import.meta.url));
const port = 4319;
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const nonce = randomUUID();
const baselines = new Baselines();
const metricsCache = new Map();
function metrics(record) {
  const prior = metricsCache.get(record.id);
  if (record.finished && prior?.finished === record.finished) return prior.summary;
  const summary = summarizeRun(engine.get(record.id));
  if (record.finished) metricsCache.set(record.id, { finished: record.finished, summary });
  return summary;
}
function recordedBaseline(data) {
  if (!data.baselineId) return;
  const factory = engine.config.factories.find((f) => f.id === data.factoryId);
  ensure(data.mode === 'live' && factory, 'Only live runs can use a baseline.');
  return baselines.resolve({ factory, baselineId: data.baselineId, sourceRevision: data.sourceRevision });
}
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};
let engine, operations, delivery, improvements, observations, loop;
async function body(req) {
  ensure(req.headers['content-type'] === 'application/json', 'Expected JSON.');
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk;
    ensure(data.length <= 2_000_000, 'Request too large.');
  }
  return JSON.parse(data);
}
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const send = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  try {
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers['sec-fetch-site'] &&
        !['none', 'same-origin'].includes(req.headers['sec-fetch-site']) &&
        req.headers['sec-fetch-mode'] !== 'navigate')
    )
      return send({ error: 'Local requests only.' }, 403);
    const path = new URL(req.url, origin).pathname;
    if (req.method === 'GET') {
      if (path === '/api/health') return send({ app: 'foundry-local', version: 1 });
      if (path === '/api/metrics') return send(engine.history.map(metrics));
      if (path === '/api/improvements') return send(improvements.list());
      if (path === '/api/queue') return send(operations.state());
      if (path === '/api/observations') return send(observations.state());
      if (path === '/api/versions') return send(operations.listVersions());
      if (/^\/api\/versions\/\d+$/.test(path)) return send(operations.version(Number(path.split('/').at(-1))));
      if (path === '/api/state')
        return send({
          nonce,
          cli: await detectCodex(),
          config: engine.config,
          history: engine.history,
          queue: operations.state(),
          active: engine.active ? engine.publicRun(engine.active.r.id) : null,
          workers: engine.workers().map(({r}) => ({
            id: r.id, name: r.factory.name, brief: r.brief, step: r.step, status: r.status,
            mode: r.mode, criteria: r.criteria, layer: r.factory.layers[r.step]?.name,
            layers: r.factory.layers.length, tokens: r.tokensUsed,
          })),
          pending: [...engine.parked.values()].map(({ r }) => ({
            id: r.id,
            name: r.factory.name,
            brief: r.brief,
            mode: r.mode,
            revision: r.revision,
            status: r.status,
          })),
        });
      const shot = path.match(/^\/api\/runs\/([a-f0-9-]{36})\/(runtime-[a-f0-9-]{36}\.png)$/);
      if (shot) {
        const [, id, name] = shot;
        const r = engine.get(id);
        ensure(Object.values(r.results).some(step => step.projectVerification?.runtime?.artifacts?.includes(name)),
          'No runtime capture for this attempt.');
        const file = join(engine.root, 'runs', id, name);
        const stat = await lstat(file);
        ensure(stat.isFile() && stat.nlink === 1 && stat.size <= 8 * 1024 * 1024, 'Invalid capture.');
        const bytes = await readFile(file);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(bytes);
      }
      const match = path.match(/^\/api\/runs\/([a-f0-9-]{36})(?:\/(report|patch))?$/);
      if (match) {
        const [, id, kind] = match;
        if (!kind) return send(engine.publicRun(id));
        const file = engine.artifact(id, kind);
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + file.name + '"',
        });
        return res.end(file.data);
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      if (/^[\w.-]+$/.test(file) && Object.hasOwn(mime, extname(file))) {
        const bytes = await readFile(join(base, 'dist', file)).catch(() => null);
        if (bytes) {
          res.writeHead(200, { 'Content-Type': mime[extname(file)] });
          return res.end(bytes);
        }
      }
    }
    if (req.method === 'POST') {
      if (req.headers['x-foundry'] !== nonce || req.headers.origin !== origin)
        return send({ error: 'Reload Foundry to reconnect.' }, 403);
      const data = await body(req);
      if (path === '/api/observations') return send(observations.act(data));
      if (path === '/api/improvements') return send(await improvements.act(data));
      if (path === '/api/self-project') {
        const factory = engine.config.factories.find((f) => f.id === data.factoryId);
        const target = await selfProject({ installation: base, source: factory?.source });
        return send({ ...target, suites: await committedTests(target) });
      }
      if (path === '/api/verify') return send(await engine.verify(data));
      if (path === '/api/config') return send(operations.saveConfig(data));
      if (path === '/api/versions') return send(operations.publish(data));
      if (path === '/api/runs') return send(engine.start({ ...userTask(data), baseline: recordedBaseline(data) }));
      if (path === '/api/action')
        return send(await engine.action(data.id, data.action, data.gate, data.comment, data.attempt));
      if (path === '/api/retry') return send(await improvements.retryRequest(data));
      if (path === '/api/intake')
        return send(await operations.intake(data, (factory, sourceRevision) =>
          baselines.resolve({baselineId: data.baselineId, factory, sourceRevision})));
      if (path === '/api/queue')
        return send(
          data.action === 'add'
            ? await operations.enqueue(data, recordedBaseline(data))
            : data.action === 'pair'
              ? await operations.pair(data, (request) => baselines.resolve(request))
              : operations.command(data),
        );
      if (path === '/api/preflight') {
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const report = await preflight(data.factory, {
          installation: base,
          repairMemory: engine.repairMemory,
          agents: engine.config.agents,
          runRoot: join(engine.root, 'runs'),
          baseline: data.baseline === true,
          trustHost: data.trustHost === true,
          expectedRevision: data.expectedRevision,
          signal: controller.signal,
        });
        report.baselineId = baselines.remember(data.factory, report);
        return send(report);
      }
      if (path === '/api/issue') return send(await readIssue(data.url));
      if (path === '/api/delivery') {
        ensure(data.action === 'inspect' || !improvements.tracks(engine.get(data.id).queuedId),
          'Promote improvement runs to local branches in Analytics → Improvements.');
        return send(await delivery.perform(data));
      }
      if (path === '/api/shutdown') {
        ensure(!engine.active && !engine.parked.size, 'Finish or stop current runs before closing Foundry.');
        ensure(!delivery.busy.size, 'Wait for the current delivery operation.');
        clearInterval(loop);
        res.on('finish', () => server.close(() => process.exit(0)));
        return send({ closed: true });
      }
    }
    send({ error: 'Not found.' }, 404);
  } catch (e) {
    send({ error: e.message }, 400);
  }
});
server.once('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? 'Port 4319 is already in use. Check ' + origin : e.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  engine = new FactoryEngine(join(base, '.local'), { installation: base });
  operations = new Operations(engine);
  observations = new Observations(engine.root);
  delivery = new Delivery(engine);
  void delivery.recoverPending();
  improvements = new Improvements(engine, operations, delivery, base);
  loop = setInterval(() => {
    try {
      observations.tick();
    } catch (e) {
      console.error('Project signals:', e.message);
    }
    try {
      improvements.scan();
    } catch (e) {
      console.error(e.message);
    }
    try {
      operations.tick();
    } catch (e) {
      operations.running = false;
      console.error(e.message);
    }
  }, 1000);
  detectCodex().catch(() => {});
  console.log('Foundry is running at ' + origin + '   •   Ctrl+C to stop');
});
async function shutdown() {
  clearInterval(loop);
  server.close();
  const jobs = engine ? [...engine.workers(), ...engine.parked.values()] : [];
  for (const job of jobs) job.control('stop');
  await Promise.allSettled(jobs.map((job) => job.done));
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
