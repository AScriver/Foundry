import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { ensure } from '../shared/blueprint.mjs';
import { checkProjectPath, inScope } from '../shared/scope.mjs';
import { git, prepareWorkspace, requireOutsideSource, resolveSource } from './workspace.mjs';

// HEAD is a moving alias. Bind it to the original branch so checking out
// the just-created candidate can't be mistaken for incorporating it.
export async function targetBranch(factory) {
  const name = await git(factory.source)([
    'rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', factory.ref || 'HEAD',
  ]).catch(() => '');
  return name.trim().startsWith('refs/heads/') ? name.trim() : null;
}

export async function inspectIntegration(task, receipt) {
  ensure(task.targetBranch && task.checkout, 'Integration requires a task pinned to its original local branch and checkout.');
  const { source, sourceRevision, targetBranch: branch } = task;
  const read = git(source);
  const revision = await resolveSource(source, branch);
  ensure(branch !== 'refs/heads/' + receipt.branch &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(receipt.commit), 'Invalid delivery target.');
  const parent = await read(['rev-parse', '--verify', '--end-of-options', receipt.commit + '^']);
  ensure(parent.trim() === sourceRevision, 'Delivered commit no longer matches the original revision.');
  try {
    await read(['merge-base', '--is-ancestor', receipt.commit, revision]);
  } catch (e) {
    if (e.code !== 1) throw e;
    throw new Error('The approved commit is not in ' + branch.slice(11) + '. Merge the reviewed branch first. Squash or cherry-pick commits cannot be verified by ancestry.');
  }
  const names = async (from, to, filter) => (await read([
    'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z',
    '--diff-filter=' + filter, from, to, '--',
  ])).split('\0').filter(Boolean);
  const applied = await names(sourceRevision, receipt.commit, 'AMDT');
  const later = new Set(await names(receipt.commit, revision, 'AMDT'));
  ensure(applied.length && !applied.some(path => later.has(path)),
    'Reviewed files were changed again or reverted on the target. Reassess the current code before claiming prevention.');
  const guards = (await names(sourceRevision, receipt.commit, 'AM'))
    .filter(name => /\.test\.[cm]?js$/.test(name) && !/[\[\]]/.test(name) && inScope(name, task.gitScope));
  return { revision, branch: branch.slice(11), files: applied.length, guards };
}

// Run only a reviewed Node test from the patch. The same file must see a
// named assertion fail on the old code, then pass on the integrated code.
// A parse error, missing module, empty result or skipped test proves nothing.
async function focused(cwd, path, expectFailure) {
  const env = { NO_COLOR: '1' };
  for (const k of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) if (process.env[k]) env[k] = process.env[k];
  let report;
  try {
    const task = promisify(execFile)(process.execPath, [
      '--permission', '--allow-fs-read=' + cwd, '--max-old-space-size=256',
      '--test-isolation=none', '--test-reporter=tap', '--test', './' + path,
    ], { cwd, env, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' });
    task.child.stdin?.end();
    report = (await task).stdout;
  } catch (e) {
    if (!expectFailure || e.code !== 1 || e.killed) throw new Error('Focused test did not complete with the expected outcome.');
    report = e.stdout;
  }
  const lines = report.replace(/\r/g, '');
  const summary = [...lines.matchAll(/^# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)/gm)].at(-1);
  ensure(summary && summary.slice(3).every(count => count === '0'), 'A focused test was skipped, cancelled or did not report its outcome.');
  const entries = [...lines.matchAll(/^(not ok|ok) \d+ - (.+)\n([\s\S]*?)(?=^(?:not ok|ok) \d+ - |^1\.\.\d+)/gm)];
  if (expectFailure) {
    const failures = entries.filter(([,status,,body]) => status === 'not ok' && /^\s+code: ['"]?ERR_ASSERTION['"]?$/m.test(body));
    ensure(failures.length > 0 && failures.length === Number(summary[2]),
      'No isolated assertion regression on the original code. Use a failing example or record integration only.');
    return failures.map(([, , name]) => name);
  }
  ensure(Number(summary[1]) > 0 && summary[2] === '0', 'Expected passing tests on the integrated revision.');
  return entries.filter(([,status]) => status === 'ok').map(([, , name]) => name);
}

export async function proveGuard(task, target, guard, deliveredCommit) {
  checkProjectPath(guard);
  const root = await realpath(tmpdir());
  requireOutsideSource(await realpath(task.source), root);
  const dir = await mkdtemp(join(root, 'foundry-prevention-'));
  try {
    const snapshot = (name, ref) => prepareWorkspace(join(dir, name), task.source, undefined, ref, ref, task.gitScope);
    const before = await snapshot('before', task.sourceRevision);
    const after = await snapshot('delivered', deliveredCommit);
    const prior = join(before.cwd, guard);
    await mkdir(dirname(prior), { recursive: true });
    await writeFile(prior, await readFile(join(after.cwd, guard)));
    const failed = await focused(before.cwd, guard, true);
    const passed = await focused(after.cwd, guard, false);
    ensure(failed.every(name => passed.includes(name)), 'The same failing tests must pass on the reviewed patch.');
    // An unrelated change after delivery must not get credit for the fix.
    const integrated = target.revision === deliveredCommit ? passed :
      await focused((await snapshot('integrated', target.revision)).cwd, guard, false);
    ensure(failed.every(name => integrated.includes(name)), 'The same failing tests must pass on the target.');
    return { path: guard, reproduced: failed.length, passed: integrated.length };
  } finally {
    ensure((await realpath(dir)) === dir && dirname(dir) === root, 'Temporary directory moved; cleanup stopped.');
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
