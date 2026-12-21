import assert from 'node:assert/strict';
import test from 'node:test';
import { bindProject, projectFields } from '../shared/project-binding.mjs';

const profile = { id: 'app', name: 'Application', source: '/repos/app', ref: 'main' };

function workflow() {
  return {
    id: 'delivery', name: 'Delivery', projectId: profile.id, source: profile.source, ref: 'old',
    scope: ['old'], guards: [{ path: 'old' }], lessons: ['old'], verification: { project: 'old' },
    requireApproval: true, tokenBudget: 9000, maxRepairs: 2,
    layers: [
      { id: 'start', nodes: [{ type: 'input', brief: 'Old task', criteria: 'Old criteria' }] },
      { id: 'work', nodes: [
        { type: 'agent', agentId: 'builder', instructions: 'Old build', review: false },
        { type: 'check', checks: ['command', 'tests'], argv: ['node', 'old.mjs'], repairTo: 'code' },
      ] },
      { id: 'review', nodes: [
        { type: 'agent', agentId: 'reviewer', instructions: 'Old review', review: true },
        { type: 'check', checks: ['changes'], argv: ['node', 'stale.mjs'] },
        { type: 'condition', target: 'changes', pattern: 'src/**' },
      ] },
      { id: 'approval', nodes: [{ type: 'gate', instructions: 'Approve old project' }] },
      { id: 'finish', nodes: [{ type: 'output', filename: 'bundle', patch: true }] },
    ],
  };
}

test('projectFields copies only present own project settings and detaches nested data', () => {
  const factory = Object.assign(Object.create({ scope: ['inherited'] }), profile, {
    projectId: 'app', guards: [{ path: 'src' }], fullVerification: false, layers: [],
  });
  const fields = projectFields(factory);
  assert.deepEqual(fields, {
    source: profile.source, ref: 'main', guards: [{ path: 'src' }], fullVerification: false,
  });
  fields.guards[0].path = 'changed';
  assert.equal(factory.guards[0].path, 'src');
});

for (const [reason, change] of [
  ['Git path changed under the same ID', { source: '/repos/other' }],
  ['profile replaced at the same path', { id: 'replacement' }],
]) {
  test(reason + ': clear project text and commands without changing workflow structure', () => {
    const factory = workflow();
    const next = { ...profile, ...change };
    const bound = bindProject(factory, next);
    const gate = bound.layers[3].nodes[0].instructions;
    assert.match(gate, /approv/i);
    assert.doesNotMatch(gate, /old/i);
    const expected = workflow();
    expected.source = next.source;
    expected.projectId = next.id;
    expected.ref = next.ref;
    delete expected.scope;
    delete expected.guards;
    delete expected.lessons;
    delete expected.verification;
    expected.layers[0].nodes[0] = { type: 'input', brief: '', criteria: '' };
    for (const layer of expected.layers.slice(1, 3)) {
      layer.nodes[0].instructions = '';
      layer.nodes[1].checks = ['changes'];
      delete layer.nodes[1].argv;
    }
    expected.layers[3].nodes[0].instructions = gate;
    assert.deepEqual(bound, expected);
    assert.deepEqual(factory, workflow());
  });
}

test('refresh replaces settings, ignores workflow overrides and keeps independent node edits', () => {
  const factory = workflow();
  factory.fullVerification = false;
  const settings = {
    source: profile.source, ref: 'main', scope: ['src'], guards: [{ path: 'src' }],
    lessons: [], verification: { project: 'new' },
  };
  const next = {
    ...profile, ...settings, agents: [], layers: [], policy: {}, commands: ['bad'], task: 'bad',
    requireApproval: false, tokenBudget: 1, projectId: 'bad',
  };
  const bound = bindProject(factory, next);
  assert.deepEqual(bound, { ...workflow(), ...settings });
  bound.layers[1].nodes[1].argv.push('extra');
  bound.guards[0].path = 'changed';
  next.scope.push('extra');
  assert.deepEqual(factory.layers, workflow().layers);
  assert.equal(next.guards[0].path, 'src');
  assert.deepEqual(bound.scope, ['src']);
});

test('verification and full verification each force approval; removing them keeps approval', () => {
  for (const settings of [{ verification: { project: 'new' } }, { fullVerification: true }]) {
    const factory = { ...workflow(), requireApproval: false };
    delete factory.verification;
    const bound = bindProject(factory, { ...profile, ...settings });
    assert.equal(bound.requireApproval, true);
    assert.deepEqual(projectFields(bound), { source: profile.source, ref: 'main', ...settings });
    const refreshed = bindProject(bound, { ...profile, requireApproval: false });
    assert.equal(refreshed.requireApproval, true);
    assert.deepEqual(projectFields(refreshed), { source: profile.source, ref: 'main' });
    assert.equal(bindProject(factory, { ...profile, requireApproval: true }).requireApproval, false);
  }
});
