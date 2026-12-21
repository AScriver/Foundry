import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeState } from './state-file.mjs';
import { rm } from 'node:fs/promises';
import { join, isAbsolute, delimiter } from 'node:path';
import { promisify } from 'node:util';
import { allNodes, byId, ensure, validText, verifiedPatch, verifiedProject } from '../shared/blueprint.mjs';
import { assertScopedPaths, createPatch, git as localGit, resolveSource } from './workspace.mjs';
import { normalizeScope } from '../shared/scope.mjs';
const execute = promisify(execFile);
const binary = (name) =>
  (process.env.PATH || '')
    .split(delimiter)
    .filter((p) => isAbsolute(p))
    .map((p) => join(p, name + (process.platform === 'win32' ? '.exe' : '')))
    .find(existsSync);
const git = binary('git'),
  gh = binary('gh');
const ghEnv = {
  ...process.env,
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'Never',
};
const sanitize = (message) =>
  message
    .replace(/https?:\/\/[^\s/]+@/g, 'https://[redacted]@')
    .replace(/\b(?:gh[pousr]_|github_pat_)[\w-]+/g, '[redacted]')
    .slice(-720);
async function command(exe, args, { cwd, stdin, env } = {}) {
  ensure(exe, 'Install Git and GitHub CLI (gh) for this action.');
  const child = execute(exe, args, {
    cwd,
    env: { ...ghEnv, ...env },
    shell: false,
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 2 ** 21,
  });
  child.child.stdin?.on('error', () => {});
  child.child.stdin?.end(stdin);
  try {
    return (await child).stdout.trim();
  } catch (e) {
    throw Error(sanitize(e.stderr || e.message));
  }
}
const gitAt = (cwd, args, settings) =>
  command(git, ['-c', 'core.fsmonitor=false', ...args], { cwd, ...settings });
const digest = (patch) => createHash('sha256').update(patch).digest('hex');
function validBranch(name) {
  ensure(
    typeof name === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,129}$/.test(name) &&
      !/(?:\.\.|\/\/|\/\.|\.lock(?:$|\/)|[/.]$)/i.test(name),
    'Use a valid Git branch name.',
  );
}
export function githubRepo(url) {
  const name =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    )?.[1];
  ensure(
    name && name.split('/').every((v) => !/^\.+$/.test(v)),
    'Use one matching GitHub.com origin for fetch and push.',
  );
  return name;
}
async function origin(source) {
  const fetch = githubRepo(await gitAt(source, ['remote', 'get-url', '--all', 'origin']));
  const push = githubRepo(await gitAt(source, ['remote', 'get-url', '--push', '--all', 'origin']));
  ensure(fetch.toLowerCase() === push.toLowerCase(), 'The fetch and push repositories differ.');
  return push;
}
async function suggestedBase(source, ref) {
  // Only branch refs make sense as pull request targets. Check local metadata
  // only; a tag or pinned commit must not become the suggested branch name.
  const selected = await gitAt(source, [
    'rev-parse',
    '--symbolic-full-name',
    '--verify',
    '--end-of-options',
    ref || 'HEAD',
  ]).catch(() => '');
  if (selected.startsWith('refs/heads/')) return selected.slice('refs/heads/'.length);
  if (selected.startsWith('refs/remotes/origin/')) return selected.slice('refs/remotes/origin/'.length);
  const remoteHead = await gitAt(source, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).catch(
    () => '',
  );
  if (remoteHead.startsWith('refs/remotes/origin/')) return remoteHead.slice('refs/remotes/origin/'.length);
  const current = await gitAt(source, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '');
  return current.startsWith('refs/heads/') ? current.slice('refs/heads/'.length) : 'main';
}

