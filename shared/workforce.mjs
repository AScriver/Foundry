import { cleanUsage, rejectedBeforeDispatch } from './metrics.mjs';

function meter() {
  return { tokens: null, partial: false, pending: false, attempts: 0 };
}

// Like reconcileUsage, count only complete input/output pairs, including
// displaced attempts. Cached input is already part of input_tokens.
function account(total, step) {
  const usage = cleanUsage(step.usage);
  total.attempts++;
  if (step.meterPending || step.status === 'running') total.pending = true;
  if (step.usagePartial) total.partial = true;
  if (usage?.input_tokens == null || usage.output_tokens == null) total.partial = true;
  else total.tokens = (total.tokens ?? 0) + usage.input_tokens + usage.output_tokens;
}

function approvalWait(run) {
  if (run.status === 'waiting' && run.gate) {
    const since = run.results?.[run.gate]?.waitingSince;
    return { waiting: true, since: Number.isFinite(Date.parse(since)) ? since : null };
  }
  const waitMs = run.decisions?.at(-1)?.waitMs;
  return Number.isFinite(waitMs) && waitMs >= 0 ? { waiting: false, waitMs } : null;
}

export function workforce({ factory, agents, run, queueItems = [] }) {
  if (run) {
    factory = run.factory;
    agents = run.agents;
  }
  const live = run?.mode === 'live';
  const ended = ['completed', 'failed', 'stopped', 'rejected', 'interrupted'].includes(run?.status);
  const undispatched = ended ? 'Not run' : 'queued';
  const profiles = new Map(agents?.map(agent => [agent.id, agent]));
  const lanes = new Map();
  const partialCandidates = new Set();
  const usage = meter();
  let assignments = 0;
  let unassigned = 0;
  for (const [index, layer] of factory.layers.entries()) {
    for (const node of layer.nodes) {
      if (node.type !== 'agent') continue;
      const agent = profiles.get(node.agentId);
      const key = agent?.id ?? null;
      if (!lanes.has(key)) lanes.set(key, { agent, tasks: [], usage: meter() });
      const lane = lanes.get(key);
      const current = run?.results?.[node.id];
      lane.tasks.push({
        node, layerId: layer.id, layer: layer.name, position: index + 1,
        status: run ? current?.status ?? (run.invalidated?.[node.id] ? 'invalidated' : undispatched) : null,
      });
      if (agent) assignments++;
      else unassigned++;
      if (!live) continue;
      for (let step = current ?? run.invalidated?.[node.id]; step; step = step.previous) {
        if (step.status === 'skipped' || rejectedBeforeDispatch(step)) continue;
        account(lane.usage, step);
        account(usage, step);
        if (run.usagePartial && ['failed', 'interrupted'].includes(step.status))
          partialCandidates.add(lane);
      }
    }
  }
  if (live && run.usagePartial) {
    // Older checkpoints only flagged the run. If no attempt explains the
    // flag, avoid claiming exact totals for any plausible source.
    if (!usage.partial && !usage.pending) {
      const affected = partialCandidates.size ? partialCandidates : lanes.values();
      for (const lane of affected) {
        if (lane.usage.tokens != null) lane.usage.partial = true;
      }
    }
    usage.partial = true;
  }
  const limit = (live ? run.budgetLimit ?? factory.tokenBudget : factory.tokenBudget) || null;
  const balance = limit && usage.tokens != null && !usage.partial && !usage.pending
    ? limit - usage.tokens : null;
  const steps = assignments + unassigned;
  const compareTokens = live && usage.tokens > 0 && !usage.partial && !usage.pending;
  for (const lane of lanes.values()) {
    lane.share = !live ? lane.tasks.length / steps
      : compareTokens && lane.agent && lane.usage.tokens != null ? lane.usage.tokens / usage.tokens : null;
  }
  return {
    steps,
    queueEntries: !run && factory.id ? queueItems.filter(item => item.factoryId === factory.id).length : null,
    approval: live ? approvalWait(run) : null,
    lanes: [...lanes.values()], profiles: lanes.size - Number(lanes.has(null)),
    assignments, unassigned, limit, reserve: factory.reviewReserve ?? 0,
    usage, balance, live, simulated: run?.mode === 'preview',
  };
}
