import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { detectCodex, runCodex, runProjectCommand } from '../server/codex.mjs';

const request = { cwd: process.cwd(), prompt: 'line 1\n--model fake & "args" 🧰' };
const complete = {
  type: 'turn.completed',
  usage: { input_tokens: 31, cached_input_tokens: 17, output_tokens: 8 },
};
const answer = { type: 'item.completed', item: { type: 'agent_message', text: 'Done ✓' } };

// No account, CLI install, or API usage is needed for this suite.
function fakeInstall(t) {
  const previous = process.env.CODEX_APP_RUNTIME_CLI_PATH;
  process.env.CODEX_APP_RUNTIME_CLI_PATH = process.execPath;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_APP_RUNTIME_CLI_PATH;
    else process.env.CODEX_APP_RUNTIME_CLI_PATH = previous;
  });
  const original = childProcess.execFile;
  t.mock.method(childProcess, 'execFile', (path, args, options, callback) => {
    if (path === process.execPath && args[0] === '--version') return callback(null, 'codex-cli 1.2.3-alpha.1\n');
    if (path === process.execPath && args[1] === '--help') return callback(null, '--no-subagents');
    return original(path, args, options, callback);
  });
}

function fakeSession(t, events, code = 0, chunkSize = 3) {
  fakeInstall(t);
  const seen = { prompt: '' };
  t.mock.method(childProcess, 'spawn', (path, args, options) => {
    Object.assign(seen, { path, args, options });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    child.stdin.setEncoding('utf8').on('data', (chunk) => {
      seen.prompt += chunk;
    });
    child.stdin.on('end', () => {
      child.stderr.end('Secret from CLI stderr');
      const wire = Buffer.from(events.map((event) => JSON.stringify(event)).join('\r\n'));
      for (let i = 0; i < wire.length; i += chunkSize) child.stdout.write(wire.subarray(i, i + chunkSize));
      child.stdout.end();
      child.emit('close', code);
    });
    return child;
  });
  return seen;
}

test('detects version; prompts go through stdin, not shell arguments or logs', async (t) => {
  const seen = fakeSession(t, [
    { type: 'thread.started' },
    { type: 'turn.started' },
    { type: 'item.started', item: { type: 'command_execution', command: 'Secret command' } },
    { type: 'item.completed', item: { type: 'reasoning', text: 'Secret reasoning' } },
    { type: 'item.completed', item: { type: 'file_change', status: 'failed' } },
    { type: 'error', message: 'stream disconnected; reconnecting' },
    answer,
    complete,
  ]);
  assert.deepEqual(await detectCodex(), { available: true, path: process.execPath, version: '1.2.3-alpha.1' });
  const labels = [];
  const result = await runCodex({ ...request, onEvent: (value) => labels.push(value) });
  assert.deepEqual(result, { text: 'Done ✓', usage: complete.usage });
  assert.deepEqual(labels, [
    'Codex session started',
    'Agent working',
    'Running a workspace command',
    'File edit failed',
  ]);
  assert.equal(seen.path, process.execPath);
  assert.equal(seen.options.shell, false);
  assert.equal(seen.options.windowsHide, true);
  assert.equal(seen.options.cwd, request.cwd);
  assert.equal(seen.prompt, request.prompt);
  assert.equal(seen.args.at(-1), '-');
  assert.equal(seen.args.includes('features.prefer_mxc=true'), process.platform === 'win32');
  const offset = seen.args.indexOf('-a');
  assert.deepEqual(seen.args.slice(offset, offset + 7), [
    '-a',
    'never',
    'exec',
    '--json',
    '--ephemeral',
    '--sandbox',
    'read-only',
  ]);
  assert.ok(!seen.args.includes('--model') && !seen.args.includes(request.prompt));
  assert.ok(seen.args.includes('--no-subagents'));
  assert.ok(!seen.args.some((arg) => arg.startsWith('model_reasoning_effort=')));
});

const commandStart = { type: 'item.started', item: { type: 'command_execution', command: 'Secret' } };

