import test from 'node:test';
import assert from 'node:assert/strict';
import { parallelConflicts } from '../shared/parallel-conflicts.mjs';

test('returns sorted unique left spellings without modifying either list', () => {
  const left = Object.freeze(['z', 'Src/A', 'src/a', 'z', 'other', 'Src/A']);
  const right = Object.freeze(['SRC/a', 'z', 'z']);
  assert.deepEqual(parallelConflicts(left, right), ['Src/A', 'src/a', 'z']);
});

test('matches files against subtrees in either direction at component boundaries', () => {
  const left = ['src/lib', 'docs/old/page', 'src/lib.js', 'src/lib2', 'docs/older', 'src/sibling'];
  const right = ['SRC/Lib/deep/file', 'Docs/OLD', 'src/another'];
  assert.deepEqual(parallelConflicts(left, right), ['docs/old/page', 'src/lib']);
  assert.deepEqual(parallelConflicts(right, left), ['Docs/OLD', 'SRC/Lib/deep/file']);
});

test('preserves Unicode and literal spaces rather than trimming path components', () => {
  const left = ['Été/新 文件', ' a/b ', 'a/b', ' a/b'];
  assert.deepEqual(parallelConflicts(left, ['été/新 文件', ' a/b ']), [' a/b ', 'Été/新 文件']);
});

test('matches Greek final sigma aliases in filenames and subtree boundaries', () => {
  assert.deepEqual(parallelConflicts(['Σ.txt'], ['ς.txt']), ['Σ.txt']);
  assert.deepEqual(parallelConflicts(['src/ς'], ['SRC/Σ/file']), ['src/ς']);
  assert.deepEqual(parallelConflicts(['Σ/file'], ['ς']), ['Σ/file']);
});

test('Windows ordinal comparison keeps dotless ı distinct from ASCII I', () => {
  assert.deepEqual(parallelConflicts(['ı', 'i'], ['I']), ['i']);
  assert.deepEqual(parallelConflicts(['I/file', 'ı/file'], ['ı']), ['ı/file']);
});

test('long s stays distinct from ASCII s in exact matches and both subtree directions', () => {
  assert.deepEqual(parallelConflicts(['ſ', 'ſ/a', 'S', 's/a'], ['S']), ['S', 's/a']);
  assert.deepEqual(parallelConflicts(['S', 'ſ'], ['ſ/a']), ['ſ']);
});

test('ordinal comparison does not expand a single character into multiple letters', () => {
  assert.deepEqual(parallelConflicts(['straße'], ['STRASSE']), []);
});

test('empty lists have no conflicts', () => {
  assert.deepEqual(parallelConflicts([], []), []);
  assert.deepEqual(parallelConflicts(['a'], []), []);
  assert.deepEqual(parallelConflicts([], ['a']), []);
});

test('rejects invalid lists and paths on either side even without possible matches', () => {
  const invalid = [null, undefined, 1, {}, '', ' ', '/a', 'C:/a', 'd:a', 'a\\b', 'a\0b',
    '.', '..', './a', 'a/../b', 'a/.', 'a//b', 'a/', 'a/ \t/b'];
  for (const list of [null, {}, 'a', Array(1), ...invalid.map((value) => ['ok', value])]) {
    assert.throws(() => parallelConflicts(list, []), Error);
    assert.throws(() => parallelConflicts([], list), Error);
  }
  assert.throws(() => parallelConflicts(['a/b/..'], ['a']), Error);
});

test('handles thousands of paths sharing a directory', () => {
  const left = Array.from({ length: 10000 }, (_, i) => 'src/' + i);
  const right = left.map((path) => path + '.js');
  right.push('SRC/9999/file', 'src/42');
  assert.deepEqual(parallelConflicts(left, right), ['src/42', 'src/9999']);
});
