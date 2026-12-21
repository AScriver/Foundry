import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { byId, ensure, validText } from '../shared/blueprint.mjs';
import { edgesFor } from '../shared/graph.mjs';
import { summarizeRun } from '../shared/metrics.mjs';
import { improvementSignals } from './signals.mjs';
import { evaluateImprovement } from './improvement-evidence.mjs';
import { StaleCandidateError } from './delivery.mjs';
import { isSelfProject } from './self-project.mjs';
import { preflight } from './preflight.mjs';

function checkTarget(factory, agents) {
  ensure(factory?.source && factory.fullVerification === true && factory.requireApproval === true,
    'Choose a Foundry Git factory with full verification and mandatory approval.');
  const writer = n => n.type === 'agent' && byId(agents, n.agentId)?.access === 'workspace-write';
  const lastWrite = factory.layers.findLastIndex(layer => layer.nodes.some(writer));
  const edges = edgesFor(factory);
  const routes = new Map();
  for (const [index, layer] of factory.layers.entries()) for (const node of layer.nodes) {
    // Mirror incomingFor: all-joins require every source, any-joins may use
    // just one. Multiple edges from a single source are alternatives.
    const incoming = edges.filter(e => e.to === node.id);
    const alternatives = new Map();
    for (const edge of incoming) {
      if (!alternatives.has(edge.from)) alternatives.set(edge.from, []);
      alternatives.get(edge.from).push(edge);
    }
    const groups = node.join === 'any' ? [incoming] : [...alternatives.values()];
    const required = new Set();
    for (const fact of ['write', 'review', 'changes', 'tests', 'approval']) {
      const guarantees = edge => {
        const prior = routes.get(edge.from);
        return prior?.required.has(fact) ||
          (['success', 'yes', 'no'].includes(edge.when) && prior?.passed.has(fact));
      };
      if (groups.some(group => group.length && group.every(guarantees))) required.add(fact);
    }
    const passed = new Set();
    // Only a successful final writer can establish patch ancestry. A later
    // layer alone doesn't make a parallel approval input review that patch.
    if (index === lastWrite && writer(node)) passed.add('write');
    if (index > lastWrite && required.has('write')) {
      if (node.type === 'agent' && node.review && byId(agents, node.agentId)?.access === 'read-only')
        passed.add('review');
      if (node.type === 'check') {
        if (node.checks.includes('changes')) passed.add('changes');
        if (node.checks.some(c => ['tests', 'command'].includes(c))) passed.add('tests');
      }
    }
    if (node.type === 'gate') {
      ensure(index > lastWrite && required.has('write'), 'Require an approval gate after implementation.');
      ensure(required.has('review'), 'Require a blocking read-only reviewer on every approval route.');
      ensure(required.has('changes') && required.has('tests'),
        'Require patch integrity and project tests on every approval route.');
      passed.add('approval');
    }
    if (node.type === 'output') {
      ensure(required.has('approval'), 'Require approval on every delivery route.');
      ensure(node.patch === true, 'Enable the patch artifact on the delivery node before queueing an improvement.');
    }
    routes.set(node.id, { required, passed });
  }
}

export class Improvements {
  constructor(engine, operations, delivery, installation, services = {}) {
    this.engine = engine;
    this.queue = operations;
    this.delivery = delivery;
    this.installation = installation;
    this.identity = services.isSelfProject ?? isSelfProject;
    this.inspect = services.preflight ?? preflight;
    this.file = join(engine.root, 'improvements.json');
    this.items = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
    this.seen = new Map();
    this.scan();
  }

  save(items) {
    writeFileSync(this.file + '.tmp', JSON.stringify(items, null, 2));
    renameSync(this.file + '.tmp', this.file);
    this.items = items;
  }

