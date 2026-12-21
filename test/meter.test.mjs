import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { runMetered } from '../server/meter.mjs';

const ids = { threadId: 'T', turnId: 'U' };
const notify = (method, fields = {}) => ({ method, params: { ...ids, ...fields } });
const finish = (status = 'completed', fields = {}) =>
  notify('turn/completed', { turn: { id: 'U', status, ...fields } });
const usage = (total, fields = {}) => notify('thread/tokenUsage/updated', { tokenUsage: { total }, ...fields });
const total = { inputTokens: 20, outputTokens: 4, cachedInputTokens: 16 };
const counted = { input_tokens: 20, output_tokens: 4, cached_input_tokens: 16 };
const message = (text, phase) => notify('item/completed', { item: { type: 'agentMessage', text, phase } });

// Only mocked JSONL pipes. No real app server, credentials or model invocation.
function session(t, { events = [], interrupt, alter, beforeReply, ...settings } = {}) {
  const requests = [],
    labels = [],
    updates = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let spawn,
    closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    child.stderr.end();
    child.stdout.end();
    child.emit('close', 0);
  };
  function publish(data) {
    const wire = Buffer.from(JSON.stringify(data) + '\r\n');
    for (let i = 0; i < wire.length; i += 7) child.stdout.write(wire.subarray(i, i + 7));
  }
  child.stdin.on('end', () => queueMicrotask(close));
  child.stdin.on('data', (wire) => {
    const req = JSON.parse(wire.toString());
    requests.push(req);
    queueMicrotask(() => {
      if (closed) return;
      if (req.method === 'initialize') {
        child.stderr.write('Private error details');
        publish({ id: req.id, result: { userAgent: 'mock' } });
      }
      if (req.method === 'thread/start') {
        const result = {
          thread: { id: 'T', ephemeral: true },
          cwd: req.params.cwd,
          approvalPolicy: 'never',
          sandbox: {
            type: req.params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly',
            networkAccess: false,
          },
        };
        alter?.(result);
        publish({ id: req.id, result });
      }
      if (req.method === 'turn/start') {
        const turn = { id: 'U', status: 'inProgress' };
        if (beforeReply) publish(notify('turn/started', { turn }));
        publish({ id: req.id, result: { turn } });
        if (!beforeReply) publish(notify('turn/started', { turn }));
        for (const event of events) publish(event);
      }
      if (req.method === 'turn/interrupt') {
        publish({ id: req.id, result: {} });
        for (const event of interrupt || [finish('interrupted')]) publish(event);
      }
    });
  });
  t.mock.method(childProcess, 'spawn', (path, args, options) => {
    spawn = { path, args, options };
    return child;
  });
  const run = runMetered({
    cli: { path: process.execPath, version: '0.179.0-alpha.5.1' },
    env: { worker: '1' },
    cwd: process.cwd(),
    prompt: 'Private prompt\nwith Unicode ★',
    access: 'read-only',
    timeoutMs: 3000,
    stopTree: () => queueMicrotask(close),
    onUsage: (u) => updates.push(u),
    onEvent: (label) => labels.push(label),
    ...settings,
  });
  return { run, requests, labels, updates, spawn };
}

test('private stdio, restricted thread, cumulative counters, sanitized progress, transient error and final reply', async (t) => {
  const command = { type: 'commandExecution', command: 'Private command', exitCode: 1, durationMs: 12 };
  const file = { type: 'fileChange', status: 'completed', changes: [{ path: 'Private path' }] };
  const { run, requests, labels, updates, spawn } = session(t, {
    beforeReply: true,
    model: 'chosen',
    effort: 'medium',
    toolOutputTokenLimit: 1300,
    events: [
      usage({ inputTokens: 3, outputTokens: 0 }),
      usage(total, { threadId: 'wrong' }),
      notify('error', { error: { message: 'Private', codexErrorInfo: 'unauthorized' }, willRetry: true }),
      notify('item/started', { item: command }),
      notify('item/completed', { item: command }),
      notify('item/started', { item: file }),
      notify('item/completed', { item: file }),
      notify('item/completed', { item: { type: 'reasoning', text: 'Private' } }),
      message('Private', 'commentary'),
      usage(total),
      message(' Confirm ✓ ', 'final_answer'),
      { ...message('Wrong', 'final_answer'), params: { ...message('Wrong').params, turnId: 'other' } },
      finish(),
    ],
  });
  assert.deepEqual(await run, { text: 'Confirm ✓', usage: counted });
  assert.deepEqual(updates, [{ input_tokens: 3, output_tokens: 0 }, counted]);
  assert.deepEqual(labels, [
    'Codex session started',
    'Agent working',
    'Running a workspace command',
    'Workspace command · exit 1 · 12ms',
    'Editing workspace files',
    'File change processed · 1 paths',
  ]);
  assert.deepEqual(
    requests.map((r) => r.method),
    ['initialize', 'initialized', 'thread/start', 'turn/start'],
  );
  assert.deepEqual(requests[2].params, {
    cwd: process.cwd(),
    ephemeral: true,
    approvalPolicy: 'never',
    sandbox: 'read-only',
    model: 'chosen',
  });
  assert.equal(requests[3].params.effort, 'medium');
  assert.match(requests[3].params.input[0].text, /Unicode ★/);
  assert.equal(spawn.options.shell, false);
  assert.equal(spawn.options.windowsHide, true);
  assert.deepEqual(spawn.options.env, { worker: '1' });
  assert.ok(!spawn.args.join(' ').includes('Private'));
  for (const option of [
    'stdio://',
    'sandbox_workspace_write.network_access=false',
    'web_search="disabled"',
    'features.multi_agent=false',
    'features.multi_agent_v2=false',
    'tool_output_token_limit=1300',
  ])
    assert.ok(spawn.args.includes(option));
});

