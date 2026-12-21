import { changedPaths } from './workspace.mjs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { changeRules, diffAssertions, jsonAssertions, operations, targets, validateUtility } from '../shared/blueprint.mjs';

const maxTextBytes = 1024 * 1024;
const textRule = (rule) => ['includes', 'excludes'].includes(rule.operator);
const normalize = (s) => s.replaceAll('\r\n', '\n');
function compare(text, rule) {
  const found = normalize(text).includes(normalize(rule.value));
  return rule.operator === 'includes' ? found : !found;
}

function compareJson(text, rule) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { passed: false, reason: 'Invalid JSON' };
  }
  for (const token of rule.pointer.split('/').slice(1)) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' ||
        (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) || !Object.hasOwn(value, key))
      return { passed: false, reason: 'JSON Pointer not found' };
    value = value[key];
  }
  if (rule.operator === 'jsonType') {
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    return type === rule.value ? { passed: true } : { passed: false, reason: 'Wrong JSON type' };
  }
  return value === JSON.parse(rule.value) ? { passed: true } : { passed: false, reason: 'Wrong JSON value' };
}

// These rules inspect only regular files. A missing file fails both substring
// tests; "absent" is explicit and never masks permissions, links or read errors.
async function inspect(cwd, rule, signal) {
  const json = Object.hasOwn(jsonAssertions, rule.operator);
  const root = await realpath(cwd);
  let path = root;
  const parts = rule.path.split(/[\\/]/);
  for (const [index, part] of parts.entries()) {
    signal?.throwIfAborted();
    path = join(path, part);
    const info = await lstat(path).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) return { passed: rule.operator === 'absent', reason: json ? 'Missing file' : '' };
    if (
      info.isSymbolicLink() ||
      (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
    )
      throw new Error('Expected a regular workspace file without links: ' + rule.path);
    const actual = relative(root, await realpath(path));
    if (isAbsolute(actual) || /^(?:\.\.|\.git)(?:[\\/]|$)/i.test(actual))
      throw new Error('Unsafe workspace path: ' + rule.path);
  }
  if (!json && !textRule(rule)) return { passed: rule.operator === 'exists' };
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > maxTextBytes)
      throw new Error('Choose a regular UTF-8 file no larger than 1 MiB: ' + rule.path);
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, offset, info.size - offset, offset);
      if (!bytesRead) throw new Error('File changed during verification: ' + rule.path);
      offset += bytesRead;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (text.includes('\0')) throw new Error('Choose a UTF-8 text file: ' + rule.path);
    return json ? compareJson(text, rule) : { passed: compare(text, rule) };
  } finally {
    await file.close();
  }
}

function evaluateChanges(rule, paths) {
  const rules = changeRules(rule.path);
  const within = rule.operator === 'within';
  const routing = rule.operator === 'changed';
  const hits = paths.filter(path => {
    const match = rules.some(name => name.endsWith('/') ? path.startsWith(name) : path === name);
    return within ? !match : match;
  });
  const passed = routing ? hits.length > 0 : hits.length === 0 && (!within || paths.length > 0);
  const sample = list => list.slice(0, 4).map(name => JSON.stringify(name.slice(0, 120))).join(', ') +
    (list.length > 4 ? ', …' : '');
  const label = routing ? targets.changes : diffAssertions[rule.operator];
  const detail = within && !paths.length ? 'nonempty diff required'
    : hits.length + (within ? ' outside scope' : ' matched') + (hits.length ? ': ' + sample(hits) : '');
  return { passed, text: label + ' [' + sample(rules) + '] · ' + paths.length + ' changed · ' + detail };
}

export async function runUtility({
  node, cwd, brief = '', criteria = '', inputs = [], signal, preview = false, readChanges = changedPaths,
}) {
  signal?.throwIfAborted();
  validateUtility(node);
  if (node.type === 'condition') {
    if (preview && ['file', 'inputs', 'docs', 'changes'].includes(node.target)) {
      const branch = node.previewBranch ?? 'yes';
      return { branch, text: 'Preview only. Simulated ' + targets[node.target] + ' → ' + branch + '.' };
    }
    if (node.target === 'changes') {
      const result = evaluateChanges(node, await readChanges(cwd, signal));
      signal?.throwIfAborted();
      const branch = result.passed ? 'yes' : 'no';
      return { branch, text: result.text + ' → ' + branch };
    }
    if (node.target === 'docs') {
      const paths = await changedPaths(cwd, signal);
      const docsOnly = paths.length > 0 && paths.every((name) => /\.(md|markdown|rst|adoc)$/i.test(name));
      return {
        branch: docsOnly ? 'yes' : 'no',
        text:
          (docsOnly ? 'Documentation only' : 'Full verification') +
          ' · ' +
          paths.length +
          ' changed paths\n' +
          paths.slice(0, 50).join('\n').slice(0, 3000),
      };
    }
    const text = { brief, criteria, inputs: inputs.map((item) => item.text || '').join('\n') }[node.target];
    const match = node.target === 'file' ? (await inspect(cwd, node, signal)).passed : compare(text, node);
    signal?.throwIfAborted();
    const branch = match ? 'yes' : 'no';
    const label = node.target === 'file' ? node.path : targets[node.target];
    return {
      branch,
      text: (preview ? 'Preview only. ' : '') + label + ' · ' + operations[node.operator] + ' → ' + branch + '.',
    };
  }

  if (preview) return { text: 'Preview only. Would evaluate ' + node.assertions.length + ' assertion(s).' };
  const lines = [];
  let paths;
  let failures = 0;
  for (const [i, rule] of node.assertions.entries()) {
    let passed, detail;
    if (Object.hasOwn(diffAssertions, rule.operator)) {
      paths ??= await readChanges(cwd, signal);
      const result = evaluateChanges(rule, paths);
      passed = result.passed;
      detail = result.text;
    } else {
      const result = await inspect(cwd, rule, signal);
      passed = result.passed;
      detail = rule.path + ' · ' + (operations[rule.operator] ?? jsonAssertions[rule.operator]);
      if (result.reason) detail += ' · ' + result.reason;
      if (!passed && Object.hasOwn(jsonAssertions, rule.operator) && rule.failureHint?.trim())
        detail += ' · Hint: ' + rule.failureHint.trim();
    }
    signal?.throwIfAborted();
    if (!passed) failures++;
    lines.push(i + 1 + '. ' + (passed ? 'PASS' : 'FAIL') + ' · ' + detail);
  }
  const text = lines.join('\n');
  if (failures)
    throw Object.assign(new Error(failures + ' acceptance assertion(s) failed.\n' + text), {
      repairable: true,
    });
  return { text };
}
