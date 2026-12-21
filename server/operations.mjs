import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { allNodes, byId, ensure, validateStart, validText } from '../shared/blueprint.mjs';
import { benchmarkPair, validateCases } from '../shared/benchmarks.mjs';
import { resolveSource } from './workspace.mjs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, value) => {
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2));
  renameSync(path + '.tmp', path);
};
const now = () => new Date().toISOString();
export function userTask(body) {
  const { factoryId, revision, brief, criteria, mode, sourceRevision } = body;
  if (sourceRevision)
    ensure(
      typeof sourceRevision === 'string' && /^(?:starter-v1|[a-f0-9]{40,64})$/.test(sourceRevision),
      'Invalid source revision.',
    );
  return { factoryId, revision, brief, criteria, mode, sourceRevision };
}
// Queued work stores the exact workflow and the specific agents used. Draft
// edits or later changes to a shared role cannot change a queued dispatch.
export class Operations {
  constructor(engine, resolve = resolveSource) {
    this.engine = engine;
    this.resolve = resolve;
    this.versions = join(engine.root, 'versions');
    this.queueFile = join(engine.root, 'queue.json');
    mkdirSync(this.versions, { recursive: true });
    this.items = existsSync(this.queueFile) ? read(this.queueFile) : [];
    this.running = false;
    // A run may have reached disk before dispatch removed its queue entry.
    const dispatched = new Set(engine.history?.map(run => run.queuedId).filter(Boolean));
    const pending = this.items.filter(item => !dispatched.has(item.id));
    if (pending.length !== this.items.length) {
      this.items = pending;
      this.persist();
    }
    for (const item of this.items)
      if (item.dispatching) {
        item.blocked = 'The server stopped during dispatch. Check run history before trying again.';
        item.dispatching = false;
      }
    this.record();
  }
  record() {
    const config = this.engine.config;
    const path = join(this.versions, config.revision + '.json');
    if (!existsSync(path)) save(path, { time: now(), config });
    return config;
  }
  saveConfig(data) {
    const { revision, agents, factories, blocks, cases } = data;
    validateCases(cases);
    if (blocks !== undefined) {
      ensure(Array.isArray(blocks) && blocks.length <= 40, 'Save up to 40 blocks.');
      for (const b of blocks) {
        validText(b.name, 'Block name', 60);
        validText(b.id, 'Block id', 64);
        ensure(
          Array.isArray(b.layers) &&
            b.layers.every((l) => Array.isArray(l.nodes)) &&
            Array.isArray(b.edges) &&
            Array.isArray(b.agents),
          'Invalid block.',
        );
      }
    }
    const next = this.engine.save({ revision, agents, factories, blocks, cases });
    this.record();
    return next;
  }
  version(revision) {
    ensure(Number.isSafeInteger(revision) && revision > 0, 'Invalid version.');
    const path = join(this.versions, revision + '.json');
    ensure(existsSync(path), 'Version not available.');
    return read(path);
  }
  listVersions() {
    return readdirSync(this.versions)
      .filter((f) => /^\d+\.json$/.test(f))
      .map((file) => Number(file.split('.')[0]))
      .sort((a, b) => b - a)
      .map((revision) => {
        const { time, config, label } = this.version(revision);
        return {
          revision,
          time,
          label,
          factories: config.factories.map((f) => ({ id: f.id, name: f.name, nodes: allNodes(f).length })),
          agents: config.agents.length,
        };
      });
  }
  publish({ revision, label }) {
    validText(label, 'Version name', 80);
    const snapshot = this.version(revision);
    snapshot.label = label.trim();
    save(join(this.versions, revision + '.json'), snapshot);
    return this.listVersions();
  }
  canDispatch(item) {
    const { active, parked } = this.engine;
    if (!active) return this.engine.canStart(item.snapshot.factory);
    if (active.r.status !== 'waiting' || parked.size >= 8) return false;
    const key = this.engine.projectKey(item.snapshot.factory);
    return [active, ...parked.values()].every((j) => this.engine.projectKey(j.r.factory) !== key);
  }
  state() {
    return {
      running: this.running,
      items: this.items.map(({ task, snapshot, baseline, ...item }) => ({
        eligible: this.canDispatch({ snapshot }),
        ...item,
        mode: task.mode,
        brief: task.brief,
        criteria: task.criteria,
        sourceRevision: task.sourceRevision,
        revision: task.revision,
        factoryId: task.factoryId,
        name: snapshot.factory.name,
        source: snapshot.factory.source,
        commands: allNodes(snapshot.factory)
          .filter((n) => n.type === 'check' && n.checks.includes('command'))
          .map((n) => n.argv),
      })),
    };
  }
  persist() {
    save(this.queueFile, this.items);
  }
  async prepare(body, config, baseline) {
    const task = userTask(body);
    ensure(config.revision === task.revision, 'Configuration changed. Reload before queuing.');
    const factory = byId(config.factories, task.factoryId);
    ensure(factory, 'Factory not found.');
    ensure(['preview', 'live'].includes(task.mode), 'Choose a run mode.');
    validateStart(factory, task.brief, task.criteria, config.agents);
    const agents = config.agents.filter((a) => allNodes(factory).some((n) => n.agentId === a.id));
    const snapshot = structuredClone({ factory, agents, revision: config.revision });
    const sourceRevision =
      task.mode === 'live' ? await this.resolve(factory.source, factory.ref || 'HEAD') : undefined;
    if (task.sourceRevision && task.mode === 'live')
      ensure(task.sourceRevision === sourceRevision, 'Source changed after preflight. Inspect it again.');
    task.sourceRevision = sourceRevision;
    const schedule = body.notBefore ? new Date(body.notBefore).toISOString() : null;
    return { id: randomUUID(), created: now(), task, snapshot, baseline, notBefore: schedule };
  }
  append(entries) {
    ensure(this.items.length + entries.length <= 100, 'Queue limit reached (100).');
    for (const { task, notBefore } of entries)
      ensure(
        !this.items.some((i) => JSON.stringify(i.task) === JSON.stringify(task) && i.notBefore === notBefore),
        'This exact task is already queued.',
      );
    const next = [...this.items, ...entries];
    save(this.queueFile, next);
    this.items = next;
    this.tick();
    return this.state();
  }
  async enqueue(body, baseline) {
    const entry = await this.prepare(body, this.engine.config, baseline);
    ensure(
      !this.running || body.dispatchIfRunning === true,
      'Queue is already processing. Pause it first or confirm dispatch when eligible.',
    );
    return this.append([entry]);
  }
  async pair({ factoryId, brief, criteria, mode, revisions }) {
    ensure(!this.running, 'Pause the queue before adding a comparison.');
    ensure(Array.isArray(revisions) && revisions.length === 2, 'Choose two workspace versions.');
    const snapshots = revisions.map((v) => this.version(v).config);
    benchmarkPair({ id: 'pair', name: 'Comparison', brief, criteria }, factoryId, snapshots, mode);
    const entries = await Promise.all(
      snapshots.map((config) =>
        this.prepare({ factoryId, revision: config.revision, brief, criteria, mode }, config),
      ),
    );
    ensure(
      entries[0].task.sourceRevision === entries[1].task.sourceRevision,
      'The two versions resolve to different commits. Choose matching source revisions.',
    );
    ensure(!this.running, 'Queue started. Pause it and try again.');
    return this.append(entries);
  }
  tick() {
    if (!this.running) return;
    if (!this.items.length) {
      this.running = false;
      return;
    }
    const item = this.items.find(
      (i) => !i.blocked && this.canDispatch(i) && (!i.notBefore || Date.parse(i.notBefore) <= Date.now()),
    );
    if (item) this.dispatch(item);
    else if (this.items.every((i) => i.blocked)) this.running = false;
  }
  dispatch(item) {
    ensure(!this.engine.history?.some(run => run.queuedId === item.id), 'This entry already has a run.');
    ensure(this.canDispatch(item), 'Another task is using this project or the worker is busy. Finish it first.');
    item.dispatching = true;
    this.persist();
    let run;
    try {
      if (this.engine.active) this.engine.park();
      run = this.engine.start({
        ...item.task,
        baseline: item.baseline,
        snapshot: item.snapshot,
        queuedId: item.id,
      });
      this.items = this.items.filter((i) => i !== item);
    } catch (e) {
      item.dispatching = false;
      item.blocked = e.message;
      if (this.engine.history?.some(record => record.queuedId === item.id))
        this.items = this.items.filter(i => i !== item);
      this.running = false;
    }
    this.persist();
    if (!this.items.length) this.running = false;
    return run;
  }
  command({ action, id, entries }) {
    if (action === 'pause') this.running = false;
    else if (action === 'start') {
      ensure(this.items.length, 'Nothing is queued.');
      if (entries !== undefined)
        ensure(
          JSON.stringify(entries) === JSON.stringify(this.items.map((i) => i.id)),
          'The queue changed. Review the current tasks before starting.',
        );
      this.running = true;
    } else {
      const index = this.items.findIndex((i) => i.id === id);
      ensure(index >= 0, 'Queue entry no longer exists.');
      const item = this.items[index];
      if (action === 'remove') this.items.splice(index, 1);
      else if (action === 'first') {
        this.items.splice(index, 1);
        this.items.unshift(item);
      } else if (action === 'run') {
        const run = this.dispatch(item);
        ensure(run, item.blocked || 'Could not start this entry.');
        return { ...this.state(), runId: run.id };
      } else throw Error('Unknown queue action.');
    }
    this.persist();
    this.tick();
    return this.state();
  }
}
