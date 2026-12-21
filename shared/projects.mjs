import {
  allNodes, byId, ensure, example, resetProjectRules, starterAgents, unique, validText, validateFactoryOptions,
} from './blueprint.mjs';
import { bindProject, projectFields } from './project-binding.mjs';

const absoluteSource = source => /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(source);

// The registry owns project settings. Only the resolved factory and assigned
// agents cross the dispatch boundary, not the registry or inactive bindings.
function validateProjects(projects, previous = []) {
  unique(projects, 'projects', 100);
  const names = new Set();
  for (const project of projects) {
    const name = project.name.trim().toLowerCase();
    ensure(!names.has(name), 'That project name is in use.');
    names.add(name);
    validText(project.source, 'Project path', 1024);
    ensure(absoluteSource(project.source), 'Enter an absolute local repository path.');
    const prior = byId(previous, project.id);
    ensure(!prior || prior.source === project.source, 'Create a new project for another repository.');
    const fields = projectFields(project);
    ensure(Object.keys(project).every(key => key === 'id' || key === 'name' || Object.hasOwn(fields, key)),
      'Unknown project setting.');
    validateFactoryOptions({ ...fields, requireApproval: true });
  }
}

function materialize(factory, project) {
  const bound = bindProject(factory, project);
  bound.projectName = project.name;
  return bound;
}

export function putProject(config, project) {
  const projects = [...(config.projects || [])];
  const index = projects.findIndex(p => p.id === project.id);
  projects[index < 0 ? projects.length : index] = structuredClone(project);
  validateProjects(projects, config.projects);
  const factories = config.factories.map(f => f.projectId === project.id ? materialize(f, project) : f);
  return { ...config, projects, factories };
}

export function removeProject(config, id) {
  ensure(byId(config.projects || [], id), 'Project not found.');
  ensure(!config.factories.some(f => f.projectId === id), 'Detach this project from its factories first.');
  return {
    ...config, projects: config.projects.filter(p => p.id !== id),
    bindings: (config.bindings || []).filter(b => b.projectId !== id),
  };
}

function freshName(items, raw) {
  let name = raw.slice(0, 60), n = 1;
  while (items.some(item => item.name.trim().toLowerCase() === name.trim().toLowerCase()))
    name = raw.slice(0, 52) + ' (' + ++n + ')';
  return name;
}

// Legacy and restored workflows already contain reviewed settings. Never
// coalesce them by path: the same checkout can have different trust scopes.
export function adoptProject(config, factory, name = factory.source.split(/[\\/]/).filter(Boolean).at(-1) || factory.name) {
  const projects = config.projects ??= [];
  const project = { id: crypto.randomUUID(), name: freshName(projects, name), ...projectFields(factory) };
  projects.push(project);
  factory.projectId = project.id;
  factory.projectName = project.name;
}

const settings = {
  input: ['brief', 'criteria'],
  agent: ['agentId', 'instructions'],
  gate: ['instructions'],
  check: ['checks', 'argv'],
  scenario: ['assertions', 'needsProjectRule'],
  condition: ['target', 'operator', 'path', 'value', 'previewBranch', 'needsProjectRule'],
  output: [],
};

function capture(factory) {
  const nodes = allNodes(factory).map(node => {
    const record = { id: node.id, type: node.type };
    for (const key of settings[node.type]) if (Object.hasOwn(node, key)) record[key] = node[key];
    return record;
  });
  const binding = { factoryId: factory.id, projectId: factory.projectId || '', nodes };
  if (!factory.source && factory.lessons) binding.lessons = factory.lessons;
  return binding;
}

function neutralRole(agents, node, roles = agents) {
  const old = byId(roles, node.agentId);
  ensure(old, 'Assign an agent to ' + node.name + '.');
  const writer = old.access === 'workspace-write';
  const base = { ...byId(starterAgents, writer ? 'builder' : node.review ? 'audit' : 'architect') };
  base.timeout = Math.min(old.timeout, base.timeout);
  if (old.maxCommands) base.maxCommands = old.maxCommands;
  const existing = agents.find(agent =>
    agent.name.replace(/ \(\d+\)$/, '') === base.name &&
    ['prompt', 'access', 'model', 'effort', 'timeout', 'maxCommands'].every(key => agent[key] === base[key]));
  if (existing) return existing.id;
  const agent = { ...base, id: crypto.randomUUID(), name: freshName(agents, base.name) };
  agents.push(agent);
  return agent.id;
}