  scan() {
    const pending = this.engine.history.filter(r => r.mode === 'live' && r.finished &&
      this.seen.get(r.id) !== r.finished);
    if (!pending.length) return;
    const items = structuredClone(this.items);
    let changed = false;
    for (const record of pending) {
      const run = this.engine.get(record.id);
      for (const signal of improvementSignals(run)) {
        const factoryId = run.factory.id;
        let item = items.find(i => i.kind === signal.kind && i.factoryId === factoryId);
        if (!item) {
          const { evidence, ...draft } = signal;
          item = { ...draft, id: randomUUID(), factoryId, factoryName: run.factory.name,
            evidence: [], history: [], version: 0 };
          items.push(item);
        }
        const previous = item.evidence.find(e => e.id === run.id);
        if (previous?.finished === run.finished) continue;
        const { workMs, waitMs, tokens, partial, retries, repairs } = summarizeRun(run);
        const metrics = { workMs, waitMs, tokens, partial, retries, repairs };
        const evidence = { id: run.id, finished: run.finished, status: run.status, detail: signal.evidence, metrics };
        const repeatedWork = previous && item.kind === 'rework' &&
          (retries > previous.metrics.retries || repairs > previous.metrics.repairs);
        if (previous) Object.assign(previous, evidence);
        else item.evidence.push(evidence);
        // A resume reuses the run ID. Its summary still includes earlier attempts:
        // refresh one row, but don't treat recovery as another failed run.
        if (item.resolution && (!previous || run.status === 'failed' || repeatedWork)) {
          item.history.push({ resolution: item.resolution, task: item.task });
          delete item.resolution;
          delete item.task;
        }
        item.version++;
        changed = true;
      }
    }
    if (changed) this.save(items);
    for (const r of pending) this.seen.set(r.id, r.finished);
  }

  tracks(queuedId) {
    return !!queuedId && this.items.some(i => i.task?.queuedId === queuedId ||
      i.history.some(h => h.task?.queuedId === queuedId));
  }

  retryRequest(data) {
    const { queuedId } = this.engine.get(data.id);
    if (this.tracks(queuedId)) {
      ensure(this.items.some(i => !i.resolution && i.task?.queuedId === queuedId),
        'This improvement attempt was superseded or resolved.');
      ensure(!this.busy, 'Another improvement action is in progress.');
    }
    // Engine dispatch publishes the running attempt synchronously, so a
    // subsequent replacement will see a frozen candidate.
    return this.engine.retryRequest(data);
  }

  candidate(task) {
    const queued = this.queue.items.find(q => q.id === task.queuedId);
    const records = this.engine.history.filter(r => r.queuedId === task.queuedId);
    if (records.length > 1) return {
      status: 'blocked', editable: !queued && records.every(r => r.finished),
      runIds: records.map(r => r.id),
      blockers: ['Multiple runs share this queue entry. Finish all runs before authorizing a replacement.'],
    };
    const [record] = records;
    if (!record) return queued
      ? { status: 'queued', blockers: queued.blocked ? [queued.blocked] : [] }
      : { status: 'removed', editable: true };
    const run = this.engine.get(record.id);
    const { eligible, blockers, metrics, patchId } = evaluateImprovement(run);
    const candidate = { runId: record.id, outcome: run.status, metrics, blockers, patchId };
    if (!run.finished) return { ...candidate, status: run.status, blockers: [] };
    if (run.queuedId !== task.queuedId || run.factory.id !== task.factoryId ||
        run.factory.source !== task.source || run.revision !== task.revision ||
        run.sourceRevision !== task.sourceRevision)
      blockers.push('Candidate does not match the frozen task and source revision.');
    if (!blockers.length) {
      try {
        const patch = this.engine.artifact(run.id, 'patch').data;
        if (!patch || createHash('sha256').update(patch).digest('hex') !== patchId)
          blockers.push('Reviewed patch is missing or changed.');
      } catch (e) {
        blockers.push(e.message);
      }
    }
    const receipt = this.delivery.receipt(record.id);
    if (receipt.pending) return { ...candidate, status: 'blocked', editable: false,
      blockers: [...blockers, 'Local branch creation is unconfirmed. Verify ' + receipt.pending.branch + ' and restart Foundry to reconcile.'] };
    if (!receipt.commit && task.deliveryBlocker) blockers.push(task.deliveryBlocker);
    if (receipt.commit && (receipt.patchId !== patchId || !receipt.branch))
      blockers.push('Delivery receipt does not match this patch.');
    if (!eligible || blockers.length) return { ...candidate, status: 'blocked', editable: !queued };
    if (receipt.commit) return { ...candidate, status: 'branch-ready', receipt };
    return { ...candidate, status: 'eligible' };
  }

  view(item) {
    const state = item.task ? this.candidate(item.task) : { status: 'draft', editable: true };
    if (item.resolution) Object.assign(state, { status: item.resolution.status, editable: false });
    return { ...item, ...state, count: item.evidence.length };
  }

  list() {
    return { items: this.items.map(item => this.view(item)), running: this.queue.running,
      revision: this.engine.config.revision };
  }

