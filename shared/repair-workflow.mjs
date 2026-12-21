import { edgesFor } from './graph.mjs';

// Both the preflight UI and the evidence index must notice changes to the
// work itself, but a new task, display name or budget is not a new workflow.
export function repairWorkflow(factory) {
  return [
    factory.verification, !!factory.fullVerification, factory.guards, factory.lessons,
    factory.layers.map(layer => layer.nodes.map(node =>
      Object.keys(node).sort()
        .filter(key => node[key] !== undefined && !['name', 'brief', 'criteria', 'previewBranch', 'filename', 'position'].includes(key))
        .map(key => [key, node[key]]))),
    edgesFor(factory).map(edge => [edge.from, edge.to, edge.when]),
  ];
}
