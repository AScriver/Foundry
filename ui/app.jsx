import { useState, useEffect, useCallback, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Workflow,
  Folders,
  History,
  Bot,
  BookOpen,
  Settings2,
  ChevronDown,
  ListTodo,
  ChartNoAxesCombined,
  Undo2,
  Redo2,
  Boxes,
  BookMarked,
  GitPullRequest,
  Ellipsis,
  RefreshCw,
  GitBranch,
  Plus,
  Check,
  Play,
  Eye,
  Pause,
  Square,
  RotateCcw,
  ArrowLeft,
  Clock,
  Activity,
  X,
  TriangleAlert,
  PackageCheck,
} from 'lucide-react';
import { byId, developerReturn, validateStart } from '../shared/blueprint.mjs';
import { graphIssues } from '../shared/graph.mjs';
import { forkVersion } from '../shared/library.mjs';
import { Mark } from './sprites';
import { Menu, Status, IconButton, api, Dialog, Toggle, duration, active } from './common';
import { Floor, Console } from './floor';
import { AgentForm, NodeForm, RunForm, FactoryForm, LayerForm } from './forms';
import { Agents, Guide, Runs, Runtime, Details } from './pages';
import './style.css';
import './panels.css';
import { Queue, Issue, Lessons, Versions, Blocks, Intake } from './operations';
import { Observations } from './observations.jsx';
import { Cases } from './benchmarks';
import { Deliver } from './delivery';
import { Analytics } from './analytics';
import { Projects } from './projects';