  async enqueue(item, { factoryId, brief, criteria, revision }, update) {
    const config = this.engine.config;
    ensure(!this.queue.running, 'Pause the queue first.');
    ensure(revision === config.revision, 'Configuration changed. Reload Foundry.');
    const factory = byId(config.factories, factoryId);
    checkTarget(factory, config.agents);
    ensure(await this.identity({ installation: this.installation, source: factory.source }),
      'Select a local Foundry worktree.');
    const report = await this.inspect(factory, { installation: this.installation,
      runRoot: join(this.engine.root, 'runs'), baseline: true });
    ensure(report.ok && report.baseline?.status === 'passed' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(report.revision),
      report.errors?.join(' ') || 'A passing baseline on a Git revision is required.');
    const entry = await this.queue.prepare({ factoryId, brief, criteria, revision, mode: 'live',
      sourceRevision: report.revision }, config, report.baseline);
    ensure(!this.queue.running && this.engine.config.revision === revision,
      'Queue started or configuration changed. Review again.');
    const state = this.view(item);
    ensure(state.editable, 'Candidate is active again.');
    // Write ahead: a crash before append looks like a removed task, never an orphan dispatch.
    const previous = this.items;
    update({
      brief, criteria,
      history: item.task ? [...item.history, { task: item.task, runId: state.runId, runIds: state.runIds }] : item.history,
      task: { queuedId: entry.id, factoryId, revision, source: factory.source, sourceRevision: report.revision },
    });
    try {
      this.queue.append([entry]);
    } catch (error) {
      if (!this.queue.items.includes(entry)) this.save(previous);
      throw error;
    }
  }

  async act(data) {
    ensure(!this.busy, 'Another improvement action is in progress.');
    this.busy = true;
    try {
      this.scan();
      const item = byId(this.items, data.id);
      ensure(item && item.version === data.version, 'Finding changed. Refresh Improvements.');
      const state = this.view(item);
      const update = changes => {
        const current = byId(this.items, item.id);
        ensure(current.version === item.version, 'New evidence arrived. Refresh Improvements.');
        this.save(this.items.map(i => i === current ? { ...i, ...changes, version: i.version + 1 } : i));
      };
      const { action, brief, criteria, note } = data;
      if (action === 'promote') {
        ensure(state.status === 'eligible', state.blockers?.join(' ') || 'No eligible candidate.');
        ensure(data.patchId === state.patchId && data.runId === state.runId, 'Candidate changed. Refresh Improvements.');
        ensure(await this.identity({ installation: this.installation, source: item.task.source }),
          'The candidate source is not a local Foundry worktree.');
        const fresh = this.view(item);
        ensure(fresh.status === 'eligible' && fresh.patchId === data.patchId && fresh.runId === data.runId,
          fresh.blockers?.join(' ') || 'Candidate changed.');
        // Delivery owns the durable receipt; read it back even after an interrupted response.
        try {
          await this.delivery.perform({ id: fresh.runId, action: 'branch', branch: data.branch,
            title: item.title, patchId: fresh.patchId });
        } catch (error) {
          // Preserve evidence scanned during Git checks. Branch naming errors remain retryable.
          if (error instanceof StaleCandidateError) {
            this.save(this.items.map(i => i.task?.queuedId === item.task.queuedId
              ? { ...i, version: i.version + 1, task: { ...i.task, deliveryBlocker: error.message } }
              : i));
          }
          throw error;
        }
      } else if (action === 'close') {
        ensure(state.status === 'branch-ready', 'Create a verified local branch before closing.');
        ensure(data.runId === state.runId && data.patchId === state.patchId, 'Candidate changed. Refresh Improvements.');
        validText(note, 'Validation note', 4000);
        update({ resolution: { status: 'closed', time: new Date().toISOString(), note: note.trim(),
          receipt: state.receipt, runId: state.runId } });
      } else {
        ensure(state.editable, 'This improvement is frozen.');
        if (action === 'dismiss') {
          update({ resolution: { status: 'dismissed', time: new Date().toISOString() } });
        } else {
          validText(brief, 'Task brief', 12000);
          validText(criteria, 'Acceptance criteria', 8000);
          if (action === 'save') update({ brief, criteria });
          else {
            ensure(action === 'queue', 'Unknown improvement action.');
            await this.enqueue(item, data, update);
          }
        }
      }
      return this.list();
    } finally {
      this.busy = false;
    }
  }
}
