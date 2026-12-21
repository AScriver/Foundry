import { allNodes, byId, ensure, validText, validateStart } from './blueprint.mjs';

export const caseLimit = 50;

export function validateCases(cases = []) {
  ensure(Array.isArray(cases) && cases.length <= caseLimit, 'Save up to ' + caseLimit + ' test cases.');
  const ids = new Set();
  for (const item of cases) {
    ensure(
      item &&
        typeof item.id === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(item.id) &&
        !Object.hasOwn(Object.prototype, item.id) &&
        !ids.has(item.id),
      'Invalid or duplicate test case ID.',
    );
    ids.add(item.id);
    ensure(
      Object.keys(item).every((k) => ['id', 'name', 'brief', 'criteria'].includes(k)),
      'Test cases may contain only an ID, name, task brief and acceptance criteria.',
    );
    validText(item.name, 'Test case name', 80);
    validText(item.brief, 'Task brief', 12000);
    validText(item.criteria, 'Acceptance criteria', 8000);
  }
  return cases;
}

// Copy inputs only. Never carry a historical run's workspace, outputs, prompts
// or decisions into a new test case. Whitespace in both inputs is significant.
export function caseFromRun(prior, id) {
  return {
    id,
    name: (prior?.brief || '').trim().split(/\r?\n/)[0].slice(0, 80),
    brief: prior?.brief || '',
    criteria: prior?.criteria || '',
  };
}

export function benchmarkPair(item, factoryId, snapshots, mode) {
  validateCases([item]);
  ensure(['live', 'preview'].includes(mode), 'Choose live runs or previews.');
  ensure(Array.isArray(snapshots) && snapshots.length === 2, 'Select two saved workspace versions.');
  const revisions = snapshots.map((v) => v?.revision);
  ensure(
    revisions.every((v) => Number.isSafeInteger(v) && v > 0) && revisions[0] !== revisions[1],
    'Choose two different workspace versions.',
  );
  const sides = snapshots.map(({ factories, agents, revision }) => {
    const factory = byId(factories, factoryId);
    ensure(factory, 'This factory did not exist in v' + revision + '.');
    try {
      validateStart(factory, item.brief, item.criteria, agents);
    } catch (e) {
      throw new Error('v' + revision + ': ' + e.message);
    }
    const nodes = allNodes(factory);
    const roles = agents.filter((a) => nodes.some((node) => node.agentId === a.id));
    const commands = nodes.filter((n) => n.checks?.includes('command')).map((n) => n.argv);
    const needsBaseline = mode === 'live' && !!factory.verification;
    return { factory, roles, commands, nodes: nodes.length, needsBaseline };
  });
  ensure(
    sides[0].factory.source === sides[1].factory.source &&
      JSON.stringify([...(sides[0].factory.scope || [])].sort()) === JSON.stringify([...(sides[1].factory.scope || [])].sort()),
    'Both versions must use the same source project and snapshot scope.',
  );
  const signature = ({ factory, roles }) => JSON.stringify([factory, roles]);
  return {
    payload: { factoryId, revisions, brief: item.brief, criteria: item.criteria, mode },
    sides,
    identical: signature(sides[0]) === signature(sides[1]),
  };
}
