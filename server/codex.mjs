import childProcess from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { programs } from '../shared/blueprint.mjs';
import { cleanUsage } from '../shared/metrics.mjs';
import { runMetered } from './meter.mjs';

const windows = process.platform === 'win32';
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const binary = windows ? 'codex.exe' : 'codex';
const launchOptions = { windowsHide: true, shell: false };

function probe(file, args) {
  return new Promise((resolve) => {
    childProcess.execFile(file, args, { ...launchOptions, timeout: 6000, maxBuffer: 8192 }, (error, stdout) =>
      resolve(error ? '' : stdout.trim()),
    );
  });
}

async function* candidates() {
  const dirs = (process.env.PATH || '').split(delimiter).filter(isAbsolute);
  yield process.env.CODEX_APP_RUNTIME_CLI_PATH;
  if (windows) {
    // Explorer launches don't normally inherit the desktop app's private PATH.
    const root = await probe(join(system32, 'WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation',
    ]);
    if (isAbsolute(root)) yield join(root, 'app/resources/codex.exe');
  }
  for (const dir of dirs) yield join(dir, binary);
  // Avoid the npm .cmd shim, which would require a shell on Windows.
  if (windows) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    if (process.env.APPDATA) dirs.unshift(join(process.env.APPDATA, 'npm'));
    for (const dir of dirs) {
      const pkg = join(dir, 'node_modules/@openai/codex');
      const vendor = join('vendor', arch + '-pc-windows-msvc/bin/codex.exe');
      yield join(pkg, 'node_modules/@openai/codex-win32-' + process.arch, vendor);
      yield join(pkg, vendor);
    }
  }
}

async function discover() {
  const seen = new Set();
  for await (const path of candidates()) {
    if (!path || !isAbsolute(path) || seen.has(path) || !existsSync(path)) continue;
    seen.add(path);
    const version = (await probe(path, ['--version'])).match(/^codex-cli ([\w.+-]+)$/)?.[1];
    if (version) {
      // The desktop CLI has this switch; the older npm release does not.
      const help = await probe(path, ['exec', '--help']);
      return { available: true, path, version, noSubagents: help.includes('--no-subagents') };
    }
  }
  return {
    available: false,
    path: '',
    version: '',
    error: 'Codex CLI not found. Install Codex or add its executable to PATH.',
  };
}

let discovery,
  refreshAt = 0;
function installation() {
  if (Date.now() >= refreshAt) {
    refreshAt = Date.now() + 30_000;
    discovery = discover();
  }
  return discovery;
}

export async function detectCodex() {
  const { noSubagents, ...info } = await installation();
  return info;
}

// Keep command output, prompts, reasoning, and credentials out of the activity log.
function describeFailure(message = '') {
  if (/401|unauthorized|authenticat|login|sign in|not logged in/i.test(message))
    return 'Codex could not authenticate. Check your local Codex sign-in.';
  if (/429|rate limit|usage limit|quota/i.test(message))
    return 'Codex usage limit reached. Retry after your limit resets.';
  if (/reasoning.effort|reasoning level/i.test(message))
    return 'Codex rejected the reasoning effort. Try the model default.';
  if (/model.*(support|available|access|exist|found)|unsupported model/i.test(message))
    return 'Codex could not use that model. Check your model selection and account access.';
  if (/sandbox|permission denied/i.test(message))
    return 'Codex reported a sandbox or permission error. Check workspace access and local sandbox setup.';
  if (/connect|stream disconnected|network|timed out/i.test(message))
    return 'Codex could not complete the request. Check the network connection.';
  if (/config|toml/i.test(message))
    return 'Codex could not load its configuration. Check your local CLI settings.';
}

function stopTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    childProcess.execFile(
      join(system32, 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'],
      { ...launchOptions, timeout: 5000 },
      (error) => {
        if (error && child.exitCode === null) child.kill('SIGKILL');
      },
    );
  } else {
    // A detached process has its own process group on Unix.
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

export async function runCodex({
  maxCommands = 0,
  onCommand = () => {},
  cwd,
  prompt,
  model = '',
  effort = '',
  access = 'read-only',
  timeoutMs = 600_000,
  signal,
  onEvent = () => {},
  onUsage,
  toolOutputTokenLimit,
}) {
  if (!Number.isInteger(maxCommands) || maxCommands < 0 || maxCommands > 200)
    throw new Error('Invalid Codex command limit.');
  if (!['read-only', 'workspace-write'].includes(access)) throw new Error('Invalid Codex sandbox.');
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('Codex requires an absolute workspace path.');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A Codex prompt is required.');
  if (typeof model !== 'string' || (model && !/^[a-zA-Z0-9][\w./:+-]{0,127}$/.test(model)))
    throw new Error('Invalid Codex model name.');
  if (!['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort))
    throw new Error('Invalid reasoning effort.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error('Invalid Codex timeout.');
  signal?.throwIfAborted();
  const cli = await installation();
  signal?.throwIfAborted();
  if (!cli.available) throw new Error(cli.error);

  const args = [
    '-a',
    'never',
    'exec',
    '--json',
    '--ephemeral',
    '--sandbox',
    access,
    '-C',
    cwd,
    '--skip-git-repo-check',
    '-c',
    'web_search="disabled"',
    '-c',
    'sandbox_workspace_write.network_access=false',
  ];
  // The desktop CLI's legacy sandbox may depend on an unavailable app service
  // when launched by Node. Let Codex check device support and managed policy.
  const [major, minor] = cli.version.split('.').map(Number);
  if (windows && (major > 0 || (major === 0 && minor >= 162))) args.unshift('-c', 'features.prefer_mxc=true');
  for (const feature of ['apps', 'browser_use', 'plugins', 'memories', 'multi_agent', 'multi_agent_v2']) {
    args.push('-c', 'features.' + feature + '=false');
  }
  if (cli.noSubagents) args.push('--no-subagents');
  if (model) args.push('--model', model);
  if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
  args.push('-');

  // A factory worker is a fresh CLI invocation, not a continuation of the
  // desktop session that may have launched the web server.
  const env = { ...process.env };
  for (const key of [
    'APP_TOOLS_PIPE_PATH',
    'INTERNAL_ORIGINATOR_OVERRIDE',
    'MCP_PARENT_BINDING',
    'MCP_PARENT_PID',
    'PERMISSION_PROFILE',
    'SESSION_ID',
    'THREAD_ID',
    'TOOL_CALL_ID',
  ])
    delete env['CODEX_' + key];

  if (onUsage) {
    let commandsUsed = 0;
    try {
      const response = await runMetered({
        cli, cwd, prompt, model, effort, access, timeoutMs, signal, env, stopTree, toolOutputTokenLimit,
        onUsage: (usage) => onUsage(cleanUsage(usage)),
        onEvent(label) {
          if (label === 'Running a workspace command') {
            onCommand(++commandsUsed);
            if (maxCommands && commandsUsed > maxCommands)
              throw new Error(`Workspace command limit exceeded (${commandsUsed}/${maxCommands}). The last command may have started.`);
          }
          onEvent(label);
        },
      });
      if (response.usage) response.usage = cleanUsage(response.usage);
      return response;
    } catch (error) {
      throw Object.assign(error, { commandsUsed, usage: cleanUsage(error.usage) });
    }
  }

  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(cli.path, args, { ...launchOptions, cwd, env, detached: !windows });
    let pending = '',
      text = '',
      stderr = '',
      failure,
      stopped,
      usage,
      commandsUsed = 0,
      complete = false,
      failed = false;
    function stop(error) {
      if (stopped) return;
      stopped = error;
      stopTree(child);
    }
    const abort = () => stop(new DOMException('Codex run cancelled.', 'AbortError'));
    const timer = setTimeout(
      () => stop(new Error('Codex timed out after ' + Math.ceil(timeoutMs / 1000) + 's.')),
      timeoutMs,
    );
    signal?.addEventListener('abort', abort, { once: true });

    function consume(line) {
      if (!line.trim()) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      // A recovered turn must not inherit estimates from a transient error.
      if (event?.type === 'turn.completed' || (!complete && event?.usage && ['turn.failed', 'error'].includes(event.type)))
        usage = cleanUsage(event.usage);
      const item = event?.item;
      // A stop request does not discard starts already buffered on stdout.
      if (event?.type === 'item.started' && item?.type === 'command_execution') {
        commandsUsed++;
        if (!stopped && maxCommands && commandsUsed > maxCommands)
          stop(new Error(`Workspace command limit exceeded (${commandsUsed}/${maxCommands}). The last command may have started.`));
        try {
          onCommand(commandsUsed);
        } catch (error) {
          stop(error);
        }
      }
      if (stopped) return;
      let label;
      switch (event?.type) {
        case 'thread.started':
          label = 'Codex session started';
          break;
        case 'turn.started':
          label = 'Agent working';
          break;
        case 'item.started':
          if (item?.type === 'command_execution') label = 'Running a workspace command';
          if (item?.type === 'file_change') label = 'Editing workspace files';
          break;
        case 'item.completed':
          if (item?.type === 'agent_message' && item.phase !== 'commentary' && typeof item.text === 'string')
            text = item.text.trim();
          if (item?.type === 'command_execution') {
            const code = Number.isInteger(item.exit_code) ? 'exit ' + item.exit_code : 'finished';
            const ms = Number.isFinite(item.duration_ms) ? ' · ' + Math.round(item.duration_ms) + 'ms' : '';
            label = 'Workspace command · ' + code + ms;
          }
          if (item?.type === 'file_change')
            label =
              item.status === 'failed'
                ? 'File edit failed'
                : 'File change processed' +
                  (Array.isArray(item.changes) ? ' · ' + item.changes.length + ' paths' : '');
          break;
        case 'turn.completed':
          complete = true;
          break;
        case 'turn.failed':
          failed = true;
          failure = describeFailure(event.error?.message) || failure || 'Codex turn failed.';
          break;
        case 'error':
          // Transient disconnects can recover before turn.completed.
          failure = describeFailure(event.message) || failure;
          break;
      }
      if (label) {
        try {
          onEvent(label);
        } catch (error) {
          stop(error);
        }
      }
    }

    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) consume(line);
      if (pending.length > 8 * 1024 * 1024) {
        pending = '';
        stop(new Error('Codex produced a single event larger than 8 MiB.'));
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('error', () => stop(new Error('Lost the output stream from Codex.')));
    child.once('error', (error) => stop(new Error('Could not launch Codex: ' + (error.code || 'process error'))));
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') stop(new Error('Could not send the prompt to Codex.'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      consume(pending);
      const fail = (error) => reject(Object.assign(error, { usage, commandsUsed }));
      if (stopped) return fail(stopped);
      if (failed || code !== 0 || !complete)
        return fail(
          new Error(
            failure || describeFailure(stderr) || 'Codex exited before completing the turn (exit ' + code + ').',
          ),
        );
      if (!text) return fail(new Error('Codex completed without a final message.'));
      resolve(usage ? { text, usage } : { text });
    });
    child.stdin.end(prompt, 'utf8');
  });
}