test('exact command ceiling excludes edits and completions; malformed usage stays unknown', async (t) => {
  fakeSession(t, [
    commandStart,
    { ...commandStart, type: 'item.completed' },
    { type: 'item.started', item: { type: 'file_change' } },
    answer,
    { ...complete, usage: { input_tokens: 0, output_tokens: -1, cached_input_tokens: '2', extra: 'Secret' } },
  ]);
  const counts = [];
  const response = await runCodex({ ...request, maxCommands: 1, onCommand: (n) => counts.push(n) });
  assert.deepEqual(counts, [1]);
  assert.deepEqual(response.usage, { input_tokens: 0, output_tokens: null, cached_input_tokens: null });
});

test('cache exceeding known input is unknown without losing totals', async (t) => {
  fakeSession(t, [answer, { ...complete, usage: { ...complete.usage, cached_input_tokens: 32 } }]);
  assert.deepEqual((await runCodex(request)).usage, { ...complete.usage, cached_input_tokens: null });
});

test('metered workers use scrubbed app server without exec fallback on failure', async (t) => {
  fakeInstall(t);
  const launches = [];
  t.mock.method(childProcess, 'spawn', (_, args, { env }) => {
    launches.push([args[0], env.CODEX_THREAD_ID]);
    throw new Error('Unavailable');
  });
  await assert.rejects(runCodex({ ...request, onUsage: () => {} }));
  assert.deepEqual(launches, [['app-server', undefined]]);
});

function fakeMeteredTurn(t, start, interrupt) {
  fakeInstall(t);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  t.mock.method(childProcess, 'spawn', () => child);
  const send = (data) => child.stdout.write(JSON.stringify(data) + '\n');
  const ids = { threadId: 'T', turnId: 'U' };
  child.stdin.on('data', (wire) => {
    const { id, method, params } = JSON.parse(wire);
    queueMicrotask(() => {
      if (method === 'initialize') send({ id, result: {} });
      if (method === 'thread/start') send({ id, result: {
        cwd: request.cwd, thread: { id: 'T', ephemeral: true },
        approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false },
      } });
      if (method === 'turn/start') {
        send({ id, result: { turn: { id: 'U', status: 'inProgress' } } });
        start(send, ids);
      }
      if (method === 'turn/interrupt') {
        send({ id, result: {} });
        interrupt(send, params, child);
      }
    });
  });
  child.stdin.on('end', () => child.emit('close', 0));
  return ids;
}

test('process closure after a live budget interrupt leaves the latest usage incomplete', async (t) => {
  const interrupts = [];
  const update = (send, ids, outputTokens) => send({
    method: 'thread/tokenUsage/updated',
    params: { ...ids, tokenUsage: { total: { inputTokens: 31, cachedInputTokens: 17, outputTokens } } },
  });
  const ids = fakeMeteredTurn(t, (send, ids) => update(send, ids, 6), (send, params, child) => {
    interrupts.push(params);
    update(send, params, 8);
    child.emit('close', 1);
  });
  await assert.rejects(runCodex({
    ...request,
    timeoutMs: 3000,
    onUsage() { throw new Error('Token budget reached'); },
  }), { message: 'Token budget reached', usagePartial: true, usage: complete.usage });
  assert.deepEqual(interrupts, [ids]);
});

test('metered command ceiling counts only starts and interrupts the active turn', async (t) => {
  const counts = [], interrupts = [], labels = [];
  const item = { type: 'commandExecution', exitCode: 0 };
  const ids = fakeMeteredTurn(t, (send, ids) => {
    for (const event of ['item/started', 'item/completed', 'item/started'])
      send({ method: event, params: { ...ids, item } });
  }, (send, params) => {
    interrupts.push(params);
    send({ method: 'turn/completed', params: { ...ids, turn: { id: 'U', status: 'interrupted' } } });
  });
  await assert.rejects(
    runCodex({
      ...request,
      maxCommands: 1,
      onCommand: (n) => counts.push(n),
      onEvent: (label) => labels.push(label),
      onUsage: () => {},
      timeoutMs: 3000,
    }),
    { message: /command limit exceeded.*2\/1/i, commandsUsed: 2 },
  );
  assert.deepEqual(counts, [1, 2]);
  assert.ok(labels.some((label) => label.startsWith('Workspace command · exit 0')));
  assert.deepEqual(interrupts, [ids]);
});

test('recovered completion without usage clears transient error telemetry', async (t) => {
  fakeSession(t, [{ type: 'error', usage: complete.usage }, answer, { type: 'turn.completed' }]);
  assert.equal((await runCodex(request)).usage, undefined);
});

