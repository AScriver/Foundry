import { posix, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// Match a failed call site in a wholly new test, not permission errors in
// general. No input (including project-controlled test output) becomes advice.
export function fixtureRepair({ error, patch, cwd, node, baseline, check }) {
  if (check !== 'command' || node?.type !== 'check' || !node.id || !node.checks?.includes('command') ||
      baseline?.status !== 'passed' || !Array.isArray(baseline.results) || !Array.isArray(node.argv)) return false;
  const prior = baseline.results.filter((r) => r?.nodeId === node.id && r.check === check);
  if (prior.length !== 1 || prior[0].ok !== true || !isDeepStrictEqual(node.argv, prior[0].argv)) return false;
  const [bin, flag, ...rest] = node.argv;
  if (bin !== 'node' || flag !== '--test' || rest.pop() !== 'test/*.test.mjs' ||
      (rest.length && (rest.length !== 1 || !/^--test-skip-pattern=\^[^\r\n]+\$$/.test(rest[0])))) return false;

  const message = typeof error === 'string' ? error : error?.message;
  if (typeof patch !== 'string' || typeof message !== 'string' || typeof cwd !== 'string') return false;
  const windows = /^[A-Za-z]:\\/.test(cwd);
  const path = windows ? win32 : posix;
  if (!path.isAbsolute(cwd) || path.normalize(cwd) !== cwd || /[\0\r\n]/.test(cwd)) return false;
  const [head, ...failures] = message.replaceAll('\r\n', '\n').split(/^test at /m);
  if (!/^(?:Project command: )?node · exit 1\n/.test(head) || !failures.length ||
      /Error:|ENOENT|not found|ERR_MODULE_NOT_FOUND|EACCES/.test(head)) return false;

  const files = patch.replaceAll('\r\n', '\n').split(/^diff --git /m).slice(1);
  for (const failure of failures) {
    const match = /^(test[\\/][\w-]+(?:\.[\w-]+)*\.test\.mjs):\d+:\d+\n✖ [^\n]+\n  Error: EPERM: operation not permitted, mkdtemp '([^'\n]+)'\n +at mkdtempSync \(node:fs:\d+:\d+\)\n +at ([^\n]+)/.exec(failure);
    if (!match || failure.split('Error:').length !== 2) return false;
    const file = match[1].replaceAll('\\', '/');
    const sections = files.filter((part) => part.startsWith('a/' + file + ' b/' + file + '\n'));
    if (sections.length !== 1) return false;
    const lines = sections[0].split('\n');
    if (lines[1] !== 'new file mode 100644' || lines[3] !== '--- /dev/null' || lines[4] !== '+++ b/' + file ||
        !/^@@ -0,0 \+1(?:,\d+)? @@$/.test(lines[5])) return false;
    const url = pathToFileURL(path.join(cwd, file), { windows }).href;
    const [caller, location] = match[3].split(url + ':');
    if (!/^(?:[\w.<>]+ \()?$/.test(caller) || !/^\d+:\d+\)?$/.test(location)) return false;
    const source = lines[5 + Number(location.split(':')[0])];
    const call = /^\+\s*(?:(?:const|let|var)\s+\w+\s*=\s*|return\s+)?mkdtempSync\(\s*join\(\s*process\.cwd\(\)\s*,\s*(['"])(\.?[\w][\w-]{0,48}-)\1\s*\)\s*\)\s*;?\s*$/.exec(source);
    if (!call || match[2] !== path.join(cwd, call[2] + 'XXXXXX')) return false;
  }
  return 'Use node:os tmpdir() instead of process.cwd() for the new test’s mkdtempSync fixture. Preserve cleanup and all assertions; do not change permissions or skip tests.';
}