const nav = [
  ['Factories', Workflow],
  ['Projects', Folders],
  ['Agents', Bot],
  ['Queue', ListTodo],
  ['Run history', History],
  ['Analytics', ChartNoAxesCombined],
];
const loaded = new Date();
function RunClock({ run }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <code className="clock">
      <Clock />
      {duration((run.finished ? Date.parse(run.finished) : now) - Date.parse(run.started))}
    </code>
  );
}
function App() {
  const [state, setState] = useState(),
    [id, setId] = useState(localStorage.getItem('foundry:selected'));
  const [page, setPage] = useState('Factories'),
    [run, setRun] = useState(null),
    [modal, open] = useState(null);
  const [error, setError] = useState(''),
    [message, notify] = useState(''),
    [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const version = useRef(0);
  const close = () => open(null);
  const [undo, setUndo] = useState([]),
    [redo, setRedo] = useState([]);
  const configRef = useRef(),
    loading = useRef(0);
  const changeHistory = useRef();
  useEffect(() => {
    const key = (e) => {
      if (
        modal ||
        run ||
        busy ||
        page !== 'Factories' ||
        !(e.ctrlKey || e.metaKey) ||
        e.target.closest('dialog,input,select,textarea,[contenteditable]')
      )
        return;
      if (['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        changeHistory.current?.(e.key.toLowerCase() === 'y' || e.shiftKey);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [modal, run, busy, page]);
  const load = useCallback(async () => {
    const serial = ++loading.current,
      data = await api('state');
    if (serial !== loading.current) return;
    if (!configRef.current) {
      if (data.active) setRun(data.active);
    } else if (configRef.current.revision !== data.config.revision) {
      setUndo([]);
      setRedo([]);
    }
    configRef.current = data.config;
    setState(data);
  }, []);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => notify(''), 2700);
    return () => clearTimeout(t);
  }, [message]);
  const live = active(run);
  useEffect(() => {
    if (!live) return;
    let off = false,
      timer;
    const check = async () => {
      const v = version.current;
      try {
        const data = await api('runs/' + run.id);
        if (!off && v === version.current) {
          setRun(data);
          setError((prev) => (prev === 'Connection lost. Retrying…' ? '' : prev));
          if (!active(data)) await load();
        }
      } catch (e) {
        if (!off) setError('Connection lost. Retrying…');
      }
      if (!off) timer = setTimeout(check, 500);
    };
    timer = setTimeout(check, 300);
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [run?.id, live]);
  useEffect(() => {
    if (
      !state ||
      (live &&
        page === 'Factories' &&
        run.status !== 'waiting' &&
        !state.queue.running &&
        !state.pending?.length) ||
      closed
    )
      return;
    const sync = () => {
      if (!document.hidden && !modal && !document.querySelector('dialog[open]'))
        load().catch((e) => setError(e.message));
    };
    const timer = setInterval(
      sync,
      page === 'Queue' || state.active || state.queue.running || state.pending?.length ? 1800 : 8500,
    );
    window.addEventListener('focus', sync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [
    !!state,
    live,
    !!modal,
    closed,
    page,
    !!state?.active,
    state?.queue?.running,
    state?.pending?.length,
    run?.status,
  ]);
  async function safe(fn) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (closed)
    return (
      <div className="boot">
        <Mark />
        <div>
          <h2>Foundry is stopped</h2>
          <p>Open Start Foundry.cmd to restart the local server.</p>
        </div>
      </div>
    );
  if (!state)
    return (
      <div className="boot">
        <Mark />
        {error ? (
          <>
            <p>{error}</p>
            <button onClick={() => safe(load)}>Reconnect</button>
          </>
        ) : (
          'Opening Foundry…'
        )}
      </div>
    );
  const { config, cli } = state,
    selected = byId(config.factories, id) || config.factories[0];
  const f = run?.factory || selected,
    agents = run?.agents || config.agents;
  const setFactory = (fid) => {
    setId(fid);
    localStorage.setItem('foundry:selected', fid);
    setRun(null);
    setPage('Factories');
  };
  async function commit(next) {
    const saved = await api('config', next);
    ++loading.current;
    configRef.current = saved;
    setState((s) => ({ ...s, config: saved }));
    return saved;
  }
  async function save(next, selectedId) {
    const saved = await commit(next);
    setUndo((stack) => [...stack.slice(-29), config]);
    setRedo([]);
    if (selectedId) setFactory(selectedId);
    close();
    notify('Saved · v' + saved.revision);
    return saved;
  }
  changeHistory.current = (forward = false) => {
    const from = forward ? redo : undo;
    if (!from.length || busy) return;
    safe(async () => {
      await commit({ restoreRevision: from.at(-1).revision, revision: config.revision });
      (forward ? setUndo : setRedo)((stack) => [...stack, config]);
      (forward ? setRedo : setUndo)(from.slice(0, -1));
      notify(forward ? 'Redid last change' : 'Undid last change');
    });
  };
  const currentJob = state.active || state.pending?.[0] || (live ? run : null);
  const queueCount = state.queue.items.length + (state.pending?.length || 0);
  const occupied = !!currentJob;
  const setViewed = (next) => {
    ++version.current;
    setRun(next);
    setPage('Factories');
    close();
    if (active(next)) {
      setState((s) => ({
        ...s,
        active: s.pending?.some((p) => p.id === next.id) ||
          (s.active && s.workers?.some(w => w.id === next.id)) ? s.active : next,
        history: [
          {
            id: next.id,
            started: next.started,
            mode: next.mode,
            status: next.status,
            brief: next.brief,
            name: next.factory.name,
          },
          ...s.history.filter((h) => h.id !== next.id),
        ],
      }));
    }
  };
  function manage(action, comment = '') {
    const { gate, attempt } = modal?.kind === 'decision' ? modal : {};
    close();
    safe(async () => {
      ++version.current;
      const fresh = await api('action', { id: run.id, action, gate, attempt, comment });
      setViewed(fresh);
      await load();
    });
  }
  function inspect(request) {
    if (request?.kind === 'decision')
      open({ ...request, gate: run.gate, attempt: run.results[run.gate]?.attempt });
    else open(request);
  }
  const editing = modal?.factory || selected;
  async function start(mode, task = editing.layers[0].nodes[0]) {
    const brief = task.brief.trim() || (mode === 'preview' ? 'Example task' : '');
    const criteria = task.criteria.trim() || (mode === 'preview' ? 'Sample criteria' : '');
    validateStart(editing, brief, criteria, config.agents);
    const next = await api('runs', {
      factoryId: editing.id,
      revision: config.revision,
      mode,
      brief,
      criteria,
      sourceRevision: task.sourceRevision,
      baselineId: task.baselineId,
    });
    setViewed(next);
    setError('');
  }
  async function enqueue(task) {
    await api('queue', { action: 'add', ...task, factoryId: editing.id, revision: config.revision });
    close();
    setRun(null);
    setPage('Queue');
    await load();
    notify('Task queued · v' + config.revision);
  }
  function showRun(runId) {
    safe(async () => setViewed(await api('runs/' + runId)));
  }
  function replay(runId) {
    safe(async () => {
      const old = await api('runs/' + runId);
      const factory = byId(config.factories, old.factory.id);
      if (!factory) throw Error('Restore the original factory from Version history first.');
      if (factory.source !== old.factory.source || (old.factory.projectId && old.factory.projectId !== factory.projectId))
        throw Error('Switch back to the original project before replaying this task.');
      setFactory(factory.id);
      open({ kind: 'run', factory, prior: { brief: old.brief, criteria: old.criteria } });
    });
  }
  const context = { config, factory: selected, save, close, ...modal };
  const draft = f.layers.length < 3 || f.layers.some(l => !l.nodes.length || l.nodes.some(n => n.needsProjectRule)) ||
    graphIssues(f, agents).length > 0;
  const history = state.history.map((r) =>
    r.id === run?.id ? { ...r, status: run.status, finished: run.finished } : r,
  );
  let dialog;
  switch (modal?.kind) {
    case 'node':
      dialog = <NodeForm {...context} />;
      break;
    case 'agent':
      dialog = <AgentForm {...context} />;
      break;
    case 'factory':
      dialog = <FactoryForm {...context} />;
      break;
    case 'layers':
      dialog = <LayerForm {...context} />;
      break;
    case 'run':
      dialog = (
        <RunForm
          {...context}
          start={start}
          cli={cli}
          enqueue={enqueue}
          queueRunning={state.queue.running}
          queueOnly={occupied || modal.queueOnly}
        />
      );
      break;
    case 'cases':
      dialog = (
        <Cases
          {...context}
          useCase={(prior) => open({ kind: 'run', factory: editing, prior })}
          enqueuePair={async (pair) => {
            await api('queue', { action: 'pair', ...pair });
            close();
            setRun(null);
            setPage('Queue');
            await load();
            notify('Both versions queued · review before starting');
          }}
        />
      );
      break;
    case 'lessons':
      dialog = <Lessons {...context} />;
      break;
    case 'versions':
      dialog = <Versions {...context} />;
      break;
    case 'blocks':
      dialog = <Blocks {...context} />;
      break;
    case 'issue':
      dialog = <Issue {...context} open={open} />;
      break;
    case 'intake':
      dialog = <Intake selected={modal.factory || selected} prior={modal.prior} state={state}
        close={close} refresh={load} onQueued={() => setPage('Queue')} />;
      break;
    case 'observations':
      dialog = <Observations close={close} config={config} onDraft={(prior, factory) =>
        open({kind:'intake', prior, factory})} />;
      break;
    case 'delivery':
      dialog = (
        <Deliver run={run} close={close} followup={(brief, ref) => open({ kind: 'followup', brief, ref })} />
      );
      break;
    case 'restoreRun':
      dialog = (
        <Dialog
          title="Restore this workflow?"
          close={close}
          saveLabel="Restore as copy"
          onSave={async () => {
            const { id, next } = forkVersion(
              config,
              { factories: [run.factory], agents: run.agents, revision: run.revision },
              run.factory.id,
            );
            await save(next, id);
          }}
        >
          <p>
            Create a separate factory from {run.factory.name} v{run.revision}, including its frozen agent profiles.
            The original project and current draft stay untouched. This restores the workflow, not the working
            copy.
          </p>
        </Dialog>
      );
      break;
    case 'followup':
      dialog = (
        <Dialog
          title="Create follow-up factory"
          subtitle={modal.ref}
          close={close}
          saveLabel="Create copy & review task"
          onSave={async () => {
            const { id, next } = forkVersion(
              config,
              { factories: [run.factory], revision: run.revision, agents: run.agents },
              run.factory.id,
            );
            const updated = byId(next.factories, id);
            updated.ref = modal.ref;
            await save(next, id);
            open({ kind: 'run', factory: updated, prior: { brief: modal.brief, criteria: run.criteria } });
          }}
        >
          <p>
            This makes a separate copy of the reviewed workflow targeting the local delivery branch. Check that it
            matches the PR head before starting a new run.
          </p>
          <pre>{modal.brief}</pre>
        </Dialog>
      );
      break;
    case 'retry': {
      const target = developerReturn(run);
      const manual = modal.returnToDeveloper;
      dialog = (
        <Dialog
          title="Resume from checkpoint?"
          close={close}
          saveLabel={manual ? 'Return to developer' : 'Resume run'}
          onSave={async () => setViewed(await api('retry', {
            id: modal.runId, observedStop: modal.observedStop,
            tokenBudget: modal.tokenBudget, reason: modal.reason, returnToDeveloper: manual,
          }))}
        >
          {target && (
            <Toggle
              label="Return to developer"
              hint={target.review.type === 'check'
                ? 'A command that passed on the baseline is blocked by the environment. Describe a specific code correction below. The developer receives your note, then the same checks run again.'
                : `Automatic repairs exhausted. Send ${target.review.name}’s findings to ${target.writer.name} for one more attempt, then rerun checks, review and approvals within the existing budget.`}
              value={!!manual}
              set={(enabled) => open({ ...modal, returnToDeveloper: enabled ? {
                reviewId: target.review.id, attempt: target.attempt, patchId: run.checkpoint, reason: '',
              } : undefined })}
            />
          )}
          {manual && (
            <label>Reason for another attempt
              <textarea required maxLength={1000} value={manual.reason}
                onChange={(e) => open({ ...modal, returnToDeveloper: { ...manual, reason: e.target.value } })} />
            </label>
          )}
          {modal.observedStop && (
            <>
              <label>New total token budget
                <input type="number" required max={100000000}
                  min={1 + Math.max(modal.observedStop.budgetLimit, modal.observedStop.tokensUsed + (run.factory.reviewReserve || 0))}
                  onChange={(e) => open({ ...modal, tokenBudget: Number(e.target.value) })} />
              </label>
              <label>Reason for increase
                <textarea required onChange={(e) => open({ ...modal, reason: e.target.value })} />
              </label>
            </>
          )}
          <p>
            Use the saved workflow v{run.revision} and retry from {manual ? 'the developer' : 'the unresolved layer'}. Prior approval will not
            carry over. To use new settings instead, choose Replay.
          </p>
          {run.mode === 'live' && (
            <>
              <p>Local checks and Codex may run again in this existing workspace:</p>
              <pre>{run.workspace}</pre>
            </>
          )}
        </Dialog>
      );
      break;
    }
    case 'guide':
      dialog = <Guide close={close} />;
      break;
    case 'runtime':
      dialog = (
        <Runtime
          close={close}
          cli={cli}
          locked={occupied}
          shutdown={async () => {
            await api('shutdown', {});
            setClosed(true);
          }}
          refresh={() =>
            safe(async () => {
              await load();
              notify('Runtime status refreshed');
              close();
            })
          }
        />
      );
      break;
    case 'decision':
    case 'summary':
    case 'result':
    case 'file':
      dialog = run && (
        <Details
          {...context}
          run={run}
          open={inspect}
          reviewBlocked={
            state.pending?.some((p) => p.id === run.id) &&
            (state.workers?.length || 0) >= (state.queue.parallelLimit || 1) &&
            !state.workers?.some(w => w.status === 'waiting')
          }
          onDecision={modal.kind === 'decision' ? manage : null}
        />
      );
      break;
    case 'stop':
      dialog = (
        <Dialog
          title="Stop this run?"
          close={close}
          extra={
            <>
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button type="button" className="danger" onClick={() => manage('stop')}>
                Stop run
              </button>
            </>
          }
        >
          <p>
            Active workers will stop. The event log and working copy will stay on disk. You can start a new run
            from the factory.
          </p>
        </Dialog>
      );
  }
  return (
    <>
      <header className="top">
        <div className="brand">
          <Mark />
          Foundry
        </div>
        <nav>
          {nav.map(([label, Icon]) => (
            <button key={label} onClick={() => setPage(label)} className={page === label ? 'here' : ''}>
              <Icon />
              {label}
              {label === 'Queue' && queueCount > 0 && (
                <code
                  className="count"
                  title={state.queue.items.length + ' queued · ' + (state.pending?.length || 0) + ' parked'}
                >
                  {queueCount}
                </code>
              )}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        {occupied && (page !== 'Factories' || !live || currentJob.id !== run?.id) && (
          <button className="return" title="View active run" onClick={() => showRun(currentJob.id)}>
            <Activity />
            {currentJob.status === 'waiting' ? 'Review run' : 'Active run'}
          </button>
        )}
        <button className="runtime" title="Local runtime" onClick={() => open({ kind: 'runtime' })}>
          <i className={'dot ' + (!cli.available ? 'offline' : '')} />
          Codex CLI
          <ChevronDown size={13} />
        </button>
        <i className="divider" />
        <button className="guide-link" onClick={() => open({ kind: 'guide' })}>
          <BookOpen />
          Guide
        </button>
      </header>
      {page === 'Factories' ? (
        <main className="workbench">
          <section className="bar">
            {run ? (
              <>
                <div className="run-name">
                  <strong>{f.name}{f.projectName && <small className="active-project">{f.projectName} · {f.ref || 'HEAD'}</small>}</strong>
                  <code className={run.mode}>{run.mode}</code>
                </div>
                <Status status={run.status} />
                <RunClock run={run} />
                {run.mode === 'live' && (
                  <code className="token-clock" title="Reported input and output tokens">
                    {run.tokensUsed?.toLocaleString() ?? 'unknown'}{run.usagePartial && run.tokensUsed != null ? ' (partial)' : ''}
                    {f.tokenBudget ? ' / ' + (run.budgetLimit ?? f.tokenBudget).toLocaleString() : ''} tokens
                  </code>
                )}
                <span className="spacer" />
                <button
                  className="ghost back-edit"
                  onClick={() => setFactory(byId(config.factories, f.id)?.id || selected.id)}
                >
                  <ArrowLeft /> Editor
                </button>
                {live ? (
                  <>
                    {run.status === 'waiting' ? (
                      <button className="primary" disabled={busy} onClick={() => inspect({ kind: 'decision' })}>
                        <PackageCheck />
                        Review & decide
                      </button>
                    ) : (
                      <button
                        disabled={busy || run.status === 'stopping' || run.step === f.layers.length - 1}
                        onClick={() => manage(run.pause || run.status === 'paused' ? 'resume' : 'pause')}
                      >
                        {run.status === 'paused' ? (
                          <>
                            <Play />
                            Resume
                          </>
                        ) : run.pause ? (
                          <>
                            <RotateCcw />
                            Cancel pause
                          </>
                        ) : (
                          <>
                            <Pause />
                            Pause
                          </>
                        )}
                      </button>
                    )}
                    <button disabled={busy || run.status === 'stopping'} onClick={() => open({ kind: 'stop' })}>
                      <Square size={14} />
                      Stop
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={() => open({ kind: 'summary' })}>Run details</button>
                    <IconButton
                      icon={History}
                      label="Restore run as factory"
                      onClick={() => open({ kind: 'restoreRun' })}
                    />
                    <IconButton
                      icon={PackageCheck}
                      label="Save as test case"
                      onClick={() =>
                        open({
                          kind: 'cases',
                          factory: byId(config.factories, f.id) || selected,
                          prior: { brief: run.brief, criteria: run.criteria },
                        })
                      }
                    />
                    {['failed', 'rejected', 'interrupted'].includes(run.status) &&
                      (run.workspace || run.mode === 'preview') && (
                        <button disabled={occupied} onClick={() => open({
                          kind: 'retry', runId: run.id,
                          observedStop: run.budgetStop ? {
                            checkpoint: run.checkpoint, budgetLimit: run.budgetLimit, tokensUsed: run.tokensUsed,
                          } : undefined,
                        })}>
                          <RotateCcw />
                          Resume
                        </button>
                      )}
                    <button title="Replay this brief on the current factory" onClick={() => replay(run.id)}>
                      <RefreshCw />
                      Replay
                    </button>
                    {run.status === 'completed' &&
                      run.mode === 'live' &&
                      f.source &&
                      run.approval?.patchId &&
                      run.files.some((x) => x.kind === 'patch') && (
                        <button className="primary" onClick={() => open({ kind: 'delivery' })}>
                          <GitPullRequest />
                          Deliver
                        </button>
                      )}
                  </>
                )}
              </>
            ) : (
              <>
                <Menu
                  trigger={(toggle, expanded) => (
                    <button className="factory-name" title={f.projectName && f.projectName + ' · ' + f.source} onClick={toggle} aria-expanded={expanded}>
                      <strong>{f.name}{f.projectName && <small className="active-project">{f.projectName} · {f.ref || 'HEAD'}</small>}</strong>
                      <ChevronDown />
                    </button>
                  )}
                >
                  <label>Factories</label>
                  {config.factories.map((o) => (
                    <button key={o.id} onClick={() => setFactory(o.id)}>
                      <Workflow />
                      <span>{o.name}{o.projectName && <small> · {o.projectName}</small>}</span>
                      {o.id === f.id && <Check className="good" />}
                    </button>
                  ))}
                  <hr />
                  <button onClick={() => open({ kind: 'factory', create: true })}>
                    <Plus />
                    New factory
                  </button>
                </Menu>
                <Status status={draft ? 'draft' : 'configured'} />
                <IconButton
                  icon={Settings2}
                  label="Factory settings"
                  className="factory-settings"
                  size={18}
                  onClick={() => open({ kind: 'factory' })}
                />
                <Menu
                  trigger={(toggle, expanded) => (
                    <IconButton icon={Ellipsis} label="Factory tools" aria-expanded={expanded} onClick={toggle} />
                  )}
                >
                  <label>Factory tools · v{config.revision}</label>
                  <button onClick={() => open({ kind: 'versions' })}>
                    <History />
                    Version history
                  </button>
                  <button onClick={() => open({ kind: 'blocks' })}>
                    <Boxes />
                    Reusable blocks
                  </button>
                  <button onClick={() => open({ kind: 'cases' })}>
                    <PackageCheck />
                    Test cases
                  </button>
                  <button onClick={() => open({ kind: 'lessons' })}>
                    <BookMarked />
                    {f.projectId ? 'Project lessons' : 'Factory lessons'}
                  </button>
                  <hr />
                  <button onClick={() => open({kind:'intake'})}>
                    <ListTodo />Plan work
                  </button>
                  <button onClick={() => open({kind:'observations'})}>
                    <Activity />Project signals
                  </button>
                  <button onClick={() => open({ kind: 'issue' })}>
                    <GitBranch />
                    Import GitHub issue
                  </button>
                </Menu>
                <span className="spacer" />
                <div className="undo-group">
                  <IconButton
                    label="Undo (Ctrl+Z)"
                    icon={Undo2}
                    disabled={!undo.length || busy}
                    onClick={() => changeHistory.current()}
                  />
                  <IconButton
                    label="Redo (Ctrl+Y)"
                    icon={Redo2}
                    disabled={!redo.length || busy}
                    onClick={() => changeHistory.current(true)}
                  />
                </div>
                <button onClick={() => open({ kind: 'node' })}>
                  <Plus />
                  Add node
                </button>
                <i className="divider" />
                <button
                  className="preview-btn"
                  disabled={busy || occupied}
                  title="Simulate the workflow without using Codex"
                  onClick={() => safe(() => start('preview'))}
                >
                  <Eye />
                  Preview
                </button>
                <button className="primary" disabled={busy} onClick={() => open({ kind: 'run' })}>
                  <Play fill="currentColor" />
                  {occupied ? 'Queue task' : 'Run factory'}
                </button>
              </>
            )}
          </section>
          <Floor
            queueItems={state.queue.items}
            cli={cli}
            key={run?.id || f.id}
            factory={f}
            agents={agents}
            run={run}
            open={inspect}
            onChange={async (updated) =>
              save({
                ...config,
                factories: config.factories.map((item) => (item.id === updated.id ? updated : item)),
              })
            }
          />
          <Console run={run} factory={f} cli={cli} open={inspect} loaded={loaded} />
        </main>
      ) : page === 'Projects' ? (
        <Projects config={config} save={save} select={setFactory} />
      ) : page === 'Agents' ? (
        <Agents config={config} open={open} />
      ) : page === 'Queue' ? (
        <Queue state={state} open={open} selected={selected} showRun={showRun} refresh={load} />
      ) : page === 'Analytics' ? (
        <Analytics
          config={config}
          select={showRun}
          onLearn={async (factoryId, suggestion) =>
            open({ kind: 'lessons', factory: byId(config.factories, factoryId), suggestion })
          }
          onCases={(factoryId) => open({ kind: 'cases', factory: byId(config.factories, factoryId) || selected })}
          onReplay={replay}
        />
      ) : (
        <Runs history={history} select={showRun} />
      )}
      {dialog && <div key={modal.kind}>{dialog}</div>}
      {(error || message) && (
        <div
          role="status"
          className={'toast ' + (error ? 'warn' : '')}
          onClick={() => {
            notify('');
            setError('');
          }}
        >
          {error ? <TriangleAlert /> : <Check />}
          {error || message}
          <X />
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById('root')).render(<App />);
