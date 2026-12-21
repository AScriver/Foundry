import { createHash } from 'node:crypto';
import { repairWorkflow } from '../shared/repair-workflow.mjs';
import { normalizeScope } from '../shared/scope.mjs';
import { verifiedRepair } from './improvement-evidence.mjs';

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const kinds = ['targeted', 'redesign', 'replan', 'simplify'];
const windowSize = 8;

// No path-only fallback. A new clone at an old address is a different
// project. A new commit in the same checkout is not.
function namespace({ factory, agents, checkout, sourceRevision }) {
  if (factory.learnRepairs === false || factory.repairMode === 'direct' ||
      factory.repair === false || factory.maxRepairs === 0) return;
  if (factory.source ? !checkout : sourceRevision !== 'starter-v1') return;
  const assigned = new Set(factory.layers.flatMap(layer =>
    layer.nodes.filter(node => node.type === 'agent').map(node => node.agentId)));
  const roles = (agents || []).filter(agent => assigned.has(agent.id));
  if (roles.length !== assigned.size) return;
  return fingerprint([
    factory.source ? ['git', factory.projectId, checkout, factory.ref || 'HEAD', normalizeScope(factory.scope)] : ['starter-v1'],
    factory.id, factory.repairMemoryId, repairWorkflow(factory),
    roles.sort((a, b) => a.id.localeCompare(b.id)).map(a =>
      [a.id, a.access, a.model, a.effort, a.prompt, a.maxCommands ?? 0]),
  ]);
}

// Allow only a single attributable blocker. Separate different commands
// and active branches even when they flow through the same review node.
function activeRoute(run, fromId) {
  const upstream = new Set([fromId]);
  const route = [];
  for (const id of upstream) {
    for (const edge of run.results[id]?.matchedEdges || []) {
      upstream.add(edge.from);
      route.push([edge.from, id, edge.when]);
    }
  }
  return fingerprint(route);
}

export function repairContext(run, entry, coverage) {
  if (!run.repairMemory || entry.fromIds.length !== 1) return;
  const [fromId] = entry.fromIds;
  return {
    writerId: entry.to, fromId, check: run.results[fromId]?.failedCheck || '',
    coverage: !!coverage, route: activeRoute(run, fromId),
  };
}

export function sameContext(a, b) {
  return a && b && a.writerId === b.writerId && a.fromId === b.fromId &&
    a.check === b.check && a.coverage === b.coverage && a.route === b.route;
}

// A failed targeted edit and a later successful replan are separate
// observations. Never award every earlier attempt the final outcome.
function observations(run) {
  if (run.mode !== 'live' || !run.finished || !run.feedback?.length || run.retryCount ||
      run.retries?.length || !['completed', 'failed'].includes(run.status) ||
      run.budgetStop || (run.status === 'failed' && !run.recoveryStop)) return;
  const writerId = run.feedback[0].to;
  if (run.feedback.some(f => f.to !== writerId || !f.strategy?.context ||
      !kinds.includes(f.strategy.kind))) return;
  const last = run.feedback.at(-1).strategy;
  const writer = run.results[writerId];
  if (writer?.status !== 'completed' || writer.feedback?.strategy?.round !== last.round) return;
  const attempts = [];
  for (const [i, entry] of run.feedback.entries()) {
    const { context, kind, patchId } = entry.strategy;
    const next = run.feedback[i + 1];
    let won = false;
    if (next) {
      if (!sameContext(context, next.strategy.context)) continue;
    } else if (run.status === 'failed') {
      if (!sameContext(context, run.recoveryStop.context)) continue;
    } else {
      if (!patchId || patchId === run.checkpoint || activeRoute(run, context.fromId) !== context.route ||
          !verifiedRepair(run, context)) continue;
      won = true;
    }
    if (!attempts.some(a => sameContext(a.context, context) && a.kind === kind))
      attempts.push({ context, kind, won });
  }
  return attempts.length ? attempts : undefined;
}

// Count different jobs, not attempts or replays of the same specification.
// Require two wins, two misses by the usual first tactic and a better record.
// A fresh miss immediately suspends the preference; a tie keeps the default.
function summarize(context, evidence) {
  const tactics = kinds.map(kind => {
    const uses = evidence.filter(e => e.kind === kind);
    const wins = uses.filter(e => e.won).length;
    return { kind, wins, misses: uses.length - wins };
  }).filter(t => t.wins + t.misses);
  const normal = tactics.find(t => t.kind === 'targeted');
  const score = t => (t.wins + 1) / (t.wins + t.misses + 2);
  let preferred;
  if (normal?.misses >= 2) {
    const candidates = tactics.filter(t => t.kind !== 'targeted' && t.wins >= 2 &&
      t.wins > t.misses && score(t) > score(normal) && evidence.find(e => e.kind === t.kind).won)
      .sort((a, b) => score(b) - score(a));
    if (candidates.length && (!candidates[1] || score(candidates[0]) > score(candidates[1])))
      preferred = candidates[0].kind;
  }
  return { ...context, tactics, evidence, preferred };
}

// Derived index only. Rebuild during the engine's existing history read.
// Never copy old prompts, diagnostics, tasks or checkout ids into a new run.
export class RepairMemory {
  #projects = new Map();

  record(run) {
    const attempts = observations(run);
    if (!attempts) return;
    const key = namespace(run);
    if (!key) return;
    const records = this.#projects.get(key) || new Map();
    records.set(run.id, {
      id: run.id, finished: run.finished, attempts,
      task: fingerprint([run.brief.trim(), run.criteria.trim()]),
    });
    this.#projects.set(key, records);
  }

  invalidate(run) {
    this.#projects.get(namespace(run))?.delete(run.id);
  }

  snapshot(run) {
    const key = namespace(run);
    if (!key) return;
    const jobs = [...(this.#projects.get(key)?.values() || [])]
      .filter(job => job.id !== run.id && (!run.started || job.finished <= run.started))
      .sort((a, b) => b.finished.localeCompare(a.finished) || b.id.localeCompare(a.id));
    const buckets = new Map();
    const ids = new Set();
    for (const job of jobs) {
      for (const { context, kind, won } of job.attempts) {
        const key = fingerprint(context);
        const bucket = buckets.get(key) || { context, tasks: new Map(), evidence: [] };
        const seen = bucket.tasks.get(job.task);
        if (seen ? seen !== job.id : bucket.tasks.size >= windowSize) continue;
        bucket.tasks.set(job.task, job.id);
        bucket.evidence.push({ id: job.id, kind, won });
        buckets.set(key, bucket);
        ids.add(job.id);
      }
    }
    return { runs: ids.size, groups: [...buckets.values()].map(b => summarize(b.context, b.evidence)) };
  }
}
