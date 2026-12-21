const finite = Number.isFinite;
export const validTokens = (value) => Number.isSafeInteger(value) && value >= 0;

export function rejectedBeforeDispatch(step) {
  // Older checkpoints only recorded the budget error and lack of a prompt.
  return step.budgetRejected === true || (!step.prompt && step.error?.startsWith('Token budget reached.'));
}

export function cleanUsage(raw) {
  if (!raw) return undefined;
  const field = (value) => validTokens(value) ? value : null;
  return {
    input_tokens: field(raw.input_tokens),
    output_tokens: field(raw.output_tokens),
    cached_input_tokens: validTokens(raw.input_tokens) && field(raw.cached_input_tokens) > raw.input_tokens
      ? null : field(raw.cached_input_tokens),
  };
}
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
const sum = (list, read) => list.reduce((total, item) => total + read(item), 0);
const span = (from, to) => {
  const ms = Date.parse(to) - Date.parse(from);
  return finite(ms) && ms >= 0 ? ms : null;
};
export function median(values) {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Earlier runs recorded the time a gate opened only in the bounded event log.
// Unknown intervals stay unknown: gate preparation is work, not decision time.
function legacyWait(events, decisionCount) {
  let opened,
    total = 0,
    closed = 0;
  for (const event of events) {
    if (event.label === 'Engine' && event.message.startsWith('Pause requested')) return null;
    if (event.message === 'Waiting for your decision.') opened = event.time;
    if (event.label === 'Decision') {
      const ms = span(opened, event.time);
      if (ms === null) return null;
      total += ms;
      closed++;
      opened = null;
    }
  }
  return !opened && closed === decisionCount ? total : null;
}

// Match engine messages rather than sending raw errors to the dashboard or
// letting arbitrary tool output become instructions for the next agent.
function failureReason(message = '') {
  if (message.startsWith('Token budget reached.')) return 'budget';
  if (message.startsWith('Codex timed out')) return 'timeout';
  if (message.startsWith('No explicit PASS verdict.')) return 'verdict';
  if (message.startsWith('Review requested changes:')) return 'review';
  if (message.startsWith('Patch integrity: No changes to hand off.')) return 'empty';
  return null;
}

// Server-side projection. Omit agent prompts, task criteria, paths, tool output
// and operator comments. Cached input is included in input, not added again.
export function summarizeRun(r) {
  const events = r.events || [];
  const nodes = [],
    evidence = [];
  const gateActions = [];
  let repairs = 0,
    repeated = false,
    missingUsage = 0,
    measured = 0,
    tokens = 0,
    missingCache = 0,
    cached = null;
  for (const node of r.factory.layers.flatMap((layer) => layer.nodes)) {
    const attempts = [];
    const final = r.results?.[node.id];
    if (final?.status === 'completed') {
      const proof = (signature) =>
        evidence.push(process.getBuiltinModule('node:crypto').hash('sha256', JSON.stringify(signature)));
      if (node.type === 'check')
        for (const check of node.checks || []) {
          if (check === 'syntax' && final.text?.includes('Skipped:')) continue;
          proof(['check', check, check === 'command' ? node.argv : null]);
        }
      if (node.type === 'scenario')
        for (const rule of node.assertions) {
          const signature = ['assertion', rule.path, rule.operator, rule.value];
          if (['jsonEquals', 'jsonType'].includes(rule.operator)) signature.push(rule.pointer);
          proof(signature);
        }
      if (node.type === 'gate') proof(['approval']);
      if (node.type === 'agent' && node.review) proof(['review']);
    }
    const writer =
      node.type === 'agent' && r.agents?.some((a) => a.id === node.agentId && a.access === 'workspace-write');
    // Redispatch moves the invalidated result into final.previous.
    const history = final ?? (node.type === 'agent' ? r.invalidated?.[node.id] : null);
    for (let step = history; step; step = step.previous) {
      if (step.status === 'skipped') continue;
      if (step.attempt > 1 || attempts.length) repeated = true;
      if (node.type === 'gate' && ['completed', 'rejected', 'revised'].includes(step.status)) {
        gateActions.push(
          step.decision || {
            action: { completed: 'approve', rejected: 'reject', revised: 'revise' }[step.status],
          },
        );
      }
      const attempt = { status: step.status, ms: span(step.started, step.finished) };
      if (node.type === 'agent' && rejectedBeforeDispatch(step)) {
        attempt.budgetRejected = true;
      } else if (node.type === 'agent' && r.mode === 'live') {
        if (validTokens(step.commandsUsed)) attempt.commandsUsed = step.commandsUsed;
        const usage = cleanUsage(step.usage);
        if (usage?.input_tokens != null && usage.output_tokens != null) {
          attempt.tokens = usage.input_tokens + usage.output_tokens;
          tokens += attempt.tokens;
          measured++;
          // A last good snapshot is a lower bound, not a complete final report.
          if (step.meterPending || step.usagePartial) {
            attempt.usagePartial = true;
            missingUsage++;
            missingCache++;
          }
        } else missingUsage++;
        if (usage?.cached_input_tokens != null) {
          attempt.cached = usage.cached_input_tokens;
          cached = (cached ?? 0) + attempt.cached;
        } else missingCache++;
      }
      if (step.status === 'failed')
        attempt.reason = ['regression', 'existing', 'environment'].includes(step.failureClass)
          ? step.failureClass
          : failureReason(step.error);
      attempts.push(attempt);
    }
    if (writer) repairs += Math.max(0, attempts.length - 1);
    if (attempts.length)
      nodes.push({ id: node.id, type: node.type, name: node.name, review: !!node.review, attempts });
  }
  // Older checkpoints may only flag the run. Attribute the partial snapshot
  // to an agent only if exactly one failed or interrupted attempt can explain it.
  if (r.mode === 'live' && r.usagePartial && !missingUsage) {
    const candidates = nodes.flatMap((node) => node.attempts).filter(
      (attempt) => finite(attempt.tokens) && ['failed', 'interrupted'].includes(attempt.status),
    );
    if (candidates.length === 1) candidates[0].usagePartial = true;
    missingCache++;
  }
  const decisions = r.decisions?.length >= gateActions.length ? r.decisions : gateActions;
  const gateMs =
    decisions.every((d) => finite(d.waitMs)) && Array.isArray(r.decisions)
      ? sum(decisions, (d) => d.waitMs)
      : legacyWait(events, decisions.length);
  const wallMs = span(r.started, r.finished);
  const elapsedMs = wallMs === null || count(r.idleMs) > wallMs ? null : wallMs - count(r.idleMs);
  const waiting = gateMs === null ? null : gateMs + count(r.pauseMs);
  const waitMs = elapsedMs !== null && waiting !== null && waiting >= 0 && waiting <= elapsedMs ? waiting : null;
  const retries = count(r.retryCount);
  repairs = count(
    r.repairs ??
      Math.max(
        repairs,
        events.filter((e) => e.label === 'Engine' && e.message.startsWith('One repair attempt')).length,
      ),
  );
  const firstPass =
    r.status === 'completed' &&
    !repairs &&
    !retries &&
    !repeated &&
    !nodes.some((n) => n.attempts.some((a) => a.status !== 'completed'));
  // Node 24 supplies the digest only on the server. Browser aggregation needs
  // only this opaque key, not the full task text or the source directory.
  const taskKey =
    r.mode === 'live' && r.sourceRevision && r.brief && typeof r.criteria === 'string'
      ? process
          .getBuiltinModule('node:crypto')
          .hash('sha256', JSON.stringify([r.brief, r.criteria, r.factory.source || '', r.sourceRevision,
            ...(r.factory.scope?.length ? [[...r.factory.scope].sort()] : [])]))
      : null;
  return {
    id: r.id,
    factoryId: r.factory.id,
    projectId: r.factory.projectId,
    projectName: r.factory.projectName,
    name: r.factory.name,
    revision: r.revision,
    mode: r.mode,
    status: r.status,
    started: r.started,
    finished: r.finished,
    brief: (r.brief || '').slice(0, 160),
    taskKey,
    evidence,
    nodes,
    repairs,
    retries,
    firstPass,
    lessons: r.factory.lessons?.length || 0,
    decisions: decisions.length,
    changesRequested: decisions.filter((d) => ['reject', 'revise'].includes(d.action)).length,
    elapsedMs,
    waitMs,
    workMs: waitMs === null ? null : elapsedMs - waitMs,
    tokens: measured ? tokens : null,
    cached,
    cachePartial: missingCache > 0,
    partial: r.mode === 'live' && (!!r.usagePartial || missingUsage > 0),
  };
}

const byRecent = (a, b) => Date.parse(b.finished) - Date.parse(a.finished);
const rate = (runs, predicate) => (runs.length ? runs.filter(predicate).length / runs.length : null);
const success = (r) => r.status === 'completed';

function rankNodes(runs) {
  const groups = new Map();
  for (const run of runs) {
    for (const node of run.nodes) {
      if (node.type === 'gate' || !node.attempts.some((a) => ['completed', 'failed'].includes(a.status))) continue;
      const key = JSON.stringify([run.factoryId, run.projectId, node.id]);
      if (!groups.has(key))
        groups.set(key, {
          key,
          name: node.name,
          type: node.type,
          review: node.review,
          factoryId: run.factoryId,
          factory: run.name,
          runs: 0,
          attempts: 0,
          failed: 0,
          timings: [],
          latest: run.id,
        });
      const row = groups.get(key);
      row.runs++;
      for (const attempt of node.attempts) {
        if (!['completed', 'failed'].includes(attempt.status)) continue;
        row.attempts++;
        if (attempt.status === 'failed') {
          row.failed++;
          if (!row.failureRun) {
            row.failureRun = run.id;
            row.failureReason = attempt.reason;
          }
        }
        if (finite(attempt.ms)) row.timings.push(attempt.ms);
      }
    }
  }
  return [...groups.values()]
    .filter((n) => n.attempts)
    .map((n) => ({ ...n, medianMs: median(n.timings) }))
    .sort((a, b) => b.failed - a.failed || b.medianMs - a.medianMs);
}

function rankAgentUsage(runs) {
  const groups = new Map();
  for (const run of runs) {
    for (const node of run.nodes) {
      if (node.type !== 'agent') continue;
      const dispatched = node.attempts.filter((attempt) => !attempt.budgetRejected);
      if (!dispatched.length) continue;
      const key = JSON.stringify([run.factoryId, run.projectId, node.id]);
      if (!groups.has(key))
        groups.set(key, {
          key,
          factoryId: run.factoryId,
          factory: run.name,
          nodeId: node.id,
          name: node.name,
          runId: run.id,
          attempts: 0,
          measured: 0,
          commandsUsed: null,
          commandsMeasured: 0,
          tokens: null,
          cached: null,
          partial: false,
          cachePartial: false,
        });
      const row = groups.get(key);
      for (const attempt of dispatched) {
        row.attempts++;
        if (validTokens(attempt.commandsUsed)) {
          row.commandsUsed = (row.commandsUsed ?? 0) + attempt.commandsUsed;
          row.commandsMeasured++;
        }
        if (attempt.usagePartial) row.usagePartial = row.cachePartial = row.partial = true;
        if (finite(attempt.cached)) row.cached = (row.cached ?? 0) + attempt.cached;
        else row.cachePartial = row.partial = true;
        if (!finite(attempt.tokens)) {
          row.partial = true;
          continue;
        }
        if (!row.measured) row.runId = run.id;
        row.measured++;
        row.tokens = (row.tokens ?? 0) + attempt.tokens;
      }
    }
  }
  return [...groups.values()].sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1));
}

