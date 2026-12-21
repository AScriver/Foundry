import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { allNodes, byId, ensure, validateStart, validText, verifiedProfile } from '../shared/blueprint.mjs';
import { benchmarkPair, validateCases } from '../shared/benchmarks.mjs';
import { writeState as save } from './state-file.mjs';
import { resolveSource } from './workspace.mjs';
import { dependency, intake } from './intake.mjs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const now = () => new Date().toISOString();
function profileReady({ task, snapshot, baseline }) {
  const profile = snapshot.factory.verification;
  return (
    !profile ||
    task.mode !== 'live' ||
    (baseline?.status === 'passed' &&
      verifiedProfile(baseline.projectVerification, profile, task.sourceRevision))
  );
}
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
    const dispatched = new Set(engine.history?.map((run) => run.queuedId).filter(Boolean));
    const pending = this.items.filter((item) => !dispatched.has(item.id));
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
    // Snapshot the legacy revision before granting each Git workflow its
    // own profile. Never rewrite a version or rebind an existing queue.
    if (engine.save && engine.config.projects === undefined && engine.config.factories.some(f => f.source))
      this.saveConfig(engine.config);
  }
  record() {
    const config = this.engine.config;
    const path = join(this.versions, config.revision + '.json');
    if (!existsSync(path)) save(path, { time: now(), config });
    return config;
  }
  saveConfig(data) {
    // Undo/redo restores a server-recorded workspace, never a client-supplied
    // exemption from the normal project switch checks.
    const restoring = data.restoreRevision !== undefined;
    if (restoring) data = { ...this.version(data.restoreRevision).config, revision: data.revision };
    const { revision, agents, factories, blocks, cases, projects = [], bindings = [] } = data;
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
    const next = this.engine.save({ revision, agents, factories, blocks, cases, projects, bindings }, restoring);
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
    if (dependency(this, item)) return false;
    if (!profileReady(item)) return false;
    if (this.engine.canQueue) return this.engine.canQueue(item.snapshot.factory, item.task.mode);
    const { active, parked } = this.engine;
    if (!active) return this.engine.canStart(item.snapshot.factory);
    if (active.r.status !== 'waiting' || parked.size >= 8) return false;
    const key = this.engine.projectKey(item.snapshot.factory);
    return [active, ...parked.values()].every((j) => this.engine.projectKey(j.r.factory) !== key);
  }
  state() {
    return {
      running: this.running,
      parallelLimit: this.engine.parallelLimit || 1,
      allowSameProject: this.engine.allowSameProject === true,
      items: this.items.map(({ task, snapshot, baseline, ...item }) => ({
        ...item,
        eligible: this.canDispatch({ task, snapshot, baseline, ...item }),
        dependency: dependency(this, { task, ...item }),
        ref: snapshot.factory.ref,
        scope: structuredClone(snapshot.factory.scope),
        verification: structuredClone(snapshot.factory.verification),
        mode: task.mode,
        brief: task.brief,
        criteria: task.criteria,
        sourceRevision: task.sourceRevision,
        revision: task.revision,
        factoryId: task.factoryId,
        name: snapshot.factory.name,
        projectName: snapshot.factory.projectName,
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
    for (const entry of entries) {
      if (!entry.plan?.after)
        ensure(
          profileReady(entry),
          'Run a trusted project baseline on this exact revision before queuing a live task.',
        );
    }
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
  intake(body, resolveBaseline) {
    return intake(this, body, resolveBaseline);
  }
  async pair({ factoryId, brief, criteria, mode, revisions, baselineIds }, resolveBaseline) {
    ensure(!this.running, 'Pause the queue before adding a comparison.');
    ensure(Array.isArray(revisions) && revisions.length === 2, 'Choose two workspace versions.');
    const snapshots = revisions.map((v) => this.version(v).config);
    const { sides } = benchmarkPair({ id: 'pair', name: 'Comparison', brief, criteria }, factoryId, snapshots, mode);
    const entries = await Promise.all(
      snapshots.map((config) =>
        this.prepare({ factoryId, revision: config.revision, brief, criteria, mode }, config),
      ),
    );
    ensure(
      entries[0].task.sourceRevision === entries[1].task.sourceRevision,
      'The two versions resolve to different commits. Choose matching source revisions.',
    );
    // Recheck each baseline against the saved version and freshly resolved commit,
    // never the current draft or a client-supplied verification result.
    const used = new Set();
    for (const [index, side] of sides.entries()) {
      if (!side.needsBaseline) continue;
      const baselineId = Array.isArray(baselineIds) && baselineIds.length === 2 && baselineIds[index];
      ensure(
        typeof baselineId === 'string' && baselineId && !used.has(baselineId) && resolveBaseline,
        'Run a separate trusted baseline for v' + revisions[index] + ' before queuing this comparison.',
      );
      used.add(baselineId);
      const entry = entries[index];
      entry.baseline = resolveBaseline({
        baselineId, factory: entry.snapshot.factory, sourceRevision: entry.task.sourceRevision,
      });
    }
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
    else if (
      this.items.every((i) => {
        const wait = dependency(this, i);
        return (
          i.blocked ||
          (wait &&
            (i.task.mode === 'live' ||
              ['queued', 'failed', 'interrupted', 'stopped', 'rejected'].includes(wait.status)))
        );
      })
    )
      this.running = false;
  }
  dispatch(item) {
    ensure(!dependency(this, item), 'This step must wait for its predecessor.');
    ensure(!this.engine.history?.some((run) => run.queuedId === item.id), 'This entry already has a run.');
    ensure(
      this.canDispatch(item),
      'Another task is using this project or the worker is busy. Finish it first.',
    );
    item.dispatching = true;
    this.persist();
    let run;
    try {
      if (!this.engine.canQueue && this.engine.active) this.engine.park();
      run = this.engine.start({
        ...item.task,
        baseline: item.baseline,
        snapshot: item.snapshot,
        queuedId: item.id,
        plan: item.plan,
      });
      this.items = this.items.filter((i) => i !== item);
    } catch (e) {
      item.dispatching = false;
      item.blocked = e.message;
      if (this.engine.history?.some((record) => record.queuedId === item.id))
        this.items = this.items.filter((i) => i !== item);
      this.running = false;
    }
    this.persist();
    if (!this.items.length) this.running = false;
    return run;
  }
  command({ action, id, entries, limit, allowSameProject }) {
    if (action === 'start' || action === 'run') {
      if (limit !== undefined)
        ensure(limit === (this.engine.parallelLimit || 1), 'Worker slots changed. Review the queue again.');
      if (allowSameProject !== undefined)
        ensure(
          allowSameProject === (this.engine.allowSameProject === true),
          'Project concurrency changed. Review the queue again.',
        );
    }
    if (action === 'pause') this.running = false;
    else if (action === 'parallel') {
      ensure(!this.running, 'Pause the queue before changing worker slots.');
      ensure(Number.isInteger(limit) && limit >= 1 && limit <= 3, 'Choose 1–3 worker slots.');
      ensure(
        allowSameProject === undefined || typeof allowSameProject === 'boolean',
        'Confirm whether the queued tasks are independent.',
      );
      ensure(limit > 1 || !allowSameProject, 'Select two or three slots for independent runs.');
      if (this.engine.active || this.engine.parked?.size) {
        const current = this.engine.parallelLimit || 1;
        const same = this.engine.allowSameProject === true;
        ensure(
          !this.items.length &&
            (!same || allowSameProject) &&
            (limit > current || (limit === current && !same && allowSameProject)),
          'While work is active, only increase capacity with an empty, paused queue. Finish active work to reduce it.',
        );
      }
      this.engine.parallelLimit = limit;
      this.engine.allowSameProject = allowSameProject === true;
    } else if (action === 'start') {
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
      if (action === 'remove') {
        ensure(
          !this.items.some((i) => i.plan?.after === id),
          'Remove dependent steps first, starting at the end.',
        );
        this.items.splice(index, 1);
      } else if (action === 'first') {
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
