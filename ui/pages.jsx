import { useEffect, useState } from 'react';
import { Plus, CopyPlus, Check, ChevronRight, Download, ExternalLink, Terminal, Search } from 'lucide-react';
import { allNodes, byId } from '../shared/blueprint.mjs';
import { validTokens } from '../shared/metrics.mjs';
import { verificationPlan } from '../shared/verification.mjs';
import { api, Dialog, Info, IconButton, Field, Status, stamp, time, duration, Problem, fileLink } from './common';
import { quickCoverage } from '../shared/blueprint.mjs';
import { FilesPanel, nodeInfo } from './floor';
import { RepairHistory, RepairMemory, RepairStrategy } from './repair-strategy';
import { colors, Sprite } from './sprites';

export function Agents({ config, open, locked }) {
  return (
    <main className="page">
      <div className="inner">
        <header>
          <div>
            <h1>Agents</h1>
            <p>Reusable roles for your local Codex CLI. Assign them to nodes in any factory.</p>
          </div>
          <button className="primary" disabled={locked} onClick={() => open({ kind: 'agent' })}>
            <Plus />
            New agent
          </button>
        </header>
        {locked && <Info>Stop or finish the active run to change agent profiles.</Info>}
        <div className="agent-grid">
          {config.agents.map((a) => {
            const used = config.factories.flatMap(allNodes).filter((n) => n.agentId === a.id).length;
            return (
              <article className="agent-entry" key={a.id}>
                <button
                  className="agent-card"
                  style={{ '--accent': colors[a.icon] }}
                  onClick={() => open({ kind: 'agent', agent: a })}
                  disabled={locked}
                >
                  <div className="row">
                    <Sprite id={a.icon} size={80} />
                    <div>
                      <h3>{a.name}</h3>
                      <small>{a.access === 'workspace-write' ? 'Workspace write' : 'Read only'}</small>
                    </div>
                    <span className="spacer" />
                  </div>
                  <p>{a.prompt}</p>
                  <footer>
                    <Terminal />
                    {a.model || 'Codex default'} <span className="spacer" />
                    {used} {used === 1 ? 'node' : 'nodes'}
                  </footer>
                </button>
                <IconButton
                  className="fork"
                  icon={CopyPlus}
                  label={'Fork ' + a.name}
                  onClick={() => open({ kind: 'agent', fork: a })}
                />
              </article>
            );
          })}
        </div>
      </div>
    </main>
  );
}
export function Runs({ history, select }) {
  const [filter, setFilter] = useState(''),
    [mode, setMode] = useState('');
  const filtered = history.filter(
    (r) =>
      (!mode || r.mode === mode) &&
      [r.name, r.brief, r.outcome, r.status, r.id, r.plan?.id].join(' ').toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <main className="page">
      <div className="inner">
        <header>
          <div>
            <h1>Run history</h1>
            <p>Inspect the exact workflow, outputs and decisions from a run.</p>
          </div>
        </header>
        <div className="row filters">
          <Search />
          <input
            type="search"
            aria-label="Find a run"
            placeholder="Search runs…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Run type">
            <option value="">All runs</option>
            <option value="live">Live</option>
            <option value="preview">Previews</option>
          </select>
        </div>
        <div className="runs">
          {filtered.map((r) => (
            <button key={r.id} onClick={() => select(r.id)}>
              <span>
                <b>{r.name}{r.projectName && r.projectName !== r.name && ' · ' + r.projectName}
                  {r.plan && ' · Step ' + r.plan.step + '/' + r.plan.total}</b>
                <small>{r.outcome || r.brief}</small>
              </span>
              <code className={r.mode}>{r.mode}</code>
              <Status status={r.status} />
              <small>{stamp(r.started)}</small>
              <small>
                {r.finished ? duration(Date.parse(r.finished) - Date.parse(r.started)) : 'In progress'}
              </small>
              <ChevronRight />
            </button>
          ))}
          {!filtered.length && (
            <p>
              {history.length ? 'No runs match.' : 'No runs yet. Start a preview or a live run from the factory.'}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
const tokenLabel = (value) => validTokens(value) ? value.toLocaleString() : 'unknown';

function Attempt({ result, latest = true }) {
  if (!result) return null;
  const ms = Date.parse(result.finished) - Date.parse(result.started);
  return (
    <>
      <div className="input-badges">
        {Number.isFinite(ms) && <code>{duration(ms)}</code>}
        {result.outputName && <code>Output · {result.outputName}</code>}
        {result.branch && <code>Route · {result.branch}</code>}
        {result.commandsUsed != null && (
          <code>Commands · {result.commandsUsed} / {result.maxCommands || 'off'}</code>
        )}
        {(result.usage || result.prompt) && (
          <code>
            {tokenLabel(result.usage?.input_tokens)} in · {tokenLabel(result.usage?.output_tokens)} out ·{' '}
            {tokenLabel(result.usage?.cached_input_tokens)} cached
          </code>
        )}
      </div>
      <Problem message={result.error} />
      {result.failureClass && <small>Failure type · {result.failureClass}</small>}
      <RepairStrategy strategy={result.replan || result.feedback?.strategy} />
      {result.feedback?.message && <Info>Requested changes: {result.feedback.message}</Info>}
      {result.reason && <p>{result.reason}</p>}
      {result.text && <pre>{result.text}</pre>}
      {!!result.inputs?.length && (
        <details>
          <summary>Input sources · {result.inputs.length}</summary>
          {result.inputs.map((i) => (
            <div key={i.id}>
              <b>
                {i.name} → {i.outputName}
              </b>
              <small>
                {' '}
                · Attempt {i.attempt} {i.truncated ? ' · Truncated' : ''}
              </small>
              <pre>{i.text || i.status}</pre>
            </div>
          ))}
        </details>
      )}
      {result.prompt && (
        <details>
          <summary>Prompt sent to Codex</summary>
          <pre>{result.prompt}</pre>
        </details>
      )}
      {!!result.trace?.length && (
        <details>
          <summary>Activity · {result.trace.length} events</summary>
          <pre>{result.trace.map((t) => time(t.time) + '   ' + t.message).join('\n')}</pre>
        </details>
      )}
      {latest && result.previous && <Previous result={result.previous} />}
    </>
  );
}
function Previous({ result }) {
  const chain = [];
  for (let r = result; r; r = r.previous) chain.push(r);
  return chain.map((r, i) => (
    <details key={i}>
      <summary>
        Attempt {r.attempt} · {r.status}
      </summary>
      <Attempt result={r} latest={false} />
    </details>
  ));
}
export function Details({ run, open, close, node, file, onDecision, gate: reviewGate, attempt, reviewBlocked }) {
  const [comment, edit] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const stale = onDecision && (reviewGate !== run.gate || attempt !== run.results[reviewGate]?.attempt);
  const [text, setText] = useState(''),
    [error, setError] = useState('');
  const gate = !stale && run.status === 'waiting' && onDecision;
  const patch = file || (!node && run.files.find((f) => f.kind === 'patch'));
  useEffect(() => {
    if (!patch) return;
    let keep = true;
    fetch(fileLink(run, patch))
      .then((res) => {
        if (!res.ok) throw new Error('File not available.');
        return res.text();
      })
      .then((t) => {
        if (keep) setText(t);
      })
      .catch((e) => setError(e.message));
    return () => {
      keep = false;
    };
  }, [patch?.kind, run.id, attempt]);
  const download = patch && (
    <a className="button" href={fileLink(run, patch)} download={patch.name}>
      <Download />
      Download
    </a>
  );
  const preview = patch && (
    <div>
      <div className="row">
        <b>{patch.name}</b>
        <span className="spacer" />
        {!file && download}
      </div>
      <pre className="diff">
        {!text
          ? error || 'Loading…'
          : text
              .slice(0, 100000)
              .split('\n')
              .map((line, i) => (
                <div className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''} key={i}>
                  {line || ' '}
                </div>
              ))}
        {text.length > 100000 && '… Download to read the full file.'}
      </pre>
    </div>
  );
  if (file)
    return (
      <Dialog wide title="Artifact" close={close} extra={download}>
        {preview}
      </Dialog>
    );
  if (node) {
    const result = run.results[node.id],
      { id, sub } = nodeInfo(node, run.agents);
    return (
      <Dialog wide title={node.name} subtitle={sub} close={close}>
        <div className="row">
          <Sprite id={id} size={78} />
          {result ? (
            <>
              <Status status={result.status} />
              <small>
                {time(result.started)} · Attempt {result.attempt}
              </small>
            </>
          ) : (
            <p>No work recorded for this node.</p>
          )}
        </div>
        <Attempt result={result} />
        {result?.error && run.files.some((f) => f.kind === 'patch') && (
          <button
            type="button"
            onClick={() => open({ kind: 'file', file: run.files.find((f) => f.kind === 'patch') })}
          >
            Inspect changes
          </button>
        )}
        {node.type === 'agent' && !result?.prompt && (
          <details>
            <summary>Agent instructions</summary>
            <pre>{byId(run.agents, node.agentId).prompt + '\n' + node.instructions}</pre>
          </details>
        )}
        {result?.status === 'waiting' && (
          <button type="button" className="primary" onClick={() => open({ kind: 'decision' })}>
            Review decision
          </button>
        )}
      </Dialog>
    );
  }
  const approval = byId(allNodes(run.factory), run.gate);
  const profile = run.mode === 'live' && run.factory.verification;
  const full = run.mode === 'live' && (run.factory.fullVerification || !!profile);
  const step = run.results[run.gate || run.approval?.nodeId];
  const evidence = profile ? step?.projectVerification : step?.verification;
  const busy = checking || step?.verifying;
  async function verify() {
    if (!window.confirm('Have you reviewed the diff and trust this code? Build and tests execute on your host in a disposable checkout, NOT a sandbox.')) return;
    setChecking(true);
    setCheckError('');
    try {
      await api('verify', { id: run.id, gate: reviewGate, attempt, workspace: run.workspace,
        sourceRevision: run.sourceRevision, patchId: step.patchId, confirm: true });
    } catch (error) {
      setCheckError(error.message);
    } finally {
      setChecking(false);
    }
  }
  const verifiers = allNodes(run.factory).filter(
    (n) => run.results[n.id] && (n.type === 'check' || n.type === 'scenario' || n.review),
  );
  const changed = text
    .split('\n')
    .filter((l) => l.startsWith('diff --git '))
    .map((l) => l.replace(/^diff --git .* b\//, ''));
  const firstIssue = allNodes(run.factory).find((n) => run.results[n.id]?.error);
  return (
    <Dialog
      wide
      title={gate ? 'Review handoff' : 'Run details'}
      subtitle={
        run.factory.name + ' · ' + stamp(run.started) + ' · ' + (run.mode === 'preview' ? 'Preview' : 'Live run')
      }
      close={close}
      extra={
        gate && !reviewBlocked && !busy ? (
          <>
            <button type="button" className="danger" onClick={() => onDecision('reject', comment)}>
              Reject
            </button>
            {run.canRevise && (
              <button type="button" disabled={!comment.trim()} onClick={() => onDecision('revise', comment)}>
                Request changes
              </button>
            )}
            <button
              className="primary"
              type="button"
              disabled={(!!patch && !text) || (full && !evidence)}
              onClick={() => onDecision('approve', comment)}
            >
              <Check />
              {run.mode === 'preview' ? 'Approve preview' : 'Approve'}
            </button>
          </>
        ) : null
      }
    >
      {reviewBlocked && gate && (
        <Info>
          Another project is executing. Inspect this handoff now, then reopen it when that job finishes or reaches
          approval to submit a decision.
        </Info>
      )}
      {stale && <Info>This decision is no longer pending. Reopen the current gate to review its evidence.</Info>}
      {run.mode === 'live' && (
        <>
          {firstIssue && <Problem message={firstIssue.name + ' · ' + run.results[firstIssue.id].error} />}
          {patch?.diagnostic && <Info>Diagnostic diff only. This change was not approved for delivery.</Info>}
          {!!verifiers.length && (
            <div className="review-grid">
              {verifiers.map((n) => {
                const step = run.results[n.id];
                return (
                  <button
                    type="button"
                    key={n.id}
                    onClick={(e) => {
                      const evidence = e.currentTarget
                        .closest('form')
                        .querySelector('[data-evidence="' + n.id + '"]');
                      if (evidence) {
                        evidence.open = true;
                        evidence.scrollIntoView({ block: 'nearest' });
                      }
                    }}
                  >
                    <span>{n.name}</span>
                    <Status status={step.status} />
                  </button>
                );
              })}
            </div>
          )}
          {!!changed.length && (
            <details open={gate && changed.length <= 4 ? true : undefined}>
              <summary>Changed files · {changed.length}</summary>
              <pre>{changed.join('\n')}</pre>
            </details>
          )}
        </>
      )}
      {gate && (
        <>
          <Info>
            {run.mode === 'preview' ? 'Simulation only. No files were generated. ' : ''}
            {approval?.instructions}
          </Info>
          <Field
            label="Decision note"
            hint={
              run.canRevise
                ? 'Required for Request changes. The writer receives your note and dependent checks run again.'
                : 'No eligible repair remains. Rejection preserves the run for inspection.'
            }
          >
            <textarea
              maxLength={4000}
              rows={2}
              placeholder="What should change, and how should it be checked?"
              value={comment}
              onChange={(e) => edit(e.target.value)}
            />
          </Field>
        </>
      )}
      <div className="input-badges">
        <code>v{run.revision}</code>
        <code>{run.sourceRevision?.slice(0, 12) || run.mode}</code>
        {run.mode === 'live' && (
          <code>
            {tokenLabel(run.tokensUsed)}{run.usagePartial && run.tokensUsed != null ? ' (partial)' : ''}
            {run.factory.tokenBudget ? ' / ' + (run.budgetLimit ?? run.factory.tokenBudget).toLocaleString() : ''} tokens
          </code>
        )}
        {run.repairs != null && (
          <code>
            {run.repairs} {run.repairs === 1 ? 'repair' : 'repairs'} · {run.retryCount || 0} {run.retryCount === 1 ? 'resume' : 'resumes'}
          </code>
        )}
      </div>
      {!!run.budgetLimit && (
        <section>
          <p>{run.usagePartial ? 'Incomplete usage' : run.tokensRemaining + ' remaining · ' + run.tokensOvershoot + ' overshoot'}
            {' · '}Review reserve: {run.factory.reviewReserve || 0}. Interrupts at model response boundaries, not a hard billing cap.</p>
          {run.budgetChanges?.map((change, i) => (
            <p key={i}>{stamp(change.at)} · {change.from} → {change.to} · {change.spent} spent · {change.reason}
              {' · '}Patch <code>{change.patchId}</code></p>
          ))}
        </section>
      )}
      <RepairMemory factory={run.factory} memory={run.repairMemory} frozen />
      <RepairHistory run={run} />
      {!!run.decisions?.length && (
        <details>
          <summary>Decision history · {run.decisions.length}</summary>
          {run.decisions.map((d, i) => (
            <p key={i}>
              {stamp(d.time)} · {byId(allNodes(run.factory), d.nodeId)?.name} · {d.action} · waited{' '}
              {duration(d.waitMs)}
              {d.comment ? ' — ' + d.comment : ''}
            </p>
          ))}
        </details>
      )}
      <div>
        {run.baseline && (
          <details>
            <summary>Baseline · {run.baseline.status}</summary>
            {run.baseline.results.map((r, i) => (
              <div key={i}>
                <b>
                  {r.node} · {r.check}
                </b>
                <pre>{r.output}</pre>
              </div>
            ))}
          </details>
        )}
        <h4>Task</h4>
        {run.plan && <small>Plan {run.plan.id.slice(0, 8)} · Step {run.plan.step}/{run.plan.total}
          {run.plan.independent && ' · Independent'}{run.plan.adoptedRun && ' · Based on ' + run.plan.adoptedRun.slice(0, 8)}</small>}
        <p>{run.brief}</p>
        <p>{run.criteria}</p>
      </div>
      <div className="evidence">
        {allNodes(run.factory)
          .filter((n) => run.results[n.id] && n.type !== 'input')
          .map((n) => {
            const result = run.results[n.id];
            return (
              <details key={n.id} data-evidence={n.id}>
                <summary>
                  {n.name} <Status status={result.status} />
                </summary>
                <Attempt result={result} />
              </details>
            );
          })}
      </div>
      {run.comparisons?.length > 0 && <section className="project-evidence">
        <strong>Parallel changes</strong>
        {run.comparisons.map(peer => <div key={peer.id}>
          <b>{peer.id.slice(0, 8)} · {peer.status || 'Unavailable'}</b>
          {peer.count === undefined ? <p>No comparable review patch yet.</p> :
            peer.count ? <Problem message={peer.count + ' overlapping paths: ' + peer.paths.join(', ') +
              (peer.count > peer.paths.length ? ' …' : '')} /> : <p>No overlapping file paths detected.</p>}
        </div>)}
        <small>File names alone cannot prove compatibility. Integrate separately and recheck the combined change.</small>
      </section>}
      {gate ? preview : <FilesPanel run={run} open={open} />}
      {full && (
        <>
          {profile ? <section className="project-evidence">
            <strong>Project verification · {profile.kind === 'dotnet' ? '.NET' : 'Node.js'}</strong>
            {run.baseline?.projectVerification && <small>Baseline · {run.baseline.projectVerification.tests} passed
              {' · '}{run.baseline.projectVerification.skipped} skipped. Fewer passes or more skips block approval.</small>}
            {verificationPlan(profile).map((line,i) => <code key={i}>{line}</code>)}
          </section> : <Info>{quickCoverage}</Info>}
          {evidence ? (
            <section className="project-evidence">
              <Info>{evidence.built ? 'Build passed · ' : ''}{evidence.tests} tests passed · {evidence.skipped} skipped · {evidence.durationMs} ms
                <br />Commit {evidence.sourceRevision}<br />Patch {evidence.patchId}</Info>
              {evidence.runtime && <><strong>Runtime · {evidence.runtime.tests} checks passed</strong>
                <pre>{evidence.runtime.output}</pre>
                {evidence.runtime.artifacts?.map(file => <a key={file} href={'/api/runs/' + run.id + '/' + file} target="_blank" rel="noreferrer">
                  <img src={'/api/runs/' + run.id + '/' + file} alt="Verified browser state" /></a>)}
              </>}
            </section>
          ) : busy ? <Info>Building and running the full suite on the host…</Info> : gate && (
            <>
              <Info>Review the diff first. Only run trusted code: this executes on the host in a disposable checkout, not a sandbox.</Info>
              <button type="button" disabled={!text || reviewBlocked} onClick={verify}>{profile ? 'Verify reviewed patch' : 'Verify build and full suite'}</button>
              {(checkError || step?.verificationError) && <Problem message={checkError || step.verificationError} />}
            </>
          )}
        </>
      )}
      <small>
        Revision {run.revision} · {run.id}
        <br />
        {run.workspace || 'Simulation · No working copy'}
      </small>
    </Dialog>
  );
}
export function Guide({ close }) {
  return (
    <Dialog title="Factory guide" subtitle="From a request to a reviewable change" close={close} wide>
      <p>
        A software factory is the repeatable process around building software: a task, a place to work, automated
        steps, checks, decisions and a handoff. An agent is one kind of worker, not the whole process.
      </p>
      <Info>
        Start with <b>Preview</b> to watch a simulation, or use <b>Run factory</b> to have Codex change a copy of
        the example. Open a node to configure it before a run, or inspect its results during and after a run.
      </Info>
      <div className="guide-steps">
        {[
          [
            'input',
            'Intake',
            'State the goal and define what success looks like. The example asks for free shipping at $50.',
          ],
          ['planner', 'Planning', 'A read-only planner inspects the snapshot and proposes a minimal change.'],
          [
            'developer',
            'Build',
            'One writer edits the run’s copy. Your original checkout stays out of the writing path.',
          ],
          [
            'terminal',
            'Verification',
            'Automated checks and a fresh reviewer work in parallel. A failed check or REVISE can send work back within your repair limit.',
          ],
          [
            'shield',
            'Approval',
            'Inspect results and the diff. Request changes with a note, reject to stop, or approve to continue.',
          ],
          [
            'output',
            'Delivery',
            'Download evidence or create a reviewed local Git branch. Draft PRs require a separate confirmation.',
          ],
        ].map(([icon, name, desc]) => (
          <div key={name}>
            <Sprite id={icon} size={60} />
            <div>
              <b>{name}</b>
              <p>{desc}</p>
            </div>
          </div>
        ))}
      </div>
      <details>
        <summary>How to build your own factory</summary>
        <p>
          Open the factory name menu → New factory. Start with a template or an empty work layer.
          Choose a saved project or add a trusted Git root. Use Projects to edit shared settings or attach
          more factories. Snapshot scope can include selected folders and shared files.
          A trusted verification profile can restore dependencies in a disposable copy, separate from agent work.
        </p>
        <p>
          Use Agents to create roles. Add a node to a layer or insert a new layer. Automatic links join adjacent
          layers. Drag between ports to wire specific nodes. Click a wire to change its condition. Choose All or
          Any and input sources in node settings. Up to four read-only agents or checks can share a layer. Give
          writers and gates their own layers.
        </p>
        <p>
          Scan the project in Factory settings. Choose compatible checks and run a disposable baseline. Commands
          run in the Codex read-only sandbox. Use one argument per line. A passing agent review does not replace a
          real test suite.
        </p>
      </details>
      <details>
        <summary>Iterate without losing evidence</summary>
        <p>
          Enable Adaptive repairs in Factory settings and allow at least two attempts. If the same check blocks
          a writer again, Foundry can change the approach or revisit the plan before the next edit. Inspect the
          return wire or Run details to see what triggered the change. A new plan does not replace verification.
        </p>
        <p>
          Learn from past repairs lets this factory try a proven approach earlier on a matching project.
          Scan the project to inspect the evidence, or open Run details for the history available when that job
          began. Reset repair learning in Factory settings to start fresh without deleting past runs.
        </p>
        <p>
          Use the ⋯ Factory tools menu for named versions, reusable blocks, test cases and lessons. Every save
          creates a version. Active runs and queued tasks keep the factory and agents they started with. Undo and
          redo apply to this tab’s recent saves.
        </p>
        <p>
          Replay uses the same brief with your current settings. Resume uses the original checkpoint instead, and
          never reuses a prior approval. Queue tasks for later or use Analytics to compare revisions against
          identical tasks on the same source. Preview is recorded separately and is not evidence of correctness.
        </p>
        <p>
          Lessons are suggestions based on recorded outcomes. Edit or remove them in Factory tools. Only saved
          guidance is included in future prompts; the model itself is not retrained.
        </p>
      </details>
      <details>
        <summary>Where these choices came from</summary>
        <p>
          These six layers are a local design, not a universal standard. Stripe’s blueprints mix code and agent
          steps; Symphony describes workspace and run ownership; StrongDM separates acceptance scenarios from
          implementation. The reference template keeps an operator decision and defaults to a local handoff.
        </p>
        {[
          [
            'Stripe · Minions, part 2',
            'https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2',
          ],
          ['OpenAI · Symphony specification', 'https://github.com/openai/symphony/blob/main/SPEC.md'],
          ['StrongDM · Software Factory', 'https://factory.strongdm.ai/'],
          ['OpenAI · Harness engineering', 'https://openai.com/index/harness-engineering/'],
          ['DORA · Continuous delivery', 'https://dora.dev/capabilities/continuous-delivery/'],
        ].map(([label, url]) => (
          <a className="source" href={url} target="_blank" rel="noreferrer" key={url}>
            {label}
            <ExternalLink />
          </a>
        ))}
      </details>
    </Dialog>
  );
}
export function Runtime({ close, cli, refresh, locked, shutdown }) {
  const [confirm, setConfirm] = useState(false),
    [error, setError] = useState('');
  return (
    <Dialog title="Local runtime" close={close}>
      <div className="row">
        <Terminal />
        <strong>Codex CLI</strong>
        <span className="spacer" />
        <small>{cli.available ? 'Detected · ' + cli.version : 'Not found'}</small>
      </div>
      {cli.available ? <pre>{cli.path}</pre> : <Problem message={cli.error} />}
      <p>
        Foundry uses the existing CLI and its saved authentication. Detection verifies the executable, not your
        current account quota or model access.
      </p>
      <Info>
        Only run trusted code. Codex can send task and project context to its configured provider. Checks execute
        locally. Runs, snapshots and reports stay in the project’s <b>.local</b> folder.
      </Info>
      <p>
        Queue starts with one worker. Enable additional slots for independent runs, up to three at a time. Leaving
        the tab does not stop the server. If the server restarts, unfinished runs are marked interrupted, never
        auto-approved.
      </p>
      <Problem message={error} />
      <div className="row">
        <button type="button" onClick={refresh}>
          Refresh status
        </button>
        <button
          type="button"
          disabled={locked}
          className={confirm ? 'danger' : 'ghost red'}
          onClick={() => (confirm ? shutdown().catch((e) => setError(e.message)) : setConfirm(true))}
        >
          {confirm ? 'Confirm shutdown' : 'Stop server'}
        </button>
      </div>
    </Dialog>
  );
}
