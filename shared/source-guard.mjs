import { inScope } from './scope.mjs';

function singleLine(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.isWellFormed() && value.trim() &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
}

function literalPath(path) {
  return singleLine(path, 500) && !/[\[\]{}]/.test(path) &&
    inScope(path.replace(/\/$/, '')) && path.split('/').every(part => part === part.trim());
}

export function validateGuards(guards) {
  if (guards === undefined) return;
  if (!Array.isArray(guards) || guards.length > 12) throw new Error('Provide at most 12 source guards.');
  for (const [i, guard] of guards.entries()) {
    if (!guard || typeof guard !== 'object' || Array.isArray(guard) ||
        Reflect.ownKeys(guard).length !== 3 ||
        !['path', 'forbid', 'hint'].every(key => Object.hasOwn(guard, key)) ||
        !literalPath(guard.path) || !singleLine(guard.forbid, 500) || !singleLine(guard.hint, 240)) {
      throw new Error('Guard ' + (i + 1) + ': use a literal relative Git path and short single-line forbid and hint values.');
    }
  }
}