function eligible(records, mode, factoryId) {
  const scope = records.filter((r) => r.mode === mode && (!factoryId || r.factoryId === factoryId));
  const runs = scope
    .filter((r) => r.finished && ['completed', 'failed', 'rejected'].includes(r.status))
    .sort(byRecent);
  return { runs, excluded: scope.length - runs.length };
}

export function analyzeRuns(records, mode = 'live', factoryId = '', agentVariant = '') {
  const { runs, excluded } = eligible(records, mode, factoryId);
  const selected = mode === 'live' && agentVariant ? runs.filter((r) => variantId(r) === agentVariant) : [];
  const measured = runs.filter((r) => finite(r.tokens));
  return {
    runs,
    excluded,
    nodes: rankNodes(runs),
    agentVariant: selected.length ? agentVariant : '',
    agentUsage: mode === 'live' ? rankAgentUsage(selected.length ? selected : runs) : [],
    successes: runs.filter(success).length,
    firstPass: runs.filter((r) => r.firstPass).length,
    repairs: sum(runs, (r) => r.repairs),
    retries: sum(runs, (r) => r.retries),
    decisions: sum(runs, (r) => r.decisions),
    changesRequested: sum(runs, (r) => r.changesRequested),
    workMs: median(runs.map((r) => r.workMs)),
    waitMs: median(runs.map((r) => r.waitMs)),
    elapsedMs: median(runs.map((r) => r.elapsedMs)),
    timed: runs.filter((r) => finite(r.workMs)).length,
    tokens: measured.length ? sum(measured, (r) => r.tokens) : null,
    cached: runs.some((r) => finite(r.cached)) ? sum(runs, (r) => r.cached ?? 0) : null,
    cachePartial: runs.some((r) => r.cachePartial),
    incomplete: runs.filter((r) => r.partial).length,
  };
}

