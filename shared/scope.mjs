// Git snapshots, the editor and delivery must agree about path boundaries.
function validPath(name) {
  return typeof name === 'string' && name.isWellFormed() && !name.split('/').some((part) =>
    !part ||
    part === '.' ||
    part === '..' ||
    /^\.git$/i.test(part) ||
    /[<>:"\\|?*\x00-\x1f]|[ .]$/.test(part) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)
  );
}

export function checkProjectPath(name) {
  if (!validPath(name)) throw new Error('Unsupported project path: ' + name);
}

export function normalizeScope(scope = []) {
  if (!Array.isArray(scope) || scope.length > 32)
    throw new Error('Use an array of up to 32 project scope paths.');
  const result = [];
  for (const [i, name] of scope.entries()) {
    if (typeof name !== 'string' || name.length > 500 || name !== name.trim() ||
        /[\[\]\x7f-\x9f]/.test(name) || !validPath(name.replace(/\/$/, '')))
      throw new Error('Scope line ' + (i + 1) + ': use a literal relative Git path, e.g. src/ or README.md (500 characters max).');
    if (result.includes(name)) throw new Error('Duplicate project scope path: ' + name);
    result.push(name);
  }
  if (result.join('\n').length > 4096)
    throw new Error('Use at most 4,096 characters for project scope paths.');
  return result.sort();
}

export function inScope(name, scope = []) {
  return validPath(name) && (scope.length === 0 ||
    scope.some((entry) => entry.endsWith('/') ? name.startsWith(entry) : name === entry));
}
