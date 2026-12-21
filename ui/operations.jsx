import { useState, useEffect } from 'react';
import {
  GitBranch,
  Activity,
  ArrowUpToLine,
  Clock3,
  Play,
  Pause,
  Plus,
  Trash2,
  Boxes,
  BookMarked,
  ListPlus,
} from 'lucide-react';
import { allNodes, byId } from '../shared/blueprint.mjs';
import { forkVersion, saveBlock, insertBlock } from '../shared/library.mjs';
import { api, Dialog, Field, Problem, Info, IconButton, stamp, Status } from './common';
import './operations.css';

export function Queue({ state, open, selected, showRun, refresh }) {
  const queue = state.queue;
  const runId = state.active?.id;
  const [error, problem] = useState(''),
    [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  async function act(action, id) {
    problem('');
    setBusy(true);
    try {
      const result = await api('queue', {
        action,
        id,
        entries: action === 'start' ? queue.items.map((i) => i.id) : undefined,
      });
      setConfirm('');
      await refresh();
      if (result.runId) showRun(result.runId);
    } catch (e) {
      setConfirm('');
      problem(e.message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  const pending = queue.items.find((item) => item.id === confirm);
  return (
    <main className="page">
      <div className="inner">
        <header>
          <div>
            <h1>Work queue</h1>
            <p>
              {queue.running ? 'Processing in priority order' : 'Paused'} · {queue.items.length} waiting ·{' '}
              {state.pending?.length || 0} parked for review
            </p>
          </div>
          <div className="row wrap">
            <button onClick={() => open({ kind: 'issue', queueOnly: true })}>
              <GitBranch />
              Import issue
            </button>
            <button onClick={() => open({ kind: 'run', queueOnly: true })}>
              <ListPlus />
              Add task
            </button>
            <button
              className="primary"
              disabled={busy || (!queue.running && !queue.items.length)}
              onClick={() => (queue.running ? act('pause') : setConfirm('all'))}
            >
              {queue.running ? (
                <>
                  <Pause />
                  Pause queue
                </>
              ) : (
                <>
                  <Play />
                  Start queue
                </>
              )}
            </button>
          </div>
        </header>
        <Problem message={error} />
        {runId && (
          <button className="queue-active" onClick={() => showRun(runId)}>
            <Activity />
            View active run · {state.active?.factory?.name} <Status status={state.active?.status} />
          </button>
        )}
        {state.pending?.map((job) => (
          <button key={job.id} title={job.brief} className="queue-active" onClick={() => showRun(job.id)}>
            <Clock3 />
            Review {job.name} · v{job.revision} · {job.mode} <Status status={job.status} />
          </button>
        ))}
        {confirm && (
          <Dialog
            title={pending ? 'Run this task now?' : 'Start the queue?'}
            close={() => setConfirm('')}
            onSave={() => act(pending ? 'run' : 'start', pending?.id)}
            saveLabel={pending ? 'Run now' : 'Start queue'}
          >
            <Info>
              {pending
                ? 'This overrides the scheduled time.'
                : 'Eligible tasks run in order until the queue is empty or paused. Scheduled items require the server to stay running. A server restart pauses dispatch.'}{' '}
              Live jobs can consume Codex usage and execute local project checks. Preview jobs do not.
            </Info>
            {(pending ? [pending] : queue.items).map((i) => (
              <div key={i.id}>
                <b>
                  {i.name} · {i.mode} · r{i.revision}
                </b>
                <p>{i.brief}</p>
                <small>{i.source || 'Bundled example'}</small>
                {i.commands?.map((a, k) => (
                  <pre key={k}>{JSON.stringify(a)}</pre>
                ))}
              </div>
            ))}
          </Dialog>
        )}
        {!queue.items.length && (
          <div className="well">
            <ListPlus />
            <h3>Queue another brief</h3>
            <p>
              New tasks use the selected factory, <b>{selected.name}</b>. Open a different factory first to queue
              work for another project.
            </p>
            <button onClick={() => open({ kind: 'run', queueOnly: true })}>Queue a task</button>
          </div>
        )}
        {queue.items.map((item, i) => (
          <article className="task" key={item.id}>
            <div className="row">
              <code>{String(i + 1).padStart(2, '0')}</code>
              <b>{item.name}</b>
              <code className={item.mode}>{item.mode}</code>
              <small>
                v{item.revision} · {item.sourceRevision?.slice(0, 10) || 'Simulation'}
              </small>
              <span className="spacer" />
              {item.notBefore && <small>Scheduled {stamp(item.notBefore)}</small>}
              <IconButton
                icon={ArrowUpToLine}
                label="Move to front"
                disabled={busy || !i}
                onClick={() => act('first', item.id)}
              />
              <IconButton
                icon={Play}
                label="Run now"
                disabled={busy || !item.eligible}
                onClick={() => setConfirm(item.id)}
              />
              <IconButton
                icon={Trash2}
                label="Remove queued task"
                disabled={busy}
                onClick={() => act('remove', item.id)}
              />
            </div>
            <p>{item.brief}</p>
            {!item.eligible && !item.blocked && (
              <p>Waiting for a worker or an earlier decision on this project.</p>
            )}
            <Problem message={item.blocked} />
            <details>
              <summary>Acceptance criteria & source</summary>
              <p>{item.criteria}</p>
              <small>{item.source || 'Bundled example'}</small>
            </details>
          </article>
        ))}
        <small>
          Tasks pin the factory and agent profiles at enqueue time. Live jobs check the source revision again.
          Scheduled times are local. One job executes at a time. At approval, up to eight projects can wait while
          unrelated projects proceed. Pause affects future starts, not the current run.
        </small>
      </div>
    </main>
  );
}
export function Issue({ close, open, queueOnly }) {
  const [url, set] = useState('');
  return (
    <Dialog
      title="Import a GitHub issue"
      subtitle="Use your installed GitHub CLI to read one issue."
      close={close}
      saveLabel="Read issue"
      onSave={async () => {
        const result = await api('issue', { url: url.trim() });
        open({ kind: 'run', queueOnly, prior: { brief: result.brief, criteria: '' } });
      }}
    >
      <Field label="Issue URL">
        <input
          required
          type="url"
          value={url}
          placeholder="https://github.com/owner/project/issues/42"
          onChange={(e) => set(e.target.value)}
        />
      </Field>
      <Info>
        This reads the title and body only. Review the imported text as untrusted input and add your own acceptance
        criteria. No task starts and no issue is updated by importing.
      </Info>
    </Dialog>
  );
}
export function Lessons({ config, factory, save, close, suggestion }) {
  const [items, setItems] = useState(factory.lessons || []),
    [text, set] = useState(suggestion || '');
  const submit = () => {
    const next = structuredClone(config);
    byId(next.factories, factory.id).lessons = [...new Set([...items, text.trim()].filter(Boolean))];
    return save(next);
  };
  return (
    <Dialog
      title="Factory lessons"
      subtitle={factory.name + ' · Reviewed guidance for future workers'}
      close={close}
      onSave={submit}
      saveLabel="Save guidance"
    >
      <Info>
        Review recommendations before saving. Each saved lesson is included in future agent prompts for this
        factory, not in active or already queued runs. Keep guidance specific and free of secrets.
      </Info>
      {items.map((v, i) => (
        <div className="row" key={i}>
          <textarea
            aria-label={'Lesson ' + (i + 1)}
            rows={2}
            maxLength={1800}
            value={v}
            onChange={(e) => setItems(items.map((s, k) => (k === i ? e.target.value : s)))}
          />
          <IconButton
            icon={Trash2}
            label="Remove lesson"
            onClick={() => setItems(items.filter((_, k) => k !== i))}
          />
        </div>
      ))}
      {items.length < 12 ? (
        <Field label={suggestion ? 'Proposed lesson' : 'Add a lesson'}>
          <textarea
            rows={4}
            maxLength={1800}
            value={text}
            onChange={(e) => set(e.target.value)}
            placeholder="For shipping changes, always check just below and exactly at the threshold."
          />
        </Field>
      ) : (
        <p>Remove a lesson before adding a new one.</p>
      )}
      <small>{items.length} of 12 saved</small>
    </Dialog>
  );
}
function compareFactory(old, latest, snap, config) {
  if (!latest) return 'Not present in the current workspace';
  const a = allNodes(old),
    b = allNodes(latest);
  const edits = a
    .filter((n) => byId(b, n.id) && JSON.stringify(n) !== JSON.stringify(byId(b, n.id)))
    .map((n) => n.name);
  const removed = a.filter((n) => !byId(b, n.id)).length,
    added = b.filter((n) => !byId(a, n.id)).length;
  return [
    '+' + added + ' / −' + removed + ' nodes',
    edits.length ? 'Edited: ' + edits.join(', ') : '',
    JSON.stringify(old.edges) !== JSON.stringify(latest.edges) ? 'Routes changed' : '',
    JSON.stringify(old.lessons || []) !== JSON.stringify(latest.lessons || []) ? 'Lessons changed' : '',
    ['tokenBudget', 'reviewReserve', 'maxRepairs', 'requireApproval', 'fullVerification', 'repair'].some((k) => old[k] !== latest[k])
      ? 'Policy changed'
      : '',
    a.some(
      (n) =>
        n.agentId &&
        JSON.stringify(byId(snap.agents, n.agentId)) !== JSON.stringify(byId(config.agents, n.agentId)),
    )
      ? 'Agent profiles changed'
      : '',
    old.source !== latest.source || old.ref !== latest.ref ? 'Source changed' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export function Versions({ factory, config, close, save }) {
  const [versions, set] = useState([]),
    [chosen, pick] = useState(config.revision),
    [snap, view] = useState(null),
    [fid, select] = useState(factory.id),
    [label, setLabel] = useState(''),
    [error, problem] = useState('');
  useEffect(() => {
    api('versions')
      .then(set)
      .catch((e) => problem(e.message));
  }, []);
  useEffect(() => {
    let valid = true;
    view(null);
    api('versions/' + chosen)
      .then((v) => {
        if (!valid) return;
        view(v.config);
        setLabel(v.label || '');
        select(byId(v.config.factories, factory.id)?.id || v.config.factories[0].id);
      })
      .catch((e) => problem(e.message));
    return () => {
      valid = false;
    };
  }, [chosen]);
  const previous = snap && byId(snap.factories, fid);
  return (
    <Dialog
      title="Version history"
      wide
      subtitle="Every saved change creates a snapshot. Restore as a separate factory with independent roles."
      close={close}
      onSave={() => {
        const { next, id } = forkVersion(config, snap, fid);
        return save(next, id);
      }}
      disabled={!previous}
      saveLabel="Restore as copy"
    >
      <Problem message={error} />
      <Field label="Workspace snapshot">
        <select value={chosen} onChange={(e) => pick(Number(e.target.value))}>
          {versions.map((v) => (
            <option key={v.revision} value={v.revision}>
              v{v.revision} · {v.label || stamp(v.time)} {v.revision === config.revision ? ' · Current' : ''}
            </option>
          ))}
        </select>
      </Field>
      <div className="row">
        <input
          placeholder="Name this version…"
          aria-label="Version name"
          maxLength={80}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button
          type="button"
          disabled={!label.trim()}
          onClick={() =>
            api('versions', { revision: chosen, label })
              .then(set)
              .catch((e) => problem(e.message))
          }
        >
          <BookMarked />
          Label version
        </button>
      </div>
      {previous && (
        <>
          <Field label="Factory to restore">
            <select value={fid} onChange={(e) => select(e.target.value)}>
              {snap.factories.map((f) => (
                <option value={f.id} key={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </Field>
          <Info>
            Since v{chosen}: {compareFactory(previous, byId(config.factories, fid), snap, config)}
          </Info>
          <div className="version-grid">
            {previous.layers.map((l) => (
              <div key={l.id}>
                <small>{l.name}</small>
                <span>{l.nodes.map((n) => n.name).join(' + ') || 'Empty'}</span>
              </div>
            ))}
          </div>
          <details>
            <summary>Inspect frozen agent profiles</summary>
            {snap.agents
              .filter((a) => allNodes(previous).some((n) => n.agentId === a.id))
              .map((a) => (
                <div key={a.id}>
                  <h4>
                    {a.name} · {a.access} · {a.model || 'Default'}
                  </h4>
                  <p>{a.prompt}</p>
                </div>
              ))}
          </details>
        </>
      )}
    </Dialog>
  );
}
export function Blocks({ config, factory, save, close }) {
  const layers = factory.layers.slice(1, -1);
  const [name, setName] = useState(''),
    [start, setStart] = useState(1),
    [end, setEnd] = useState(layers.length || 1);
  const [before, choose] = useState(
    factory.layers.find((l) => l.nodes[0]?.type === 'gate')?.id || factory.layers.at(-1).id,
  );
  const [err, setErr] = useState('');
  const safe = async (fn) => {
    try {
      await fn();
    } catch (e) {
      setErr(e.message);
    }
  };
  return (
    <Dialog
      wide
      title="Reusable blocks"
      close={close}
      subtitle="Capture work layers with their profiles and internal connections."
    >
      <Problem message={err} />
      <Field label="Insert before">
        <select value={before} onChange={(e) => choose(e.target.value)}>
          {factory.layers.slice(1).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </Field>
      {factory.edges && (
        <Info>
          Manual wiring: connect the inserted block to its neighbors after adding it. External context and repair
          links are not copied.
        </Info>
      )}
      {(config.blocks || []).map((b) => (
        <div key={b.id} className="row">
          <Boxes />
          <div>
            <b>{b.name}</b>
            <p>{b.layers.map((l) => l.name).join(' → ')}</p>
          </div>
          <span className="spacer" />
          <button type="button" onClick={() => safe(() => save(insertBlock(config, factory.id, b.id, before)))}>
            <Plus />
            Insert
          </button>
          <IconButton
            icon={Trash2}
            label="Remove saved block"
            onClick={() => safe(() => save({ ...config, blocks: config.blocks.filter((x) => x.id !== b.id) }))}
          />
        </div>
      ))}
      {layers.length > 0 && (
        <>
          <hr />
          <h4>Save layers from {factory.name}</h4>
          <div className="cols">
            {['First layer', 'Last layer'].map((s, k) => (
              <Field key={s} label={s}>
                <select value={k ? end : start} onChange={(e) => (k ? setEnd : setStart)(Number(e.target.value))}>
                  {layers.map((l, i) => (
                    <option value={i + 1} key={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <div className="row">
            <input
              aria-label="Block name"
              placeholder="Reusable verification…"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="button"
              className="primary"
              onClick={() => safe(() => save(saveBlock(config, factory, name, start, end)))}
            >
              Save block
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
