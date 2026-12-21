import childProcess from 'node:child_process';
import { isAbsolute, relative, toNamespacedPath } from 'node:path';

// Codex App Server v2 over one private stdio connection per invocation. These
// reports arrive at model-response boundaries, not before tokens are consumed.
function counters(total) {
  const report = {};
  for (const [name, key] of [
    ['inputTokens', 'input_tokens'],
    ['outputTokens', 'output_tokens'],
    ['cachedInputTokens', 'cached_input_tokens'],
  ]) {
    const value = total?.[name];
    if (Number.isSafeInteger(value) && value >= 0) report[key] = value;
  }
  return report;
}

function failure(info) {
  const code = info?.codexErrorInfo;
  if (code === 'unauthorized') return 'Codex could not authenticate. Check your local Codex sign-in.';
  if (code === 'usageLimitExceeded') return 'Codex usage limit reached. Retry after your limit resets.';
  if (code === 'contextWindowExceeded') return 'Codex context limit exceeded. Reduce tool output or prompt size.';
  if (code === 'sandboxError') return 'Codex reported a sandbox error.';
  return 'Codex turn failed.';
}

export async function runMetered({
  cli,
  cwd,
  prompt,
  model,
  effort,
  access,
  timeoutMs = 600_000,
  signal,
  onEvent = () => {},
  onUsage = () => {},
  env,
  stopTree,
  toolOutputTokenLimit,
}) {
  signal?.throwIfAborted();
  if (!['read-only', 'workspace-write'].includes(access) || !isAbsolute(cwd) || !prompt?.trim())
    throw new Error('Invalid Codex worker configuration.');
  if (!env || typeof stopTree !== 'function') throw new Error('Missing Codex worker environment or cleanup.');
  const windows = process.platform === 'win32';
  const args = [
    'app-server',
    '--listen',
    'stdio://',
    '-c',
    'web_search="disabled"',
    '-c',
    'sandbox_workspace_write.network_access=false',
  ];
  const [major, minor] = cli.version.split('.').map(Number);
  if (windows && (major > 0 || (major === 0 && minor >= 162))) args.push('-c', 'features.prefer_mxc=true');
  for (const key of ['apps', 'browser_use', 'plugins', 'memories', 'multi_agent', 'multi_agent_v2'])
    args.push('-c', 'features.' + key + '=false');
  if (Number.isSafeInteger(toolOutputTokenLimit) && toolOutputTokenLimit > 0)
    args.push('-c', 'tool_output_token_limit=' + toolOutputTokenLimit);

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = childProcess.spawn(cli.path, args, {
        cwd,
        env,
        windowsHide: true,
        shell: false,
        detached: !windows,
      });
    } catch {
      return reject(new Error('Could not launch the Codex app server.'));
    }
    let threadId, turnId, usage, stopped, deadline, fallback, turnError;
    let pending = '',
      text = '',
      expected = 1,
      done = false,
      closed = false,
      killed = false;
    const abort = () => stop(new DOMException('Codex run cancelled.', 'AbortError'));
    const send = (data) => child.stdin.write(JSON.stringify(data) + '\n');
    const request = (id, method, params) => send({ id, method, params });
    const kill = () => {
      if (closed || killed) return;
      killed = true;
      stopTree(child);
    };
    function stop(reason) {
      if (closed || stopped) return;
      stopped = reason instanceof Error ? reason : new Error('Codex worker stopped.');
      // Do not return control of the checkout until the process closes.
      if (turnId && !done && child.stdin.writable) {
        fallback = setTimeout(kill, 1500);
        try {
          request(4, 'turn/interrupt', { threadId, turnId });
          return;
        } catch {
          // A broken pipe cannot carry an interrupt.
        }
      }
      kill();
    }
    function finish(turn, params) {
      if (!stopped && turn.status !== 'completed')
        stopped = new Error(
          turn.status === 'interrupted' ? 'Codex turn interrupted.' : failure(turn.error || turnError),
        );
      for (const item of turn.items || []) message(item);
      const last = turn.lastAgentMessage ?? params.lastAgentMessage;
      if (typeof last === 'string' && last.trim()) text = last.trim();
      done = true;
      clearTimeout(deadline);
      clearTimeout(fallback);
      fallback = setTimeout(kill, 1500);
      child.stdin.end();
    }
    function reply({ id, error, result }) {
      if (id === 4 && stopped && error) kill();
      if (stopped || id !== expected) return;
      if (error || !result) {
        const method = ['initialize', 'thread/start', 'turn/start'][id - 1];
        return stop(new Error('Codex app server rejected ' + method + '. Check CLI version and worker settings.'));
      }
      expected++;
      if (id === 1) {
        send({ method: 'initialized' });
        request(2, 'thread/start', {
          cwd,
          ephemeral: true,
          approvalPolicy: 'never',
          sandbox: access,
          model: model || undefined,
        });
      } else if (id === 2) {
        const sandbox = access === 'read-only' ? 'readOnly' : 'workspaceWrite';
        if (
          !result.thread?.id ||
          !result.thread.ephemeral ||
          result.approvalPolicy !== 'never' ||
          result.sandbox?.type !== sandbox ||
          result.sandbox.networkAccess === true ||
          !isAbsolute(result.cwd || '') ||
          relative(toNamespacedPath(cwd), toNamespacedPath(result.cwd))
        )
          return stop(new Error('Codex did not confirm the requested ephemeral workspace and sandbox.'));
        threadId = result.thread.id;
        onEvent('Codex session started');
        request(3, 'turn/start', {
          threadId,
          input: [{ type: 'text', text: prompt }],
          effort: effort || undefined,
        });
      } else if (id === 3) {
        if (!result.turn?.id || (turnId && result.turn.id !== turnId))
          return stop(new Error('Codex returned an unexpected turn ID.'));
        turnId = result.turn.id;
      }
    }
    function message(item) {
      if (
        item?.type === 'agentMessage' &&
        (!item.phase || item.phase === 'final_answer') &&
        typeof item.text === 'string'
      )
        text = item.text.trim();
    }
    function event({ method, params: p, id }) {
      if (id != null) return stop(new Error('Codex requested unsupported interactive input.'));
      if (!threadId || p?.threadId !== threadId) return;
      if (method === 'turn/started' && p.turn?.id) {
        if (turnId && p.turn.id !== turnId) return;
        turnId = p.turn.id;
        if (!stopped) onEvent('Agent working');
        return;
      }
      if (!turnId || (p.turnId ?? p.turn?.id) !== turnId) return;
      if (method === 'thread/tokenUsage/updated') {
        // Never sum snapshots or add cached input again. Keep final reports
        // already in transit after interrupt for accurate failed-attempt totals.
        const next = counters(p.tokenUsage?.total);
        // After interruption the engine only sees the final snapshot. Keep
        // enforcing cumulative input/output here, even if the turn completes.
        if (stopped && (next.input_tokens == null || next.output_tokens == null ||
            next.input_tokens < usage?.input_tokens || next.output_tokens < usage?.output_tokens)) {
          stopped.usagePartial = true;
          return;
        }
        usage = next;
        if (!stopped) onUsage({ ...usage });
        return;
      }
      if (method === 'turn/completed' && p.turn?.id === turnId) return finish(p.turn, p);
      if (stopped) return;
      const item = p.item;
      if (method === 'error') turnError = p.error;
      if (method === 'item/started') {
        if (item?.type === 'commandExecution') onEvent('Running a workspace command');
        if (item?.type === 'fileChange') onEvent('Editing workspace files');
      } else if (method === 'item/completed') {
        message(item);
        if (item?.type === 'commandExecution') {
          const code = Number.isInteger(item.exitCode) ? 'exit ' + item.exitCode : 'finished';
          const duration = Number.isFinite(item.durationMs) ? ' · ' + Math.round(item.durationMs) + 'ms' : '';
          onEvent('Workspace command · ' + code + duration);
        }
        if (item?.type === 'fileChange')
          onEvent(
            ['failed', 'declined'].includes(item.status)
              ? 'File edit failed'
              : 'File change processed' +
                  (Array.isArray(item.changes) ? ' · ' + item.changes.length + ' paths' : ''),
          );
      }
    }
    function consume(line) {
      if (done || !line.trim()) return;
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        return stop(new Error('Invalid response from the Codex app server.'));
      }
      try {
        if (data?.method) event(data);
        else if (data?.id != null) reply(data);
      } catch (error) {
        stop(error);
      }
    }

    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) consume(line);
      if (pending.length > 8 * 1024 * 1024) {
        pending = '';
        stop(new Error('Codex app server event too large.'));
      }
    });
    child.stderr.resume(); // Never forward diagnostics or raw tool/agent content to activity.
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.on('error', () => {
        if (!done) stop(new Error('Lost the Codex app server stream.'));
      });
    child.once('error', () => stop(new Error('Could not launch the Codex app server.')));
    child.once('close', () => {
      closed = true;
      consume(pending);
      signal?.removeEventListener('abort', abort);
      clearTimeout(deadline);
      clearTimeout(fallback);
      if (!stopped && !done) stopped = new Error('Codex app server exited before completing the turn.');
      if (!stopped && !text) stopped = new Error('Codex completed without a final message.');
      if (stopped) {
        if (usage) stopped.usage = usage;
        // An interrupt acknowledgement is not a terminal usage boundary.
        if (!done) stopped.usagePartial = true;
        return reject(stopped);
      }
      resolve(usage ? { text, usage } : { text });
    });
    deadline = setTimeout(
      () => stop(new Error('Codex timed out after ' + Math.ceil(timeoutMs / 1000) + 's.')),
      timeoutMs,
    );
    signal?.addEventListener('abort', abort, { once: true });
    request(1, 'initialize', { clientInfo: { name: 'foundry', title: 'Foundry', version: '1.0.0' } });
  });
}
