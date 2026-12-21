function ordinalKey(part) {
  // Uppercase unifies σ and ς. Keep ordinal matches one-to-one (never ß → SS).
  let key = '';
  for (const character of part) {
    // Ordinal comparison preserves dotless i and long s, unlike JS uppercasing.
    const upper = character === '\u0131' || character === '\u017f' ? character : character.toUpperCase();
    key += upper.length === character.length ? upper : character.toLowerCase();
  }
  return key;
}

function pathParts(path) {
  if (typeof path !== 'string' || /^[a-z]:/i.test(path) || path.includes('\\') || path.includes('\0')) {
    throw new Error('Expected a relative Git path');
  }
  const parts = path.split('/');
  if (parts.some((part) => !part.trim() || part === '.' || part === '..')) {
    throw new Error('Invalid Git path component');
  }
  return parts.map(ordinalKey);
}

const node = () => ({ file: false, children: new Map() });

function overlaps(current, parts) {
  for (const part of parts) {
    current = current.children.get(part);
    if (!current) return false;
    if (current.file) return true;
  }
  // The entire left path is a directory containing a right-side file.
  return current.children.size > 0;
}

export function parallelConflicts(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) {
    throw new Error('Expected two arrays of Git paths');
  }
  const root = node();
  for (const path of right) {
    let current = root;
    for (const part of pathParts(path)) {
      if (!current.children.has(part)) current.children.set(part, node());
      current = current.children.get(part);
    }
    current.file = true;
  }

  const conflicts = new Set();
  for (const path of left) {
    if (overlaps(root, pathParts(path))) conflicts.add(path);
  }
  return [...conflicts].sort();
}
