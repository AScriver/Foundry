import { allNodes, byId, ensure, validText } from './blueprint.mjs';
import { factoryHealth } from './health.mjs';

export const origins = {
  request: 'Request',
  issue: 'GitHub issue',
  ci: 'CI failure',
  incident: 'Production incident',
};
export const maxSteps = 8;
const concerns = [
  ['Data migration', /\b(migrat\w+|backfill|schema|truncate|data loss|delete records?|drop table)\b/i],
  [
    'Access control',
    /\b(auth|authenticat\w+|authori[sz]\w+|roles?|permissions?|sign[ -]?in|session|tokens?|secrets?|credentials?)\b/i,
  ],
  ['Financial impact', /\b(bill\w*|payments?|refunds?|pricing|payroll|invoice\w*)\b/i],
  ['Live systems', /\b(production|outage|deploy\w*|rollback)\b/i],
];
const surfaces = [
  ['Storage', /\b(database|sql|schema|storage|backfill)\b/i],
  ['Service', /\b(service|api|endpoint|backend|server)\b/i],
  ['Interface', /\b(ui|page|view|dashboard|frontend|form|browser)\b/i],
  ['Delivery', /\b(ci|workflow|pipeline|release|deployment)\b/i],
];
const outcomes = (text) =>
  text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

// These labels describe evidence in the request, not a repository scan or a cost estimate.
export function triage(origin, brief, criteria) {
  const text = brief + '\n' + criteria;
  const impact = concerns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const areas = surfaces.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const count = outcomes(criteria).length;
  const bug =
    ['ci', 'incident'].includes(origin) ||
    /\b(bug|regression|crash\w*|fails?|failing|failed|fix|wrong|broken|error|defect|misses|incorrect|cannot|doesn't work)\b/i.test(
      text,
    );
  const docs = !bug && /\b(readme|typo|documentation|docs)\b/i.test(text) && !areas.length;
  const kind = bug ? 'Bug fix' : docs ? 'Documentation' : 'Feature';
  const high = origin === 'incident' || impact.length > 0;
  const initiative =
    count >= 3 || areas.length >= 3 || /\b(rewrite|redesign|multi[- ]project|replace entire)\b/i.test(text);
  return {
    kind,
    splittable: initiative && count > 1 && count <= maxSteps,
    size: initiative ? 'Initiative' : count > 1 || areas.length > 1 || high ? 'Standard' : 'Focused',
    risk: high ? 'High' : docs ? 'Low' : 'Normal',
    signals: [
      ...new Set([origins[origin], ...impact, ...areas, count + (count === 1 ? ' outcome' : ' outcomes')]),
    ],
  };
}

export function validateRequest({ origin, brief, criteria }) {
  ensure(typeof origin === 'string' && Object.hasOwn(origins, origin), 'Choose a request source.');
  validText(brief, 'Request', 12000);
  validText(criteria, 'Acceptance criteria', 8000);
}

export function draftSteps(request) {
  validateRequest(request);
  const { origin, brief, criteria } = request;
  const { splittable, kind } = triage(origin, brief, criteria);
  const split = splittable || (request.split === true && outcomes(criteria).length === 2);
  const pieces = !request.combine && split ? outcomes(criteria) : [criteria.trim()];
  const task =
    kind === 'Bug fix'
      ? 'Reproduce the failure on isolated test data. Fix the cause and add a regression test.'
      : 'Make a minimal change and verify the requested behavior.';
  return pieces.map((outcome) => ({
    brief: [
      origins[origin] + ': ' + brief.trim(),
      pieces.length > 1 && 'Implement only this step’s acceptance criterion. Preserve existing behavior outside it.',
      task,
    ]
      .filter(Boolean)
      .join('\n\n'),
    criteria: outcome,
  }));
}

export function assessSteps(request, steps) {
  validateRequest(request);
  ensure(Array.isArray(steps) && steps.length > 0 && steps.length <= maxSteps, 'Choose 1–8 steps.');
  const summary = triage(request.origin, request.brief, request.criteria);
  const distinct = new Set();
  for (const [i, step] of steps.entries()) {
    ensure(step?.independent === undefined || typeof step.independent === 'boolean', 'Choose a valid step dependency.');
    validText(step?.brief, 'Step ' + (i + 1) + ' brief', 12000);
    validText(step?.criteria, 'Step ' + (i + 1) + ' criteria', 8000);
    const key = JSON.stringify([step.brief.trim(), step.criteria.trim()]);
    ensure(!distinct.has(key), 'Give each step a distinct outcome.');
    distinct.add(key);
    const edited = triage(request.origin, step.brief, step.criteria);
    if (edited.risk === 'High') summary.risk = 'High';
  }
  if (request.requireReview === true) summary.risk = 'High';
  return summary;
}

// Risk assessment only adds constraints. The factory's own approval and repair rules still apply.
export function planPolicy(factory, agents, count, risk) {
  const nodes = allNodes(factory);
  const writes = nodes.some(
    (n) => n.type === 'agent' && byId(agents, n.agentId)?.access === 'workspace-write',
  );
  if (count > 1 && (!factory.source || !writes || !nodes.at(-1)?.patch))
    return 'Multi-step live plans need a Git project, writer and patch export. Use one step or preview the plan.';
  if (writes && (risk === 'High' || count > 1)) {
    if (!factory.requireApproval || !nodes.some((n) => n.type === 'gate'))
      return 'High-risk and multi-step changes need required human approval after the writer.';
    const { findings } = factoryHealth({ factory, agents, cli: { available: true } });
    if (findings.length) return 'Close the factory health gap before queuing: ' + findings[0].detail;
  }
  return '';
}