function restoreNodes(factory, agents, prior, roles = agents) {
  resetProjectRules(factory);
  for (const node of allNodes(factory)) {
    const saved = prior && byId(prior.nodes, node.id);
    const compatible = saved?.type === node.type && (node.type !== 'agent' ||
      byId(agents, saved.agentId)?.access === byId(agents, node.agentId)?.access);
    if (compatible) {
      for (const key of settings[node.type]) {
        if (Object.hasOwn(saved, key)) node[key] = saved[key];
        else delete node[key];
      }
    } else if (node.type === 'agent') node.agentId = neutralRole(agents, node, roles);
    else if (node.type === 'input' && !factory.source) {
      const { brief, criteria } = example.layers[0].nodes[0];
      Object.assign(node, { brief, criteria });
    }
  }
}

// Cross-project reuse copies the design, not the source project's command
// lines, private agents or rule text. Unlabelled legacy blocks are unbound.
export function portableLayers(block, agents) {
  const clean = bindProject({ layers: block.layers }, { id: null });
  restoreNodes(clean, agents, null, block.agents);
  return clean.layers;
}

// A string selects a saved project ('' = example); a source/ref pair is
// a not-yet-saved Git draft. Previewing it must not overwrite the example.
export function switchProject(config, factoryId, target) {
  const next = structuredClone(config);
  const current = byId(next.factories, factoryId);
  ensure(current, 'Factory not found.');
  const draft = typeof target !== 'string';
  const project = draft ? { source: target.source, ref: target.ref, id: null }
    : target ? byId(next.projects || [], target) : { source: '', ref: '', id: '' };
  ensure(project, 'Project not found.');
  if (!draft && (current.projectId || '') === target && current.source === project.source) return next;
  const others = next.bindings || [];
  const prior = !draft && others.find(b => b.factoryId === factoryId && b.projectId === target);
  next.bindings = others.filter(b => b !== prior);
  if (current.projectId || !current.source) next.bindings.push(capture(current));
  const bound = materialize(current, project);
  if (!project.id) {
    delete bound.projectId;
    delete bound.projectName;
    if (!draft && prior?.lessons) bound.lessons = prior.lessons;
  }
  restoreNodes(bound, next.agents, prior);
  next.factories[next.factories.indexOf(current)] = bound;
  return next;
}

function validateBindings(config) {
  const seen = new Set();
  ensure(Array.isArray(config.bindings), 'Invalid project bindings.');
  config.bindings = config.bindings.filter(binding => {
    const factory = byId(config.factories, binding?.factoryId);
    if (!factory) return false; // Workflow deleted.
    const key = factory.id + ':' + binding.projectId;
    ensure(!seen.has(key) && (factory.projectId || '') !== binding.projectId &&
      (binding.projectId === '' || byId(config.projects, binding.projectId)), 'Invalid or duplicate project binding.');
    seen.add(key);
    ensure(Array.isArray(binding.nodes) && binding.nodes.length <= 48, 'Invalid saved node settings.');
    if (binding.lessons !== undefined) {
      ensure(!binding.projectId, 'Only the example stores lessons on a binding.');
      validateFactoryOptions({ lessons: binding.lessons });
    }
    const ids = new Set();
    for (const node of binding.nodes) {
      ensure(node && Object.hasOwn(settings, node.type) && !ids.has(node.id) &&
        Object.keys(node).every(k => k === 'type' || k === 'id' || settings[node.type].includes(k)),
        'Invalid saved node setting.');
      ids.add(node.id);
    }
    return true;
  });
}

// Resolve a private copy before validating active workflows. Never call this
// for historical versions, queued snapshots or jobs already in progress.
export function resolveProjects(config, previous) {
  const next = structuredClone(config);
  if (next.projects === undefined) next.projects = [];
  if (next.bindings === undefined) next.bindings = [];
  ensure(Array.isArray(next.projects) && Array.isArray(next.bindings), 'Invalid project configuration.');
  next.factories = next.factories.map(factory => {
    const old = previous && byId(previous.factories, factory.id);
    if (old?.projectId && old.projectId !== factory.projectId) {
      // A raw ID/path edit is not a workspace switch. Require the previous
      // binding to be parked, even when both profiles use the same root.
      const prior = next.bindings.find(b => b?.factoryId === old.id && b.projectId === old.projectId);
      ensure(prior && JSON.stringify(prior.nodes) === JSON.stringify(capture(old).nodes),
        'Switch projects through the project picker to preserve this factory’s settings.');
    }
    if (factory.projectId === undefined) {
      ensure(factory.projectName === undefined, 'Missing project selection.');
      if (!factory.source) return factory;
      // Old drafts allowed relative paths. Leave these editable but never
      // create a shared profile or silently resolve a path against the server.
      if (!absoluteSource(factory.source) && (!previous || old?.source === factory.source)) return factory;
      adoptProject(next, factory);
    }
    const project = byId(next.projects, factory.projectId);
    ensure(project && project.source === factory.source, 'Missing or mismatched project. Select it again.');
    return materialize(factory, project);
  });
  validateProjects(next.projects, previous?.projects);
  validateBindings(next);
  return next;
}