// Verification is deterministic: Codex is only the sandbox launcher. Never
// substitute a host command, shell, or an inference if the sandbox is missing.
const projectPrograms = new Set(programs);

export async function runProjectCommand(cwd, argv, signal) {
  if (!Array.isArray(argv) || !projectPrograms.has(argv[0]))
    throw new Error('Choose a supported test program: ' + [...projectPrograms].join(', ') + '.');
  if (argv.some((arg) => typeof arg !== 'string' || arg.includes('\0')))
    throw new Error('Test arguments must be strings without null characters.');
  if (!windows) throw new Error('Project commands require the Windows Codex sandbox.');
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('An absolute test workspace is required.');
  signal?.throwIfAborted();
  const [program, ...args] = argv;
  const paths = (process.env.PATH || '').split(delimiter).filter((dir) => /^[A-Za-z]:[\\/]/.test(dir));
  const executable = paths.map((dir) => join(dir, program + '.exe')).find(existsSync);
  if (!executable) throw new Error(program + '.exe was not found on the server’s PATH.');
  const cli = await installation();
  if (!cli.available) throw new Error(cli.error);
  const [major, minor] = cli.version.split('.').map(Number);
  if (!(major > 0 || (major === 0 && minor >= 162)))
    throw new Error('Project commands require Codex CLI 0.162 or newer with Windows sandbox profiles.');
  signal?.throwIfAborted();

  const env = { PATH: paths.join(delimiter), NO_COLOR: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' };
  for (const key of [
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'CODEX_HOME',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(
      cli.path,
      [
        '-c',
        'features.prefer_mxc=true',
        'sandbox',
        '--include-managed-config',
        '--permission-profile',
        ':read-only',
        '--',
        executable,
        ...args,
      ],
      { ...launchOptions, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stopped,
      stdout = '',
      stderr = '';
    function stop(error) {
      if (stopped) return;
      stopped = error;
      stopTree(child);
    }
    const abort = () => stop(new DOMException('Verification cancelled.', 'AbortError'));
    const timer = setTimeout(() => stop(new Error('Verification timed out after 120s.')), 120_000);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-3000);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-3000);
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('error', () => stop(new Error('Lost verification output.')));
    child.once('error', (error) =>
      stop(new Error('Could not launch the Codex sandbox: ' + (error.code || 'process error'))),
    );
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (stopped) return reject(stopped);
      const tail = stripVTControlCharacters([stdout.trim(), stderr.trim()].filter(Boolean).join('\n'))
        .replace(/\b(Bearer\s+|(?:password|token|api[_-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]')
        .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{16,}/g, '[redacted]')
        .slice(-3600);
      const status = program + ' · ' + (code === null ? 'process interrupted' : 'exit ' + code);
      const report = tail ? status + '\n' + tail : status;
      if (code === 0) resolve(report);
      else reject(new Error(report));
    });
  });
}
