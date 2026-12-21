import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { validateGuards } from '../shared/source-guard.mjs';
import { checkGuardPatch, checkGuards } from '../server/source-guard.mjs';
import { prepareWorkspace } from '../server/workspace.mjs';

const guard = { path: 'src/', forbid: 'private.*', hint: 'Use public API.' };
const git = (cwd, ...args) => promisify(execFile)('git', [
  '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args,
], { cwd, windowsHide: true });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'foundry-guards-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(root, 'source');
  await mkdir(join(source, 'src'), { recursive: true });
  await git(source, 'init', '--quiet');
  await writeFile(join(source, 'src', 'old name'), 'private.*\n' + 'stable\n'.repeat(20) + 'last\n');
  await git(source, 'add', '.');
  await git(source, 'commit', '-qm', 'fixture');
  return (await prepareWorkspace(join(root, 'run'), source)).cwd;
}

test('optional guards require bounded literal paths and single-line fields', async () => {
  await checkGuards('unused');
  await checkGuards('unused', []);
  validateGuards(Array(12).fill({ ...guard, path: 'some dir/file.js' }));
  for (const invalid of [null, {}, Array(13).fill(guard), [null], [{}], [{ ...guard, extra: true }]]) {
    assert.throws(() => validateGuards(invalid), Error);
  }
  for (const path of ['/x', 'a//b', 'a/../', './x', '.GIT/config', 'x\\y', 'C:x', 'a*', '?', '[a]', 'a/.', 'a//']) {
    assert.throws(() => validateGuards([{ ...guard, path }]));
  }
  for (const key of Object.keys(guard)) {
    for (const value of [false, '', '  ', 'a\nb', 'a\rb', 'a\u2028b', '\ud800', 'x'.repeat(501)]) {
      assert.throws(() => validateGuards([{ ...guard, [key]: value }]));
    }
  }
});

test('checks added lines only across renames, staging and agent commits; redacts source', async t => {
  const cwd = await fixture(t);
  const file = join(cwd, 'src', 'new name');
  await rename(join(cwd, 'src', 'old name'), file);
  await checkGuards(cwd, [guard]);
  const body = 'private.*\nprivateXYZ\n' + 'stable\n'.repeat(20);
  await writeFile(file, body + 'safe');
  await checkGuards(cwd, [guard]);
  await writeFile(file, body + '++ sensitive private.*');
  await git(cwd, 'add', '-A');
  const check = () => assert.rejects(checkGuards(cwd, [{ ...guard, path: 'src/old name' }, guard]),
    { message: 'Guard 2 at src/new name: Use public API.' });
  await check();
  await git(cwd, 'commit', '-qm', 'agent');
  await check();
  await rm(file);
  await checkGuards(cwd, [guard]);
});

test('untracked quoted names, exact file and directory boundaries, binary coverage', async t => {
  const cwd = await fixture(t);
  const path = 'src/é new';
  await writeFile(join(cwd, 'src', 'empty'), '');
  await checkGuards(cwd, [guard]);
  await writeFile(join(cwd, path), 'private.*');
  await checkGuards(cwd, ['src', 'sr/', 'Src/', path + '/', 'src/é'].map(name => ({ ...guard, path: name })));
  await assert.rejects(checkGuards(cwd, [{ ...guard, path }]), /Guard 1 at src\/é new/);
  await writeFile(join(cwd, path), Buffer.from([0, 1, 2]));
  await checkGuards(cwd, [{ ...guard, path: 'other/' }]);
  await assert.rejects(checkGuards(cwd, [guard]), /binary/);
});

test('redacts repeated forbidden text in covered binary paths', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'src', 'privateAPI-privateAPI.bin'), Buffer.from([0, 1, 2]));
  await assert.rejects(checkGuards(cwd, [{ ...guard, forbid: 'privateAPI' }]), {
    message: 'Guard 1 cannot verify binary file: src/…-….bin'
  });
  await assert.rejects(checkGuards(cwd, [guard, { ...guard, forbid: 'privateAPI' }]), {
    message: 'Guard 1 cannot verify binary file: src/…-….bin'
  });
});

test('redacts every literal occurrence of forbidden text in the path and hint', async t => {
  const cwd = await fixture(t);
  const rule = { ...guard, forbid: '@app.private', hint: 'Replace @app.private with @app.public; avoid @app.private.' };
  await writeFile(join(cwd, 'src', '@app.private.js'), 'sensitive import from @app.private');
  await assert.rejects(checkGuards(cwd, [rule]), {
    message: 'Guard 1 at src/….js: Replace … with @app.public; avoid ….'
  });
});

test('redacts unrelated guards from text and binary diagnostics', async t => {
  const cwd = await fixture(t);
  const rules = [
    { path: 'other/', forbid: 'privateAPI', hint: 'Use public API' },
    { path: 'src/', forbid: 'blocked', hint: 'Replace privateAPI' }
  ];
  const file = join(cwd, 'src', 'privateAPI.js');
  await writeFile(file, 'blocked');
  await assert.rejects(checkGuards(cwd, rules), { message: 'Guard 2 at src/….js: Replace …' });
  await writeFile(file, Buffer.from([0, 1]));
  await assert.rejects(checkGuards(cwd, rules), {
    message: 'Guard 2 cannot verify binary file: src/….js'
  });
});

