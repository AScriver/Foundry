const projectKeys = ['source', 'ref', 'scope', 'guards', 'verification', 'lessons', 'fullVerification'];

export function projectFields(factory) {
  const fields = {};
  for (const key of projectKeys) {
    if (Object.hasOwn(factory, key)) fields[key] = factory[key];
  }
  return structuredClone(fields);
}

export function bindProject(factory, profile) {
  const changed = factory.projectId !== profile.id || factory.source !== profile.source;
  const bound = structuredClone(factory);
  for (const key of projectKeys) delete bound[key];
  Object.assign(bound, projectFields(profile));
  bound.projectId = profile.id;
  if (bound.verification || bound.fullVerification) bound.requireApproval = true;

  if (!changed) return bound;
  for (const layer of bound.layers) {
    for (const node of layer.nodes) {
      if (node.type === 'input') {
        node.brief = '';
        node.criteria = '';
      } else if (node.type === 'agent') {
        node.instructions = '';
      } else if (node.type === 'gate') {
        node.instructions = 'Review the changes and verification results before approving.';
      } else if (node.type === 'check') {
        node.checks = ['changes'];
        delete node.argv;
      }
    }
  }
  return bound;
}
