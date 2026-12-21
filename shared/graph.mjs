// The editor and the scheduler consume the same graph. Omitting edges is the
// legacy "connect adjacent layers" mode; an empty array means no routes.
export function edgesFor(factory) {
  if (factory.edges !== undefined) return Array.isArray(factory.edges) ? factory.edges : [];
  return factory.layers
    .slice(1)
    .flatMap((layer, i) =>
      factory.layers[i].nodes.flatMap((from) =>
        layer.nodes.map((to) => ({ from: from.id, to: to.id, when: 'success' })),
      ),
    );
}

function closure(start, edges, backwards = false) {
  const visited = new Set([start]);
  for (const id of visited) {
    for (const edge of edges) {
      if (edge && (backwards ? edge.to : edge.from) === id) visited.add(backwards ? edge.from : edge.to);
    }
  }
  visited.delete(start);
  return visited;
}

export function ancestorIds(factory, nodeId) {
  const ids = closure(nodeId, edgesFor(factory), true);
  return factory.layers.flatMap((layer) => layer.nodes.map((n) => n.id)).filter((id) => ids.has(id));
}

export function graphIssues(factory, agents) {
  const issues = [];
  const nodes = new Map();
  const layers = new Map();
  for (const [i, layer] of factory.layers.entries()) {
    for (const n of layer.nodes) {
      if (nodes.has(n.id)) issues.push('Duplicate node: ' + n.name + '.');
      nodes.set(n.id, n);
      layers.set(n.id, i);
    }
  }
  const input = factory.layers[0]?.nodes[0];
  const output = factory.layers.at(-1)?.nodes[0];
  if (input?.type !== 'input' || output?.type !== 'output')
    return ['A graph needs an input first and an output last.'];
  if (factory.edges !== undefined && !Array.isArray(factory.edges)) return ['The list of connections is invalid.'];
  const links = [];
  const seen = new Set();
  for (const edge of edgesFor(factory)) {
    const from = nodes.get(edge?.from),
      to = nodes.get(edge?.to);
    if (!from || !to) {
      issues.push('Connection refers to a missing node. Reconnect or remove it.');
      continue;
    }
    const what = from.name + ' → ' + to.name;
    const key = from.id + ':' + to.id + ':' + edge.when;
    if (seen.has(key)) issues.push('Duplicate connection: ' + what + '.');
    seen.add(key);
    if (layers.get(from.id) >= layers.get(to.id)) {
      issues.push(what + ' must point forward to a later layer. Use a repair target for feedback.');
      continue;
    }
    if (!['success', 'failure', 'always', 'yes', 'no'].includes(edge.when))
      issues.push(what + ' needs a valid route condition.');
    if (['yes', 'no'].includes(edge.when) && from.type !== 'condition')
      issues.push(what + ': Yes/No routes must start at a condition.');
    links.push(edge);
  }
  const fromInput = closure(input.id, links);
  const toOutput = closure(output.id, links, true);
  for (const node of nodes.values()) {
    if (node !== input && !fromInput.has(node.id)) issues.push(node.name + ' is unreachable from the input.');
    if (node !== output && !toOutput.has(node.id)) issues.push(node.name + ' has no path to the output.');
    if (node.join !== undefined && !['all', 'any'].includes(node.join))
      issues.push(node.name + ' needs a valid join policy.');
    if (node.contextIds !== undefined) {
      const ancestors = closure(node.id, links, true);
      if (!Array.isArray(node.contextIds) || node.contextIds.some((id) => !ancestors.has(id)))
        issues.push(node.name + ': context must come from connected ancestors.');
    }
    if (node.repairTo) {
      const target = nodes.get(node.repairTo);
      if (
        target?.type !== 'agent' ||
        layers.get(target.id) >= layers.get(node.id) ||
        (agents && !agents.some((a) => a.id === target.agentId && a.access === 'workspace-write'))
      )
        issues.push(node.name + ': pick a writer from an earlier layer for repairs.');
    }
  }
  if (factory.fullVerification) {
    if (!factory.source) issues.push('Full verification requires a local Git project.');
    const ordered = [...nodes.values()];
    const writer = ordered.findLastIndex((n) => n.type === 'agent' &&
      agents?.some((a) => a.id === n.agentId && a.access === 'workspace-write'));
    if (agents && writer < 0) issues.push('Full verification needs a workspace writer to create a patch.');
    if (writer >= 0 && ordered.slice(0, writer).some((n) => n.type === 'gate'))
      issues.push('For full verification, move every approval gate after the final writer.');
    if (!ordered.slice(writer + 1).some((n) => n.type === 'gate'))
      issues.push('Full verification requires a final gate after the last writer.');
  } else if (factory.requireApproval && ![...nodes.values()].some((n) => n.type === 'gate'))
    issues.push('This policy requires an approval gate before delivery.');
  return [...new Set(issues)];
}

// Wait for every source, even for an any-join. Multiple conditions from the
// same source are alternatives, not a demand that one node both pass and fail.
export function incomingFor(node, edges, results) {
  const incoming = edges.filter((edge) => edge.to === node.id);
  const selected = incoming.filter(({ from, when }) => {
    const result = results[from];
    if (!['completed', 'failed'].includes(result?.status)) return false;
    if (when === 'always') return true;
    if (when === 'failure') return result.status === 'failed';
    return result.status === 'completed' && (when === 'success' || result.branch === when);
  });
  const ready = incoming.every(({ from }) => ['completed', 'failed', 'skipped'].includes(results[from]?.status));
  const count = (list) => new Set(list.map((e) => e.from)).size;
  const run =
    node.type === 'input' ||
    (ready && selected.length > 0 && (node.join === 'any' || count(selected) === count(incoming)));
  return { run, selected };
}