test('buffered starts after the first excess command count without changing the stop reason', async (t) => {
  fakeSession(t, [commandStart, commandStart, commandStart, answer, complete], 0, Infinity);
  const counts = [];
  await assert.rejects(runCodex({ ...request, maxCommands: 1, onCommand: (n) => counts.push(n) }), (error) => {
    assert.match(error.message, /command limit exceeded.*2\/1/i);
    assert.equal(error.commandsUsed, 3);
    assert.deepEqual(counts, [1, 2, 3]);
    return true;
  });
});

test('first excess command stops the worker even if a final answer follows', async (t) => {
  fakeSession(t, [commandStart, commandStart, answer, complete]);
  await assert.rejects(runCodex({ ...request, maxCommands: 1 }), (error) => {
    assert.match(error.message, /command limit exceeded.*2\/1/i);
    assert.equal(error.commandsUsed, 2);
    assert.doesNotMatch(JSON.stringify(error), /Secret/);
    return true;
  });
});

test('cancellation retains sanitized usage and commands without a final answer', async (t) => {
  const controller = new AbortController();
  fakeSession(t, [commandStart, commandStart, complete, { type: 'turn.started' }, answer]);
  await assert.rejects(runCodex({
    ...request, signal: controller.signal, maxCommands: 0,
    onEvent: (label) => { if (label === 'Agent working') controller.abort(); },
  }), (error) => {
    assert.equal(error.name, 'AbortError');
    assert.deepEqual(error.usage, complete.usage);
    assert.equal(error.commandsUsed, 2);
    return true;
  });
});

test('failed turn retains only whitelisted partial usage', async (t) => {
  fakeSession(t, [{ type: 'turn.failed', usage: { output_tokens: 4, private: 'Secret' } }]);
  await assert.rejects(runCodex(request), (error) => {
    assert.deepEqual(error.usage, { input_tokens: null, cached_input_tokens: null, output_tokens: 4 });
    return true;
  });
});

test('passes explicit model, reasoning effort, and workspace-write sandbox', async (t) => {
  const seen = fakeSession(t, [answer, complete]);
  await runCodex({ ...request, model: 'provider/my-model', effort: 'high', access: 'workspace-write' });
  assert.equal(seen.args[seen.args.indexOf('--model') + 1], 'provider/my-model');
  assert.ok(seen.args.includes('model_reasoning_effort="high"'));
  assert.ok(seen.args.includes('workspace-write'));
  assert.ok(!seen.args.includes('--trust'));
});

test('rejects unsupported access, invalid options, and aborted requests without spawning', async (t) => {
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('Unexpected spawn'));
  await assert.rejects(runCodex({ ...request, access: 'danger-full-access' }), /sandbox/);
  await assert.rejects(runCodex({ ...request, model: '--trust' }), /model/);
  await assert.rejects(runCodex({ ...request, effort: 'other' }), /effort/);
  await assert.rejects(runCodex({ ...request, maxCommands: 201 }), /command limit/);
  await assert.rejects(runCodex({ ...request, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(spawn.mock.callCount(), 0);
});

for (const [name, events, code, expected] of [
  ['failed turn', [answer, { type: 'turn.failed', error: { message: '401 Secret token' } }], 0, /sign-in/],
  ['missing final text', [complete], 0, /without a final message/],
  [
    'commentary without final text',
    [{ ...answer, item: { ...answer.item, phase: 'commentary' } }, complete],
    0,
    /without a final message/,
  ],
  ['incomplete stream', [answer], 0, /before completing/],
  ['unsuccessful process', [answer, complete], 1, /exit 1/],
]) {
  test('rejects ' + name + ' without leaking raw diagnostics', async (t) => {
    fakeSession(t, events, code);
    await assert.rejects(
      runCodex(request),
      (error) => expected.test(error.message) && !error.message.includes('Secret'),
    );
  });
}

// Launch only disposable Node fixtures, with a short self-expiry even if the test fails.
for (const mode of ['cancel', 'timeout', 'command limit']) {
  test(mode + ' stops a running process tree', async (t) => {
    fakeInstall(t);
    const spawn = childProcess.spawn;
    const controller = new AbortController();
    let grandchild;
    t.mock.method(childProcess, 'spawn', (_path, _args, options) => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          `
        const nested = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'],
          { windowsHide: true, stdio: 'ignore' });
        console.log(JSON.stringify({ type: 'thread.started', pid: nested.pid }));
        if (${mode === 'command limit'}) {
          const start = JSON.stringify(${JSON.stringify(commandStart)});
          console.log(start);
          console.log(start);
        }
      `,
        ],
        options,
      );
      child.stdout.once('data', (line) => {
        grandchild = JSON.parse(String(line).split('\n')[0]).pid;
      });
      return child;
    });
    await assert.rejects(
      runCodex({
        ...request,
        timeoutMs: mode === 'timeout' ? 1000 : 5000,
        maxCommands: mode === 'command limit' ? 1 : 0,
        signal: controller.signal,
        onEvent: () => {
          if (mode === 'cancel') controller.abort();
        },
      }),
      mode === 'cancel' ? { name: 'AbortError' } : mode === 'timeout' ? /timed out/ : /command limit exceeded/i,
    );
    assert.ok(Number.isInteger(grandchild));
    const alive = () => {
      try {
        process.kill(grandchild, 0);
        return true;
      } catch (error) {
        return error.code !== 'ESRCH';
      }
    };
    for (let i = 0; i < 40 && alive(); i++) await delay(50);
    assert.equal(alive(), false, 'nested process survived the stop');
  });
}

