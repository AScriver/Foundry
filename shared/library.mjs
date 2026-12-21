import { allNodes, byId, ensure, validText } from './blueprint.mjs';
import { edgesFor } from './graph.mjs';
import { adoptProject, portableLayers } from './projects.mjs';
const uid = () => crypto.randomUUID();
function uniqueName(list, raw) {
  let name = raw.slice(0, 60),
    i = 1;
  while (list.some((o) => o.name.toLowerCase() === name.toLowerCase())) name = raw.slice(0, 52) + ' (' + ++i + ')';
  return name;
}
function roles(config, agents, nodes, pin = false) {
  const remap = new Map();
  for (const n of nodes.filter((n) => n.type === 'agent')) {
    if (!remap.has(n.agentId)) {
      const a = byId(agents, n.agentId);
      ensure(a, 'Missing profile for ' + n.name);
      let installed = byId(config.agents, n.agentId);
      if (pin || JSON.stringify(installed) !== JSON.stringify(a)) {
        installed = { ...a, id: uid(), name: uniqueName(config.agents, a.name) };
        config.agents.push(installed);
      }
      remap.set(n.agentId, installed.id);
    }
    n.agentId = remap.get(n.agentId);
  }
}
// Copy a frozen factory plus private copies of its profiles. Other factories stay unchanged.
export function forkVersion(config, snapshot, sourceId) {
  const next = structuredClone(config),
    source = byId(snapshot.factories, sourceId);
  ensure(source, 'Select a saved factory.');
  const factory = structuredClone(source);
  factory.id = uid();
  factory.name = uniqueName(next.factories, source.name + ' · v' + snapshot.revision);
  roles(next, snapshot.agents, allNodes(factory), true);
  if (factory.source) adoptProject(next, factory, (factory.projectName || source.name) + ' · v' + snapshot.revision);
  next.factories.push(factory);
  return { next, id: factory.id };
}
export function saveBlock(config, factory, name, start, end) {
  validText(name, 'Block name', 60);
  ensure(start > 0 && end < factory.layers.length - 1 && start <= end, 'Select one or more work layers.');
  const layers = structuredClone(factory.layers.slice(start, end + 1)),
    nodes = layers.flatMap((l) => l.nodes);
  const ids = new Set(nodes.map((n) => n.id));
  ensure(
    layers.every((l) => l.nodes.length),
    'Fill empty layers before saving a block.',
  );
  const edges = edgesFor(factory).filter((e) => ids.has(e.from) && ids.has(e.to));
  const agents = config.agents.filter((a) => nodes.some((n) => n.agentId === a.id));
  const blocks = config.blocks || [];
  ensure(blocks.length < 40, 'Keep up to 40 reusable blocks.');
  return {
    ...config,
    blocks: [
      ...blocks,
      { id: uid(), name: uniqueName(blocks, name.trim()), layers, agents, edges, manual: !!factory.edges,
        projectId: factory.projectId || '' },
    ],
  };
}
export function insertBlock(config, factoryId, blockId, before) {
  const next = structuredClone(config),
    f = byId(next.factories, factoryId),
    block = structuredClone(byId(next.blocks, blockId));
  const index = f.layers.findIndex((l) => l.id === before);
  ensure(block && index > 0, 'Pick a block and an insertion point.');
  const sameProject = block.projectId === (f.projectId || '');
  if (!sameProject) block.layers = portableLayers(block, next.agents);
  const nodes = block.layers.flatMap((l) => l.nodes),
    ids = new Map(nodes.map((n) => [n.id, uid()]));
  if (sameProject) roles(next, block.agents, nodes);
  for (const n of nodes) {
    n.id = ids.get(n.id);
    delete n.position;
    if (n.repairTo) n.repairTo = ids.get(n.repairTo);
    if (n.contextIds) n.contextIds = n.contextIds.map((x) => ids.get(x)).filter(Boolean);
  }
  for (const layer of block.layers) layer.id = uid();
  f.layers.splice(index, 0, ...block.layers);
  const internal = block.edges.map((e) => ({ ...e, from: ids.get(e.from), to: ids.get(e.to) }));
  if (f.edges) f.edges.push(...internal);
  else if (block.manual)
    f.edges = [
      ...edgesFor(f).filter((e) => !nodes.some((n) => n.id === e.from) || !nodes.some((n) => n.id === e.to)),
      ...internal,
    ];
  return next;
}
