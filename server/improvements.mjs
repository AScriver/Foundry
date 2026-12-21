import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeState } from './state-file.mjs';
import { join } from 'node:path';
import { byId, ensure, validText } from '../shared/blueprint.mjs';
import { preventionFor, preventionInstruction } from '../shared/prevention.mjs';
import { normalizeScope } from '../shared/scope.mjs';
import { edgesFor } from '../shared/graph.mjs';
import { summarizeRun } from '../shared/metrics.mjs';
import { improvementSignals } from './signals.mjs';
import { baselinePasses, evaluateImprovement, testRunner } from './improvement-evidence.mjs';
import { inspectIntegration, proveGuard, targetBranch } from './prevention.mjs';
import { StaleCandidateError } from './delivery.mjs';
import { isSelfProject } from './self-project.mjs';
import { preflight } from './preflight.mjs';
import { checkoutIdentity, resolveSource } from './workspace.mjs';

const sameScope = (a, b) => JSON.stringify(normalizeScope(a)) === JSON.stringify(normalizeScope(b));

function checkTarget(factory, agents, project) {
  ensure(
    factory?.source &&
      factory.requireApproval === true &&
      (project ? !factory.fullVerification : factory.fullVerification === true),
    project
      ? 'Choose a Git factory for this project with mandatory approval.'
      : 'Choose a Foundry Git factory with full verification and mandatory approval.',
  );
  const writer = (n) => n.type === 'agent' && byId(agents, n.agentId)?.access === 'workspace-write';
  const lastWrite = factory.layers.findLastIndex((layer) => layer.nodes.some(writer));
  const edges = edgesFor(factory);
  const routes = new Map();
  for (const [index, layer] of factory.layers.entries())
    for (const node of layer.nodes) {
      // Mirror incomingFor: all-joins require every source, any-joins may use
      // just one. Multiple edges from a single source are alternatives.
      const incoming = edges.filter((e) => e.to === node.id);
      const alternatives = new Map();
      for (const edge of incoming) {
        if (!alternatives.has(edge.from)) alternatives.set(edge.from, []);
        alternatives.get(edge.from).push(edge);
      }
      const groups = node.join === 'any' ? [incoming] : [...alternatives.values()];
      const required = new Set();
      for (const fact of ['write', 'review', 'changes', 'tests', 'approval']) {
        const guarantees = (edge) => {
          const prior = routes.get(edge.from);
          // The built-in docs classifier inspects the actual diff. Only its
          // positive edge can exempt an ordinary project's documentation path.
          if (project && fact === 'tests' && edge.when === 'yes' && prior?.docs) return true;
          return (
            prior?.required.has(fact) || (['success', 'yes', 'no'].includes(edge.when) && prior?.passed.has(fact))
          );
        };
        if (groups.some((group) => group.length && group.every(guarantees))) required.add(fact);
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
          if (node.checks.includes('tests') || (node.checks.includes('command') && (!project || testRunner(node.argv))))
            passed.add('tests');
        }
      }
      if (node.type === 'gate') {
        ensure(index > lastWrite && required.has('write'), 'Require an approval gate after implementation.');
        ensure(required.has('review'), 'Require a blocking read-only reviewer on every approval route.');
        ensure(
          required.has('changes') && (required.has('tests') || (project && factory.verification)),
          'Require patch integrity and project tests on every approval route. Inventory and build commands alone do not verify behavior.',
        );
        passed.add('approval');
      }
      if (node.type === 'output') {
        ensure(required.has('approval'), 'Require approval on every delivery route.');
        ensure(
          node.patch === true,
          'Enable the patch artifact on the delivery node before queueing an improvement.',
        );
      }
      const docs = required.has('write') && node.type === 'condition' && node.target === 'docs';
      routes.set(node.id, { required, passed, docs });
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
    // Before project improvements every authorizable task was self maintenance.
    for (const item of this.items) {
      if (item.scope === 'project') item.prevention ??= preventionFor(item.kind);
      if (item.scope) continue;
      const evidence = engine.history.find((r) => item.evidence.some((e) => e.id === r.id));
      item.scope = !item.task && evidence && !engine.get(evidence.id).factory.source ? 'sample' : 'self';
    }
    this.seen = new Map();
    this.scan();
  }

  save(items) {
    writeState(this.file, items);
    this.items = items;
  }

  scan() {
    const pending = this.engine.history.filter(
      (r) => r.mode === 'live' && r.finished && this.seen.get(r.id) !== r.finished,
    );
    if (!pending.length) return;
    const items = structuredClone(this.items);
    const selfEvidence = new Set(
      items.filter((i) => i.scope === 'self').flatMap((i) => i.evidence.map((e) => e.id)),
    );
    let changed = false;
    for (const record of pending) {
      const run = this.engine.get(record.id);
      const { id: factoryId, source, ref, projectId } = run.factory;
      // The original inbox only supported maintenance of this installation.
      // Preserve its existing evidence and receipts, including older runs that
      // predate fullVerification. Never reinterpret a saved self task as a project edit.
      const scope = !source
        ? 'sample'
        : run.factory.fullVerification || selfEvidence.has(run.id)
          ? 'self'
          : 'project';
      const project = scope === 'project';
      for (const signal of improvementSignals(run, project)) {
        let item = items.find(
          (i) =>
            i.kind === signal.kind &&
            i.factoryId === factoryId &&
            i.projectId === projectId &&
            i.scope === scope &&
            (!project || (i.source === source && i.ref === ref && i.checkout === run.checkout &&
              sameScope(i.gitScope, run.factory.scope))),
        );
        if (!item) {
          const { evidence, ...draft } = signal;
          item = {
            ...draft,
            id: randomUUID(),
            factoryId,
            factoryName: run.factory.name,
            ...(projectId && { projectId }),
            scope,
            ...(project ? { source, ref, checkout: run.checkout, gitScope: normalizeScope(run.factory.scope) } : {}),
            evidence: [],
            history: [],
            version: 0,
          };
          items.push(item);
        }
        const previous = item.evidence.find((e) => e.id === run.id);
        if (previous?.finished === run.finished) continue;
        const { workMs, waitMs, tokens, partial, retries, repairs } = summarizeRun(run);
        const metrics = { workMs, waitMs, tokens, partial, retries, repairs };
        const evidence = {
          id: run.id,
          finished: run.finished,
          status: run.status,
          detail: signal.evidence,
          metrics,
          ...(project ? { sourceRevision: run.sourceRevision } : {}),
        };
        const repeatedWork =
          previous &&
          item.kind === 'rework' &&
          (retries > previous.metrics.retries || repairs > previous.metrics.repairs);
        if (previous) Object.assign(previous, evidence);
        else item.evidence.push(evidence);
        // A resume reuses the run ID. Its summary still includes earlier attempts:
        // refresh one row, but don't treat recovery as another failed run.
        if (item.resolution && (!previous || run.status === 'failed' || repeatedWork)) {
          item.history.push({
            resolution: item.resolution,
            task: item.task,
            ...(project ? { brief: item.brief, criteria: item.criteria, prevention: item.prevention } : {}),
          });
          if (project) {
            // A repeated symptom is not proof of the same defect. Never
            // propose replaying the old, already-delivered instructions.
            item.title = signal.title;
            item.brief = signal.brief;
            item.criteria = signal.criteria;
            item.prevention = signal.prevention;
          }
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
    return (
      !!queuedId &&
      this.items.some((i) => i.task?.queuedId === queuedId || i.history.some((h) => h.task?.queuedId === queuedId))
    );
  }

  retryRequest(data) {
    const { queuedId } = this.engine.get(data.id);
    if (this.tracks(queuedId)) {
      ensure(
        this.items.some((i) => !i.resolution && i.task?.queuedId === queuedId),
        'This improvement attempt was superseded or resolved.',
      );
      ensure(!this.busy, 'Another improvement action is in progress.');
    }
    // Engine dispatch publishes the running attempt synchronously, so a
    // subsequent replacement will see a frozen candidate.
    return this.engine.retryRequest(data);
  }

  candidate(task, project) {
    const queued = this.queue.items.find((q) => q.id === task.queuedId);
    const records = this.engine.history.filter((r) => r.queuedId === task.queuedId);
    if (records.length > 1)
      return {
        status: 'blocked',
        editable: !queued && records.every((r) => r.finished),
        runIds: records.map((r) => r.id),
        blockers: ['Multiple runs share this queue entry. Finish all runs before authorizing a replacement.'],
      };
    const [record] = records;
    if (!record)
      return queued
        ? { status: 'queued', blockers: queued.blocked ? [queued.blocked] : [] }
        : { status: 'removed', editable: true };
    const run = this.engine.get(record.id);
    const { eligible, blockers, metrics, patchId } = evaluateImprovement(run, project);
    const candidate = { runId: record.id, outcome: run.status, metrics, blockers, patchId };
    if (!run.finished) return { ...candidate, status: run.status, blockers: [] };
    if (
      run.queuedId !== task.queuedId ||
      run.factory.id !== task.factoryId ||
      run.factory.projectId !== task.projectId ||
      run.factory.source !== task.source ||
      run.revision !== task.revision ||
      run.sourceRevision !== task.sourceRevision ||
      (project &&
        (task.scope !== 'project' ||
          run.factory.ref !== task.ref ||
          !sameScope(task.gitScope, run.factory.scope) ||
          JSON.stringify(task.verification) !== JSON.stringify(run.factory.verification) ||
          (task.checkout && run.checkout !== task.checkout)))
    )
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
    if (receipt.pending)
      return {
        ...candidate,
        status: 'blocked',
        editable: false,
        blockers: [
          ...blockers,
          'Local branch creation is unconfirmed. Verify ' +
            receipt.pending.branch +
            ' and restart Foundry to reconcile.',
        ],
      };
    if (!receipt.commit && task.deliveryBlocker) blockers.push(task.deliveryBlocker);
    if (receipt.commit && (receipt.patchId !== patchId || !receipt.branch))
      blockers.push('Delivery receipt does not match this patch.');
    if (!eligible || blockers.length) return { ...candidate, status: 'blocked', editable: !queued };
    if (receipt.commit) return { ...candidate, status: 'branch-ready', receipt };
    return { ...candidate, status: 'eligible' };
  }

  view(item) {
    const state = item.task
      ? this.candidate(item.task, item.scope === 'project')
      : { status: 'draft', editable: true };
    if (item.resolution) Object.assign(state, { status: item.resolution.status, editable: false });
    return { ...item, ...state, count: item.evidence.length };
  }

  list() {
    return {
      items: this.items.map((item) => this.view(item)),
      running: this.queue.running,
      revision: this.engine.config.revision,
    };
  }

  async enqueue(item, { factoryId, brief, criteria, revision, prevention, trustHost, expectedRevision }, update) {
    const config = this.engine.config;
    ensure(!this.queue.running, 'Pause the queue first.');
    ensure(revision === config.revision, 'Configuration changed. Reload Foundry.');
    const factory = byId(config.factories, factoryId);
    const project = item.scope === 'project';
    ensure(item.scope !== 'sample', 'Sample findings are for practice. Choose a Git project for delivery.');
    checkTarget(factory, config.agents, project);
    await this.checkSource(item, factory);
    if (factory.verification)
      ensure(trustHost === true && /^[a-f0-9]{40,64}$/.test(expectedRevision),
        'Review the exact source revision and authorize running its profile on this computer.');
    const branch = project && item.checkout ? await targetBranch(factory) : null;
    const report = await this.inspect(factory, {
      installation: this.installation,
      runRoot: join(this.engine.root, 'runs'),
      baseline: true,
      trustHost: trustHost === true,
      expectedRevision,
    });
    ensure(
      report.ok && report.baseline?.status === 'passed' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(report.revision),
      report.errors?.join(' ') || 'A passing baseline on a Git revision is required.',
    );
    if (project) {
      ensure(baselinePasses(report.baseline, factory, report.revision) > 0,
        'The baseline needs passing project tests. Check the test command, selected files and test count.');
      if (item.checkout)
        ensure(await targetBranch(factory) === branch, 'Target branch changed during baseline. Review it again.');
    }
    const entry = await this.queue.prepare(
      { factoryId, brief: project ? brief + '\n\n' + preventionInstruction(prevention) : brief,
        criteria, revision, mode: 'live', sourceRevision: report.revision },
      config,
      report.baseline,
    );
    if (project) entry.snapshot.checkout = item.checkout;
    ensure(
      !this.queue.running && this.engine.config.revision === revision,
      'Queue started or configuration changed. Review again.',
    );
    const state = this.view(item);
    ensure(state.editable, 'Candidate is active again.');
    // Write ahead: a crash before append looks like a removed task, never an orphan dispatch.
    const previous = this.items;
    update({
      brief,
      criteria,
      ...(project ? { prevention } : {}),
      history: item.task
        ? [...item.history, { task: item.task, runId: state.runId, runIds: state.runIds }]
        : item.history,
      task: {
        queuedId: entry.id,
        factoryId,
        factoryName: factory.name,
        ...(factory.projectId && { projectId: factory.projectId }),
        revision,
        source: factory.source,
        sourceRevision: report.revision,
        ...(project ? {
          scope: 'project', ref: factory.ref, checkout: item.checkout, gitScope: normalizeScope(factory.scope),
          targetBranch: branch, verification: factory.verification,
        } : {}),
      },
    });
    try {
      this.queue.append([entry]);
    } catch (error) {
      if (!this.queue.items.includes(entry)) this.save(previous);
      throw error;
    }
  }

  async checkSource(item, target) {
    const project = item.scope === 'project';
    ensure(!item.projectId || item.projectId === target.projectId, 'Select the original project profile.');
    if (project)
      ensure(
        item.source === target.source && item.ref === target.ref &&
          sameScope(item.gitScope, target.scope === 'project' ? target.gitScope : target.scope),
        'Select the original project repository, ref and snapshot scope. Do not redirect an improvement.',
      );
    if (project && item.checkout)
      ensure(
        (await checkoutIdentity(target.source)) === item.checkout,
        'The original project checkout was replaced. Inspect the new project separately.',
      );
    const self = await this.identity({ installation: this.installation, source: target.source });
    ensure(
      project ? self === false : self === true,
      project ? 'Foundry worktrees require the self-maintenance workflow.' : 'Select a local Foundry worktree.',
    );
  }

  async verifyIntegration(item, data, update) {
    ensure(item.scope === 'project' && item.task && (!item.resolution || item.resolution.status === 'closed'),
      'Choose a delivered project improvement.');
    const candidate = this.candidate(item.task, true);
    ensure(candidate.status === 'branch-ready' &&
      candidate.runId === data.runId && candidate.patchId === data.patchId,
      'An unchanged, approved local delivery is required.');
    await this.checkSource(item, item.task);
    const target = await inspectIntegration(item.task, candidate.receipt);
    const frozen = this.engine.get(candidate.runId).factory;
    if (data.action === 'inspectIntegration') {
      return {
        ...target,
        commands: frozen.layers.flatMap(l => l.nodes)
          .filter(n => n.type === 'check' && n.checks.includes('command')).map(n => n.argv),
      };
    }
    ensure(data.expectedRevision === target.revision, 'Integration target changed. Inspect the current commit.');
    if (data.guard) ensure(target.guards.includes(data.guard), 'Choose a changed Node test from the reviewed patch.');
    if (frozen.verification) ensure(data.trustHost === true, 'Review the profile and authorize host execution.');
    const report = await this.inspect({ ...frozen, ref: item.task.targetBranch }, {
      installation: this.installation,
      runRoot: join(this.engine.root, 'runs'),
      baseline: true,
      trustHost: data.trustHost === true,
      expectedRevision: target.revision,
    });
    const passed = baselinePasses(report.baseline, frozen, target.revision);
    ensure(report.ok && report.revision === target.revision && passed > 0,
      'No passing behavioral suite confirmed on the integrated revision. ' + (report.errors?.join(' ') || 'Check the test output.'));
    const guard = data.guard ? await proveGuard(item.task, target, data.guard, candidate.receipt.commit) : null;
    await this.checkSource(item, item.task);
    ensure(await resolveSource(item.task.source, item.task.targetBranch) === target.revision,
      'Target moved during verification. Inspect again.');
    const fresh = this.candidate(item.task, true);
    ensure(fresh.status === 'branch-ready' && fresh.runId === candidate.runId &&
      fresh.patchId === candidate.patchId && fresh.receipt.commit === candidate.receipt.commit,
      'Delivery changed during verification. Inspect again.');
    update({
      resolution: {
        status: guard ? 'verified' : 'integrated',
        time: new Date().toISOString(),
        note: item.resolution?.note,
        runId: candidate.runId, receipt: candidate.receipt,
        integration: { branch: target.branch, revision: target.revision, files: target.files, passed, guard },
      },
    });
    return this.list();
  }

  async act(data) {
    ensure(!this.busy, 'Another improvement action is in progress.');
    this.busy = true;
    try {
      this.scan();
      const item = byId(this.items, data.id);
      ensure(item && item.version === data.version, 'Finding changed. Refresh Improvements.');
      const state = this.view(item);
      const update = (changes) => {
        const current = byId(this.items, item.id);
        ensure(current.version === item.version, 'New evidence arrived. Refresh Improvements.');
        this.save(this.items.map((i) => (i === current ? { ...i, ...changes, version: i.version + 1 } : i)));
      };
      const { action, brief, criteria, note } = data;
      if (action === 'inspectIntegration' || action === 'verifyIntegration')
        return await this.verifyIntegration(item, data, update);
      if (action === 'promote') {
        ensure(state.status === 'eligible', state.blockers?.join(' ') || 'No eligible candidate.');
        ensure(
          data.patchId === state.patchId && data.runId === state.runId,
          'Candidate changed. Refresh Improvements.',
        );
        await this.checkSource(item, item.task);
        const fresh = this.view(item);
        ensure(
          fresh.status === 'eligible' && fresh.patchId === data.patchId && fresh.runId === data.runId,
          fresh.blockers?.join(' ') || 'Candidate changed.',
        );
        // Delivery owns the durable receipt; read it back even after an interrupted response.
        try {
          await this.delivery.perform({
            id: fresh.runId,
            action: 'branch',
            branch: data.branch,
            title: item.title,
            patchId: fresh.patchId,
          });
        } catch (error) {
          // Preserve evidence scanned during Git checks. Branch naming errors remain retryable.
          if (error instanceof StaleCandidateError) {
            this.save(
              this.items.map((i) =>
                i.task?.queuedId === item.task.queuedId
                  ? { ...i, version: i.version + 1, task: { ...i.task, deliveryBlocker: error.message } }
                  : i,
              ),
            );
          }
          throw error;
        }
      } else if (action === 'close') {
        ensure(state.status === 'branch-ready', 'Create a verified local branch before closing.');
        ensure(
          data.runId === state.runId && data.patchId === state.patchId,
          'Candidate changed. Refresh Improvements.',
        );
        validText(note, 'Validation note', 4000);
        update({
          resolution: {
            status: 'closed',
            time: new Date().toISOString(),
            note: note.trim(),
            receipt: state.receipt,
            runId: state.runId,
          },
        });
      } else {
        ensure(state.editable, 'This improvement is frozen.');
        if (action === 'dismiss') {
          update({ resolution: { status: 'dismissed', time: new Date().toISOString() } });
        } else {
          validText(brief, 'Task brief', 12000);
          validText(criteria, 'Acceptance criteria', 8000);
          let plan = {};
          if (item.scope === 'project') {
            const prevention = data.prevention ?? item.prevention;
            preventionInstruction(prevention);
            plan = { prevention: { strategy: prevention.strategy, invariant: prevention.invariant.trim() } };
          }
          if (action === 'save') update({ brief, criteria, ...plan });
          else {
            ensure(action === 'queue', 'Unknown improvement action.');
            await this.enqueue(item, { ...data, ...plan }, update);
          }
        }
      }
      return this.list();
    } finally {
      this.busy = false;
    }
  }
}