test('project checks reject shells, paths, and invalid arguments before launching', async (t) => {
  const launch = t.mock.method(childProcess, 'spawn', () => assert.fail('Unexpected spawn'));
  for (const argv of [[], ['cmd', '/c', 'echo'], ['pwsh'], [process.execPath], ['node', null], ['node', 'a\0b']])
    await assert.rejects(runProjectCommand(request.cwd, argv), /supported test program|arguments/);
  assert.equal(launch.mock.callCount(), 0);
});

test(
  'project checks pass literal argv only to the read-only Codex sandbox',
  { skip: process.platform !== 'win32' },
  async (t) => {
    fakeInstall(t);
    const worker = t.mock.method(childProcess, 'spawn', (path, args, options) => {
      assert.equal(path, process.execPath);
      assert.equal(options.shell, false);
      assert.deepEqual(args.slice(0, 7), [
        '-c',
        'features.prefer_mxc=true',
        'sandbox',
        '--include-managed-config',
        '--permission-profile',
        ':read-only',
        '--',
      ]);
      assert.ok(isAbsolute(args[7]) && args[7].endsWith('node.exe'));
      assert.deepEqual(args.slice(8), ['--test', 'example & data.mjs']);
      assert.ok(!Object.hasOwn(options.env, 'OPENAI_API_KEY'));
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      queueMicrotask(() => {
        child.stdout.end('x'.repeat(50000) + 'end marker');
        child.stderr.end('token=private-value');
        child.emit('close', 3);
      });
      return child;
    });
    await assert.rejects(
      runProjectCommand(request.cwd, ['node', '--test', 'example & data.mjs']),
      (error) =>
        error.message.length < 4000 &&
        /exit 3/.test(error.message) &&
        /end marker/.test(error.message) &&
        /redacted/.test(error.message) &&
        !/private-value/.test(error.message),
    );
    assert.equal(worker.mock.callCount(), 1);
  },
);

// Optional real sandbox integration; runs only local fixtures, not inference.
test(
  'installed Codex sandbox runs Node tests, prevents project writes and propagates failure',
  {
    skip: process.platform !== 'win32' || process.env.FOUNDRY_TEST_SANDBOX !== '1',
  },
  async (t) => {
    const { runProjectCommand: check } = await import('../server/codex.mjs?local-integration');
    const dir = mkdtempSync(join(tmpdir(), 'foundry-command-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(
      join(dir, 'sample.test.mjs'),
      `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    test('sandbox fixture', () => {
      assert.equal(process.env.FOUNDRY_TEST_SANDBOX, undefined);
      assert.throws(() => writeFileSync('forbidden.txt', 'unexpected'));
    });
  `,
    );
    const result = await check(dir, ['node', '--test']);
    assert.match(result, /sandbox fixture/);
    assert.match(result, /exit 0/);
    await assert.rejects(
      check(dir, ['node', '-e', 'console.error("failed marker"); process.exit(7)']),
      (error) => /exit 7/.test(error.message) && /failed marker/.test(error.message),
    );
  },
);