test('empty file metadata requires consistent object IDs of sufficient length', () => {
  const start = 'diff --git a/src/x b/src/x\nnew file mode 100644\nindex ';
  const empty = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
  const zeros = '0'.repeat(40);
  checkGuardPatch(start + '0000000..e69de29\n', [guard]);
  checkGuardPatch(start + zeros + '..' + empty + '\n', [guard]);
  for (const ids of ['0..e', zeros + '..e', '0'.repeat(64) + '..' + empty, empty + '..' + empty]) {
    assert.throws(() => checkGuardPatch(start + ids + '\n', [guard]), /unsupported/);
  }
});

test('mode-only and rename-only sections reject contradictory file and blob declarations', () => {
  const same = 'diff --git a/src/x b/src/x\n';
  const mode = 'old mode 100644\nnew mode 100755\n';
  const empty = 'new file mode 100644\nindex 0000000..e69de29\n';
  const rename = 'diff --git a/src/x b/src/y\n';
  const moved = 'similarity index 100%\nrename from src/x\nrename to src/y\n';
  const body = '--- a/src/x\n+++ b/src/x\n@@ -1 +1 @@\n-before\n+after\n';
  checkGuardPatch(same + mode, [guard]);
  checkGuardPatch(rename + mode + moved, [guard]);
  checkGuardPatch(same + mode + 'index 1111111..2222222\n' + body, [guard]);
  for (const patch of [
    same + 'new file mode 100644\n' + mode,
    same + 'deleted file mode 100644\n' + mode,
    same + 'new file mode 100644\n' + empty,
    same + mode + mode, same + mode + empty, same + mode + body,
    same + mode.replace('100755', '100644'),
    same + empty + '--- /dev/null\n+++ b/src/x\n@@ -0,0 +1 @@\n+text\n',
    same + 'index 1111111..1111111 100644\n' + body,
    rename + 'new file mode 100644\n' + moved,
    rename + moved + 'index 1111111..2222222 100644\n' + body.replace('b/src/x', 'b/src/y'),
    rename + mode + moved.replace('100%', '99%'),
    rename + moved.replace('100%', '101%'),
  ]) assert.throws(() => checkGuardPatch(patch, [guard]), /unsupported/);
});

test('invalid paths, ambiguous encodings and context-only changes do not count as safe', () => {
  const mode = '\nold mode 100644\nnew mode 100755\n';
  for (const patch of [
    null, false, 'diff --git a/src/../x b/src/../x' + mode,
    'diff --git "a/src\\057x" "b/src\\057x"' + mode,
    'diff --git "a/src/\\377" "b/src/\\377"' + mode,
    'diff --git a/src/x b/src/x\n--- a/src/x\n+++ b/src/x\n@@ -1 +1 @@\n context\n',
  ]) assert.throws(() => checkGuardPatch(patch, [guard]), /unsupported/);
});

test('redaction does not recreate a forbidden overlapping literal or expose an added line', () => {
  const patch = 'diff --git a/src/only b/src/only\n--- a/src/only\n+++ b/src/only\n@@ -1 +1 @@\n-before\n+source only\n';
  const rules = [{ ...guard, forbid: 'only', hint: 'Avoid only' }, { ...guard, forbid: '…' }];
  assert.throws(() => checkGuardPatch(patch, rules), { message: 'Guard 1 at src/■: Avoid ■' });
});

test('hunk ranges cannot overlap, go backwards or disagree on unchanged gaps', () => {
  const start = 'diff --git a/src/x b/src/x\n--- a/src/x\n+++ b/src/x\n';
  const first = '@@ -2 +2,2 @@\n-a\n+b\n+c\n';
  checkGuardPatch(start + first + '@@ -5 +6 @@\n-d\n+e\n', [guard]);
  checkGuardPatch(start + '@@ -0,0 +1 @@\n+b\n@@ -4 +4,0 @@\n-d\n', [guard]);
  for (const next of [first, ...['-1 +1', '-3 +3', '-5 +5', '-0 +0'].map(range =>
    '@@ ' + range + ' @@\n-d\n+e\n')]) {
    assert.throws(() => checkGuardPatch(start + first + next, [guard]), /unsupported/);
  }
});

test('an unterminated final line must end the corresponding side of the patch', () => {
  const start = 'diff --git a/src/x b/src/x\n--- a/src/x\n+++ b/src/x\n';
  const end = '\\ No newline at end of file\n';
  const final = '@@ -1 +1 @@\n-a\n' + end + '+b\n' + end;
  checkGuardPatch(start + final, [guard]);
  assert.throws(() => checkGuardPatch(start + final + '@@ -2 +2 @@\n-b\n+c\n', [guard]), /unsupported/);
  assert.throws(() => checkGuardPatch(start + '@@ -1 +1,2 @@\n-a\n+b\n' + end + '+c\n', [guard]), /unsupported/);
});

test('rejects unsupported headers, mismatched destinations and truncated hunks', () => {
  const start = 'diff --git a/src/x b/src/x\n--- a/src/x\n';
  for (const patch of ['unknown\n', start, start + '+++ b/y\n@@ -1 +1 @@\n-a\n+b\n',
    start + '+++ b/src/x\n@@ -1 +1 @@\n-a\n', start + '+++ b/src/x\nunexpected\n']) {
    assert.throws(() => checkGuardPatch(patch, [guard]), /unsupported/);
  }
});
