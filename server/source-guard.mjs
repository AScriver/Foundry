import { createHash } from 'node:crypto';
import { inScope } from '../shared/scope.mjs';
import { validateGuards } from '../shared/source-guard.mjs';
import { createPatch } from './workspace.mjs';

// Git emits only mode and index headers for new/deleted empty files.
const emptyBlobs = ['sha1', 'sha256'].map(hash => createHash(hash).update('blob 0\0').digest('hex'));

function requirePatch(ok) {
  if (!ok) throw new Error('Source guards cannot verify an unsupported or ambiguous Git patch.');
}

// Workspace paths exclude controls, quotes and backslashes. Git may still
// C-quote non-ASCII names, encoding their UTF-8 bytes as octal escapes.
function decodeName(raw) {
  requirePatch(raw && !/[\0\r\t]/.test(raw));
  if (!raw.startsWith('"')) {
    requirePatch(!/["\\]/.test(raw));
    return raw;
  }
  requirePatch(/^"(?:[^"\\]|\\[23][0-7]{2})+"$/.test(raw));
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  try {
    return raw.slice(1, -1).replace(/(?:\\[23][0-7]{2})+/g, bytes =>
      decoder.decode(Uint8Array.from(bytes.split('\\').slice(1), byte => parseInt(byte, 8))));
  } catch {
    requirePatch(false);
  }
}

function prefixed(side, raw) {
  return raw.startsWith('"') ? '"' + side + '/' + raw.slice(1) : side + '/' + raw;
}

function checkSection(section, guards) {
  const lines = section.split('\n');
  const header = lines[0];
  let i = 1;
  let from, to;
  // Git emits at most one mode declaration, then rename information,
  // then the blob index. Never let a later header override an earlier one.
  const created = /^new file mode 100(?:644|755)$/.test(lines[i]);
  const deleted = /^deleted file mode 100(?:644|755)$/.test(lines[i]);
  const modeChange = /^old mode 100(?:644|755)$/.test(lines[i]);
  if (created || deleted) i++;
  if (modeChange) {
    const old = lines[i++].slice(9);
    requirePatch(/^new mode 100(?:644|755)$/.test(lines[i]) && lines[i].slice(9) !== old);
    i++;
  }
  const rename = /^similarity index (100|\d{1,2})%$/.exec(lines[i]);
  if (rename) {
    requirePatch(!created && !deleted && lines[i + 1]?.startsWith('rename from ') && lines[i + 2]?.startsWith('rename to '));
    from = lines[i + 1].slice(12);
    to = lines[i + 2].slice(10);
    i += 3;
  }
  const index = /^index ([a-f0-9]+)\.\.([a-f0-9]+)( 100(?:644|755))?$/.exec(lines[i]);
  const unchanged = rename ? rename[1] === '100' : modeChange && !index;
  let empty = false;
  if (index) {
    const [, before, after, mode] = index;
    // Git can abbreviate text blob IDs even with --binary.
    requirePatch(!unchanged && before !== after && !(mode && (created || deleted || modeChange)) &&
      before.length >= 7 && (before.length <= 40 || before.length === 64) &&
      before.length === after.length &&
      created === /^0+$/.test(before) && deleted === /^0+$/.test(after));
    empty = (created || deleted) && emptyBlobs.some(id => id.startsWith(created ? after : before));
    i++;
  }
  if (created || deleted || modeChange || rename) requirePatch(index || unchanged);

  // Without a rename both labels have equal length, even for names
  // containing spaces or the apparent separator " b/".
  if (from === undefined) {
    const left = header.slice(0, (header.length - 1) / 2);
    from = to = left.startsWith('"') ? '"' + left.slice(3) : left.slice(2);
  }
  const origin = decodeName(from);
  const path = decodeName(to);
  const a = prefixed('a', from);
  const b = prefixed('b', to);
  requirePatch(header === a + ' ' + b && inScope(origin) && inScope(path) && (!rename || origin !== path));
  const covered = guards.flatMap((guard, index) =>
    (guard.path.endsWith('/') ? path.startsWith(guard.path) : path === guard.path)
      ? [{ guard, index }] : []);
  if (i === lines.length) return requirePatch(unchanged || empty);
  requirePatch(!unchanged && !empty);
  if (lines[i] === 'GIT binary patch' || lines[i].startsWith('Binary files ')) {
    if (!covered.length) return;
    const { index } = covered[0];
    throw guardError(guards, 'Guard ' + (index + 1) + ' cannot verify binary file: ' + path);
  }
  requirePatch(lines[i++].replace(/\t$/, '') === '--- ' + (created ? '/dev/null' : a) &&
    lines[i++]?.replace(/\t$/, '') === '+++ ' + (deleted ? '/dev/null' : b) && i < lines.length);
  if (!covered.length) return;
  requirePatch(!section.includes('\0'));

  let oldEnd = 0;
  let newEnd = 0;
  let atEnd = false;
  while (i < lines.length) {
    requirePatch(!atEnd);
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(lines[i++]);
    requirePatch(hunk);
    let oldCount = Number(hunk[2] ?? 1);
    let newCount = Number(hunk[4] ?? 1);
    requirePatch(oldCount || newCount);
    // Empty ranges point after the named line. Convert both to zero-based
    // half-open intervals; skipped unchanged lines must agree on both sides.
    const oldStart = Number(hunk[1]) - (oldCount ? 1 : 0);
    const newStart = Number(hunk[3]) - (newCount ? 1 : 0);
    requirePatch(oldStart >= oldEnd && oldStart - oldEnd === newStart - newEnd);
    oldEnd = oldStart + oldCount;
    newEnd = newStart + newCount;
    requirePatch(Number.isSafeInteger(oldEnd) && Number.isSafeInteger(newEnd) &&
      (!created || oldEnd === 0) && (!deleted || newEnd === 0));
    let changed = false;
    while (oldCount || newCount) {
      const line = lines[i++];
      requirePatch(line && /^[ +\-]/.test(line));
      if (line[0] !== ' ') changed = true;
      if (line[0] !== '+') oldCount--;
      if (line[0] !== '-') newCount--;
      requirePatch(oldCount >= 0 && newCount >= 0);
      if (line[0] === '+') {
        requirePatch(!deleted);
        for (const { guard, index } of covered) {
          if (line.slice(1).includes(guard.forbid)) {
            const message = 'Guard ' + (index + 1) + ' at ' + path + ': ' + guard.hint;
            throw guardError(guards, message);
          }
        }
      }
      if (lines[i] === '\\ No newline at end of file') {
        // A deletion may still be followed by additions in the same hunk.
        requirePatch((line[0] === '+' || oldCount === 0) && (line[0] === '-' || newCount === 0));
        atEnd = true;
        i++;
      }
    }
    requirePatch(changed);
  }
}

function guardError(guards, message) {
  // A replacement must not recreate any configured forbidden text.
  let marker = '…';
  let nextMarker = 0x25a0; // Black square
  while (guards.some(guard => guard.forbid.includes(marker))) {
    marker = String.fromCodePoint(nextMarker++);
  }
  for (const guard of guards) message = message.replaceAll(guard.forbid, marker);
  return new Error(message);
}

export function checkGuardPatch(patch, guards) {
  validateGuards(guards);
  if (!guards?.length || patch === '') return;
  requirePatch(typeof patch === 'string' && patch.isWellFormed());
  requirePatch(patch.startsWith('diff --git ') && patch.endsWith('\n'));
  for (const section of patch.slice(11, -1).split('\ndiff --git ')) checkSection(section, guards);
}

export async function checkGuards(cwd, guards, signal) {
  validateGuards(guards);
  if (guards?.length) checkGuardPatch(await createPatch(cwd, signal), guards);
}