// Pure command construction so the race guard can be tested without publishing.
export function newBranchPush(commit, branch) {
  validBranch(branch);
  ensure(branch.startsWith('foundry/'), 'Use the foundry/ namespace.');
  ensure(/^(?:[\da-f]{40}|[\da-f]{64})$/.test(commit), 'Invalid delivery commit.');
  const ref = 'refs/heads/' + branch;
  // Empty expected value means the remote ref MUST be absent at write time,
  // even if a competing branch would normally allow a fast-forward.
  return ['push', '--no-follow-tags', '--force-with-lease=' + ref + ':', 'origin', commit + ':' + ref];
}
export async function readIssue(url, run = command) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d*)\/?$/.exec(url);
  ensure(match, 'Enter a GitHub issue URL, e.g. https://github.com/owner/repo/issues/1.');
  const repo = githubRepo('https://github.com/' + match[1]);
  const data = JSON.parse(
    await run(gh, ['issue', 'view', match[2], '-R', repo, '--json', 'title,body,number,url']),
  );
  return { brief: (data.title + '\n\n' + (data.body || '')).trim().slice(0, 12000), url: data.url };
}
export class StaleCandidateError extends Error {}

// Verify Git's *actual* full-tree result, independent of the mutable workspace
// and its partial index. Deletions and both sides of renames must be in scope.
async function checkTree(source, revision, tree, scope) {
  if (!scope.length) return;
  const delta = await localGit(source)([
    'diff-tree', '--no-commit-id', '-r', '--no-renames', '--ignore-submodules=none', '--raw', '-z', revision, tree, '--',
  ], { limit: 8 * 1024 * 1024 });
  const rows = delta.split('\0');
  ensure(rows.pop() === '' && rows.length > 0 && rows.length % 2 === 0, 'Invalid project scope changes.');
  for (let i = 0; i < rows.length; i += 2) {
    ensure(/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(rows[i]),
      'Scoped delivery requires regular files.');
    assertScopedPaths([rows[i + 1]], scope);
  }
}

async function branchTip(source, branch) {
  validBranch(branch);
  const ref = 'refs/heads/' + branch;
  const rows = await gitAt(source, ['for-each-ref', '--format=%(refname) %(objectname)', ref]);
  return rows.split('\n').find(row => row.startsWith(ref + ' '))?.split(' ')[1];
}