export const variantId = (run) => JSON.stringify([run.factoryId, run.revision]);

// Use each task once. Repeated runs on one variant must not outweigh the
// other variant or create a Cartesian product of observations.
export function compareVariants(records, a, b) {
  const { runs } = eligible(records, 'live');
  const latest = (id) => {
    const map = new Map();
    for (const run of runs)
      if (variantId(run) === id && run.taskKey && !map.has(run.taskKey)) map.set(run.taskKey, run);
    return map;
  };
  const left = latest(a),
    right = latest(b);
  const pairs =
    a === b ? [] : [...left].filter(([key]) => right.has(key)).map(([key, run]) => [run, right.get(key)]);
  const passed = pairs.filter((pair) => pair.every(success));
  const times = passed.filter((pair) => pair.every((r) => finite(r.workMs)));
  const usage = passed.filter((pair) => pair.every((r) => finite(r.tokens) && !r.partial));
  const rows = [
    ['Completion', pairs, (set) => rate(set, success), 'rate'],
    ['First pass', pairs, (set) => rate(set, (r) => r.firstPass), 'rate'],
    ['Repairs', pairs, (set) => (set.length ? sum(set, (r) => r.repairs) : null), 'count'],
    ['Median work', times, (set) => median(set.map((r) => r.workMs)), 'duration'],
    ['Median tokens', usage, (set) => median(set.map((r) => r.tokens)), 'count'],
  ].map(([label, data, read, type]) => ({
    label,
    type,
    count: data.length,
    a: read(data.map((p) => p[0])),
    b: read(data.map((p) => p[1])),
  }));
  return { pairs, rows, left: left.size, right: right.size };
}
// A quicker candidate is not an improvement if observed verification was lost.
// Count each completed check, assertion, reviewer and approval, independent of node IDs.
export function compareQuality(pairs) {
  let lost = 0,
    regressed = 0,
    unverified = 0;
  for (const [before, after] of pairs) {
    if (before.status === 'completed' && after.status !== 'completed') {
      regressed++;
      continue;
    }
    if (before.status !== 'completed' || after.status !== 'completed') continue;
    const evidence = [...(after.evidence || [])];
    if (!before.evidence?.length) {
      unverified++;
      continue;
    }
    if (
      before.evidence.some((item) => {
        const index = evidence.indexOf(item);
        if (index === -1) return true;
        evidence.splice(index, 1);
        return false;
      })
    )
      lost++;
  }
  return { lost, regressed, unverified };
}