test('threshold cancellation interrupts the matching turn, records late usage and never accepts a race to completion', async (t) => {
  const limit = Object.assign(new Error('Limit reached'), { budget: true });
  const { run, requests } = session(t, {
    access: 'workspace-write',
    onUsage: () => {
      throw limit;
    },
    events: [usage({ inputTokens: 10, outputTokens: 1 })],
    interrupt: [usage(total), message('Should not deliver'), finish()],
  });
  await assert.rejects(run, (error) => error === limit && error.budget);
  assert.deepEqual(limit.usage, counted);
  assert.ok(!limit.usagePartial);
  assert.equal(requests[2].params.sandbox, 'workspace-write');
  assert.deepEqual(requests.at(-1), { id: 4, method: 'turn/interrupt', params: ids });
});

test('completion cannot erase regressive or malformed usage after interruption', async (t) => {
  for (const late of [
    { inputTokens: 5, outputTokens: 2 },
    { inputTokens: 7, outputTokens: 2 },
    { inputTokens: 6, outputTokens: -1 },
    { outputTokens: 4 },
  ]) {
    const limit = Object.assign(new Error('Limit reached'), { budget: true });
    const { run } = session(t, {
      onUsage: () => {
        throw limit;
      },
      events: [usage({ inputTokens: 4, outputTokens: 1 })],
      interrupt: [usage({ inputTokens: 6, outputTokens: 3 }), usage(late), finish()],
    });
    await assert.rejects(run, (error) => error === limit);
    assert.deepEqual(limit.usage, { input_tokens: 6, output_tokens: 3 });
    assert.equal(limit.usagePartial, true);
  }
});

test('true zero is preserved; invalid or absent counters are not zero-filled; lastAgentMessage fallback', async (t) => {
  const { run } = session(t, {
    events: [
      usage({ inputTokens: 0, outputTokens: -1, cachedInputTokens: null }),
      message('not a final message', 'commentary'),
      finish('completed', { lastAgentMessage: 'Final' }),
    ],
  });
  assert.deepEqual(await run, { text: 'Final', usage: { input_tokens: 0 } });
});

test('a terminal failure preserves counters without stderr, tool output or provider messages', async (t) => {
  const { run } = session(t, {
    events: [usage(total), message('Private'), finish('failed', { error: { message: 'Private' } })],
  });
  await assert.rejects(run, (error) => {
    assert.deepEqual(error.usage, counted);
    assert.doesNotMatch(error.message, /Private/);
    return /failed/.test(error.message);
  });
});
test('never treats a commentary message as a terminal reply', async (t) => {
  const { run } = session(t, { events: [message('Private', 'commentary'), finish()] });
  await assert.rejects(run, /without a final message/);
});
test('rejects a broader sandbox before sending any prompt', async (t) => {
  const { run, requests } = session(t, {
    alter: (r) => {
      r.sandbox.networkAccess = true;
    },
  });
  await assert.rejects(run, /sandbox/);
  assert.ok(!requests.some((r) => r.method === 'turn/start'));
});
test('timeout asks for an interrupt and falls back to process cleanup if ignored', async (t) => {
  const { run, requests } = session(t, { timeoutMs: 25, interrupt: [] });
  await assert.rejects(run, /timed out/);
  assert.equal(requests.at(-1).method, 'turn/interrupt');
});
test('operator abort interrupts a live turn and carries usage', async (t) => {
  const controller = new AbortController();
  const { run, requests } = session(t, {
    signal: controller.signal,
    onUsage: () => controller.abort(),
    events: [usage(total)],
  });
  await assert.rejects(run, (error) => error.name === 'AbortError' && error.usage?.input_tokens === 20);
  assert.equal(requests.at(-1).method, 'turn/interrupt');
});