export class Delivery {
  constructor(engine, workspace = { resolveSource, createPatch }) {
    this.engine = engine;
    this.workspace = workspace;
    this.busy = new Set();
  }
  receipt(id) {
    const file = join(this.engine.root, 'runs', id, 'delivery.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  }
  saveReceipt(id, receipt) {
    const file = join(this.engine.root, 'runs', id, 'delivery.json');
    writeState(file, receipt);
  }
  async reconcile(id, source, receipt) {
    const { pending } = receipt;
    const tip = await branchTip(source, pending.branch);
    // A different tip is ambiguous. Keep the intent rather than authorizing
    // another branch or claiming an unrelated commit as our own.
    ensure(!tip || tip === pending.commit, 'Local branch differs from the pending delivery.');
    if (tip) Object.assign(receipt, pending);
    delete receipt.pending;
    this.saveReceipt(id, receipt);
    return !!tip;
  }
  async recoverPending() {
    for (const { id } of this.engine.history) {
      if (this.busy.has(id)) continue;
      this.busy.add(id);
      try {
        const receipt = this.receipt(id);
        if (receipt.pending) await this.reconcile(id, this.engine.get(id).factory.source, receipt);
      } catch (error) {
        console.error('Cannot reconcile delivery for ' + id + ': ' + error.message);
      } finally {
        this.busy.delete(id);
      }
    }
  }
  async perform({ id, action, branch, title, body, base, repository, patchId }) {
    ensure(!this.busy.has(id), 'Another delivery action is in progress.');
    this.busy.add(id);
    try {
      const r = this.engine.get(id),
        source = r.factory.source;
      const scope = normalizeScope(r.factory.scope);
      ensure(
        r.mode === 'live' && r.status === 'completed' && source,
        'Delivery needs a completed live run from a Git project.',
      );
      const steps = allNodes(r.factory).filter((n) => r.results[n.id]?.status === 'completed');
      const gate = steps.findLastIndex((n) => n.type === 'gate');
      ensure(
        gate >
          steps.findLastIndex(
            (n) => n.type === 'agent' && byId(r.agents, n.agentId)?.access === 'workspace-write',
          ) && gate >= 0,
        'An operator must approve after the last writer to create a branch.',
      );
      const patch = this.engine.artifact(id, 'patch').data;
      ensure(
        patch && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(r.sourceRevision),
        'This run has no usable Git patch.',
      );
      const fingerprint = digest(patch);
      ensure(
        r.approval?.patchId === fingerprint,
        'This record has no matching reviewed patch fingerprint. Run again with a final approval gate.',
      );
      const finalGate = steps[gate].id;
      const result = r.results[finalGate];
      if (r.factory.fullVerification)
        ensure(verifiedPatch(result?.verification, fingerprint, r.sourceRevision),
          'Delivery requires passing full verification for this patch.');
      if (r.factory.verification)
        ensure(verifiedProject(result?.projectVerification, r.factory.verification, fingerprint, r.sourceRevision),
          'Delivery requires passing project verification for this patch and source revision.');
      ensure(
        r.approval.action === 'approve' &&
          r.approval.nodeId === finalGate &&
          Number.isSafeInteger(result.attempt) &&
          result.attempt > 0 &&
          r.approval.attempt === result.attempt &&
          result.patchId === fingerprint &&
          result.decision?.action === 'approve' &&
          result.decision.nodeId === finalGate &&
          result.decision.attempt === result.attempt,
        'Approval does not match the final gate and attempt. Review the patch again.',
      );
      const dir = join(this.engine.root, 'runs', id);
      const receipt = this.receipt(id);
      const save = () => this.saveReceipt(id, receipt);
      if (action === 'inspect') {
        const remote = await origin(source).catch(() => null);
        const suggestedTarget = await suggestedBase(source, r.factory.ref);
        return {
          source,
          sourceRevision: r.sourceRevision,
          patchId: fingerprint,
          repository: remote,
          base: suggestedTarget,
          suggested: 'foundry/' + id.slice(0, 12),
          receipt,
          ghAvailable: !!gh,
        };
      }
      ensure(patchId === fingerprint, 'Patch changed. Inspect delivery again.');
      if (action === 'branch') {
        ensure(!receipt.pending, 'A local branch is awaiting reconciliation.');
        ensure(!receipt.commit, 'A local branch was already created for this run.');
        validBranch(branch);
        validText(title, 'Commit summary', 190);
        ensure(branch.startsWith('foundry/'), 'Use the foundry/ namespace.');
        const revision = await this.workspace.resolveSource(source, r.factory.ref || 'HEAD')
          .catch(() => { throw new StaleCandidateError('Cannot verify the selected source revision.'); });
        if (revision !== r.sourceRevision)
          throw new StaleCandidateError('The selected source moved. Start a new run instead of applying to an unknown base.');
        const currentPatch = await this.workspace.createPatch(r.workspace, undefined, scope)
          .catch(() => { throw new StaleCandidateError('Cannot verify the reviewed working copy.'); });
        if (currentPatch !== patch)
          throw new StaleCandidateError('The reviewed working copy no longer matches the patch.');
        const index = join(dir, 'delivery-' + randomUUID());
        const settings = { env: { GIT_INDEX_FILE: index, GIT_NO_REPLACE_OBJECTS: '1' } };
        try {
          await gitAt(source, ['read-tree', r.sourceRevision], settings);
          await gitAt(source, ['apply', '--cached', '--check', '-'], { ...settings, stdin: patch });
          await gitAt(source, ['apply', '--cached', '-'], { ...settings, stdin: patch });
          const tree = await gitAt(source, ['write-tree'], settings);
          await checkTree(source, r.sourceRevision, tree, scope);
          const commit = await gitAt(
            source,
            [
              '-c',
              'user.name=Foundry',
              '-c',
              'user.email=local@foundry.invalid',
              'commit-tree',
              tree,
              '-p',
              r.sourceRevision,
              '-m',
              title,
            ],
            settings,
          );
          ensure(!await branchTip(source, branch), 'Local branch already exists.');
          receipt.pending = { branch, commit, patchId, created: new Date().toISOString() };
          save();
          try {
            // Create only, even if another process raced the pre-check.
            await gitAt(source, ['update-ref', 'refs/heads/' + branch, commit, '']);
          } catch (error) {
            if (!await this.reconcile(id, source, receipt)) throw error;
            return receipt;
          }
          ensure(await this.reconcile(id, source, receipt), 'Branch readback failed.');
          return receipt;
        } finally {
          await rm(index, { force: true });
          await rm(index + '.lock', { force: true });
        }
      }
      ensure(receipt.commit && receipt.patchId === fingerprint, 'Create a reviewed local branch first.');
      const repo = await origin(source);
      ensure(repository === repo, 'Origin changed. Review the destination again.');
      ensure(gh, 'Install GitHub CLI to use pull requests.');
      if (action === 'pr') {
        await checkTree(source, r.sourceRevision, receipt.commit, scope);
        validBranch(base);
        validText(title, 'Title', 190);
        validText(body, 'Description', 8000, false);
        ensure(!receipt.pr && base !== receipt.branch, 'Check the base branch and existing PR.');
        const ref = 'refs/heads/' + receipt.branch;
        ensure(
          (await gitAt(source, ['rev-parse', '--verify', ref])) === receipt.commit,
          'Local branch has changed.',
        );
        const remoteOid = async () =>
          (await gitAt(source, ['ls-remote', '--heads', 'origin', ref])).split(/\s/)[0];
        const before = await remoteOid();
        ensure(!before || before === receipt.commit, 'A different remote branch already exists.');
        if (!before) {
          await gitAt(source, newBranchPush(receipt.commit, receipt.branch));
          ensure(
            (await remoteOid()) === receipt.commit,
            'Push could not be confirmed. Check the remote before retrying.',
          );
        }
        receipt.pushed = true;
        receipt.repository = repo;
        save();
        const existing = JSON.parse(
          await command(gh, [
            'pr',
            'list',
            '-R',
            repo,
            '--head',
            receipt.branch,
            '--state',
            'open',
            '--json',
            'url,baseRefName,headRefOid',
          ]),
        );
        if (existing.length)
          ensure(
            existing[0].baseRefName === base && existing[0].headRefOid === receipt.commit,
            'Existing PR differs from this request.',
          );
        receipt.pr =
          existing[0]?.url ||
          (await command(gh, [
            'pr',
            'create',
            '-R',
            repo,
            '--head',
            receipt.branch,
            '--base',
            base,
            '--draft',
            '--title',
            title,
            '--body',
            body,
          ]));
        receipt.base = base;
        save();
        return receipt;
      }
      ensure(action === 'checks' && receipt.pr && receipt.repository === repo, 'No linked pull request.');
      const info = JSON.parse(
        await command(gh, [
          'pr',
          'view',
          receipt.pr,
          '-R',
          repo,
          '--json',
          'state,statusCheckRollup,headRefOid,reviewDecision',
        ]),
      );
      return {
        state: info.state,
        changed: info.headRefOid !== receipt.commit,
        review: info.reviewDecision,
        checks: (info.statusCheckRollup || [])
          .map((job) => ({
            name: job.name || job.context,
            status: job.conclusion || job.state || job.status,
          }))
          .slice(0, 100),
      };
    } finally {
      this.busy.delete(id);
    }
  }
}
