import {
  Gauge,
  ScanSearch,
  Activity,
  RotateCcw,
  CircleCheck,
  Clock3,
  Wrench,
  AlertCircle,
  ChevronRight,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, duration, Problem, stamp } from './common';
import { draftState, validationNote } from './improvement-draft.mjs';
import './improvements.css';

const icons = {
  budget: Gauge,
  exploration: ScanSearch,
  telemetry: Activity,
  rework: RotateCcw,
  wait: Clock3,
  setup: Wrench,
};
const stages = ['Evidence', 'Task', 'Run', 'Local branch', 'Validated'];
const scopes = { project: 'Project', self: 'Foundry', sample: 'Example' };
function Progress({ status }) {
  if (status === 'dismissed') return null;
  const progress =
    status === 'closed'
      ? 5
      : status === 'branch-ready'
        ? 4
        : status === 'eligible'
          ? 3
          : ['running', 'waiting', 'paused', 'queued', 'blocked'].includes(status)
            ? 2
            : 1;
  return (
    <ol className="im-progress" aria-label="Improvement progress">
      {stages.map((label, index) => (
        <li
          key={label}
          className={index < progress ? 'done' : index === progress ? 'next' : ''}
          aria-current={index === progress ? 'step' : undefined}
        >
          {index < progress && <CircleCheck size={14} aria-label="Complete" />}
          {label}
        </li>
      ))}
    </ol>
  );
}

function Measures({ outcome, metrics: m }) {
  return (
    <span className="im-measures">
      {outcome} · {m.tokens?.toLocaleString() ?? 'unknown'} tokens{m.partial && ' (partial)'}
      {' · '}
      {duration(m.workMs)} work · {duration(m.waitMs)} waiting
    </span>
  );
}

function Finding({ item, config, select, submit, busy, running }) {
  const [draft, setDraft] = useState(null);
  const { brief, criteria, version, conflict } = draftState(item, draft);
  function edit(fields) {
    const next = { brief, criteria, version, ...fields };
    setDraft(next.brief === item.brief && next.criteria === item.criteria ? null : next);
  }
  const latest = [...item.evidence].sort((a, b) => b.finished.localeCompare(a.finished))[0];
  const [target, choose] = useState('');
  const [destination, setDestination] = useState(null);
  const branch =
    destination && destination.runId === item.runId
      ? destination.name
      : 'foundry/' + (item.runId || '').slice(0, 12);
  const [validation, validate] = useState(null);
  const note = validationNote(item, validation);
  const project = item.scope === 'project';
  const sample = item.scope === 'sample';
  const targets = config.factories.filter(
    (f) =>
      f.source &&
      f.requireApproval &&
      (project ? !f.fullVerification && f.source === item.source && f.ref === item.ref : f.fullVerification),
  );
  const chosen = targets.find((f) => f.id === target);
  async function act(action, fields) {
    if (await submit({ action, id: item.id, version: item.version, ...fields })) setDraft(null);
  }
  const runLink = (id, label) => (
    <button className="ghost" onClick={() => select(id)} title={id}>
      {label} {id.slice(0, 8)} →
    </button>
  );
  return (
    <article className="an-card an-panel im-finding" aria-labelledby={'title-' + item.id}>
      <div className="an-line">
        <div>
          <small>
            {scopes[item.scope]} · {item.factoryName} · {item.count} live {item.count === 1 ? 'run' : 'runs'}
          </small>
          <h3 id={'title-' + item.id}>{item.title}</h3>
          {project && (
            <small title={item.source}>
              <bdi>
                {item.source} · {item.ref || 'HEAD'}
              </bdi>
            </small>
          )}
        </div>
        <strong className="im-stage" data-status={item.status}>
          {item.status.replaceAll('-', ' ')}
        </strong>
      </div>
      {!sample && <Progress status={item.status} />}
      {item.resolution?.note && (
        <div className="im-validation">
          <CircleCheck size={18} />
          <span>{item.resolution.note}</span>
        </div>
      )}
      <div className="im-proof">
        <span>{latest?.detail}</span>
        {latest && runLink(latest.id, 'Source')}
      </div>
      <details>
        <summary>Source evidence ({item.count})</summary>
        {[...item.evidence]
          .sort((a, b) => b.finished.localeCompare(a.finished))
          .map((e) => (
            <div className="im-record" key={e.id}>
              <div>
                {runLink(e.id, 'Source')} {stamp(e.finished)}
              </div>
              {e.detail}
              <Measures outcome={e.status} metrics={e.metrics} />
            </div>
          ))}
      </details>
      {item.history.map((h, index) => (
        <div key={index} className="im-record">
          Previous {h.resolution?.status || 'attempt'} {h.resolution?.note}
          {h.resolution?.receipt?.branch}{' '}
          {(h.runId || h.resolution?.runId) && runLink(h.runId || h.resolution.runId, 'Previous candidate')}
          {h.brief && (
            <details>
              <summary>Previous task</summary>
              <p>{h.brief}</p>
              <p>{h.criteria}</p>
            </details>
          )}
          {h.runIds?.map((id) => (
            <span key={id}>{runLink(id, 'Previous candidate')}</span>
          ))}
        </div>
      ))}
      {item.task && (
        <div className="im-record">
          <strong>
            {item.task.factoryName ||
              config.factories.find((f) => f.id === item.task.factoryId)?.name ||
              item.task.factoryId}
          </strong>{' '}
          · v{item.task.revision} · {item.task.sourceRevision.slice(0, 12)}
          {item.runId && (
            <>
              {runLink(item.runId, 'Candidate')}
              <Measures outcome={item.outcome} metrics={item.metrics} />
              <small>Source and candidate tasks differ. Timing and usage are not a speed comparison.</small>
            </>
          )}
          {item.status === 'queued' && <p>Frozen in Queue. Review and start it there.</p>}
          {item.runIds?.map((id) => (
            <span key={id}>{runLink(id, 'Candidate')}</span>
          ))}
          {item.blockers?.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
          {item.status === 'blocked' && item.editable && (
            <p>Review the evidence before authorizing a replacement task.</p>
          )}
        </div>
      )}
      {conflict && (
        <div role="alert">
          <p>
            This finding changed. Your unsaved draft is preserved. Review the latest evidence and saved text before
            continuing.
          </p>
          <details>
            <summary>Latest saved text</summary>
            <p>{item.brief}</p>
            <p>{item.criteria}</p>
          </details>
          {item.editable && (
            <button disabled={busy} onClick={() => setDraft({ brief, criteria, version: item.version })}>
              Keep my draft against latest version
            </button>
          )}
          <button disabled={busy} onClick={() => setDraft(null)}>
            Discard my edits
          </button>
        </div>
      )}
      {item.editable || conflict ? (
        <fieldset disabled={busy || conflict}>
          {sample ? (
            <small>
              The bundled example has no Git destination. Use a local Git project for project improvements.
            </small>
          ) : (
            <>
              {project && (
                <small>
                  Inspect the source run first. Specify the behavior and the boundary to protect. Agents receive
                  your brief and criteria, not the source logs.
                </small>
              )}
              <label>
                {project ? 'Project improvement' : 'Foundry maintenance'} brief
                <textarea
                  rows={4}
                  maxLength={12000}
                  value={brief}
                  onChange={(e) => edit({ brief: e.target.value })}
                />
              </label>
              <label>
                Acceptance criteria
                <textarea
                  rows={4}
                  maxLength={8000}
                  value={criteria}
                  onChange={(e) => edit({ criteria: e.target.value })}
                />
              </label>
            </>
          )}
          <div className="im-actions">
            {!sample && <button onClick={() => act('save', { brief, criteria })}>Save draft</button>}
            <button className="ghost" onClick={() => act('dismiss')}>
              Dismiss
            </button>
          </div>
          {!sample && (
            <>
              <label>
                Implementation factory
                <select value={chosen?.id || ''} onChange={(e) => choose(e.target.value)}>
                  <option value="">
                    {project ? 'Select a factory for this project…' : 'Select a Foundry maintenance factory…'}
                  </option>
                  {targets.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} · {f.source}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {project
                  ? 'Use the same repository and ref, with patch checks, project tests or a project command on code changes, blocking review and approval.'
                  : 'Requires a linked Foundry checkout, full verification, checks, blocking review and approval.'}
              </small>
              {chosen && (
                <details>
                  <summary>Checks · {chosen.name}</summary>
                  {chosen.layers
                    .flatMap((l) => l.nodes)
                    .filter((n) => n.type === 'check')
                    .map((n) => (
                      <p key={n.id}>
                        {n.name}: {n.checks.join(', ')}
                        {n.checks.includes('command') && <code> · {JSON.stringify(n.argv)}</code>}
                      </p>
                    ))}
                </details>
              )}
              <small>
                {running
                  ? 'Pause the queue first.'
                  : 'Runs preflight and baseline now. Live work may spend tokens when started separately.'}
              </small>
              <button
                className="primary"
                disabled={running || !chosen || !brief.trim() || !criteria.trim()}
                onClick={() => act('queue', { factoryId: target, revision: config.revision, brief, criteria })}
              >
                Authorize & queue live task
              </button>
            </>
          )}
        </fieldset>
      ) : (
        <details>
          <summary>Brief and acceptance criteria</summary>
          <p>{item.brief}</p>
          <p>{item.criteria}</p>
        </details>
      )}
      {!conflict && item.status === 'eligible' && (
        <fieldset disabled={busy}>
          <label>
            New local branch · reviewed patch {item.patchId.slice(0, 12)}
            <input value={branch} onChange={(e) => setDestination({ runId: item.runId, name: e.target.value })} />
          </label>
          <button
            className="primary"
            onClick={() => act('promote', { branch, patchId: item.patchId, runId: item.runId })}
          >
            Promote to new local branch
          </button>
        </fieldset>
      )}
      {item.receipt?.commit && (
        <p className="im-receipt">
          Local branch · <code>{item.receipt.branch}</code> · {item.receipt.commit.slice(0, 10)} · Not deployed
        </p>
      )}
      {!conflict && item.status === 'branch-ready' && (
        <fieldset disabled={busy}>
          <label>
            Validation note · required
            <textarea
              value={note}
              maxLength={4000}
              onChange={(e) => validate({ runId: item.runId, commit: item.receipt.commit, note: e.target.value })}
            />
          </label>
          <button
            disabled={!note.trim()}
            onClick={() => act('close', { note, runId: item.runId, patchId: item.patchId })}
          >
            Confirm outcome & close
          </button>
        </fieldset>
      )}
    </article>
  );
}

export function Improvements({ config, select, factory, refresh }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (busy) return;
    let ignore = false,
      timer;
    async function load() {
      try {
        const next = await api('improvements');
        if (!ignore) {
          setData(next);
          timer = setTimeout(load, 10000);
        }
      } catch (e) {
        if (!ignore) setError(e.message);
      }
    }
    load();
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [refresh, busy]);
  async function submit(request) {
    setBusy(request.action);
    setError('');
    try {
      setData(await api('improvements', request));
      return true;
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  const [chosen, choose] = useState('');
  const [scope, filter] = useState('');
  const available = data?.items.filter((i) => !factory || i.factoryId === factory) || [];
  const items = available.filter((i) => !scope || i.scope === scope);
  const current =
    items.find((i) => i.id === chosen) ||
    items.find((i) => i.task && !i.resolution) ||
    items.find((i) => i.task) ||
    items[0];
  return (
    <section className="im-list" aria-label="Improvements">
      <div className="an-line">
        <p className="an-note" role="status">
          {busy === 'queue'
            ? 'Checking identity, preflight and baseline…'
            : busy
              ? 'Updating improvement…'
              : 'Live runs suggest changes. You choose what to queue, promote and validate.'}
        </p>
        <select aria-label="Filter findings by target" value={scope} onChange={(e) => filter(e.target.value)}>
          <option value="">All targets</option>
          <option value="project">Project improvements</option>
          <option value="self">Foundry maintenance</option>
          <option value="sample">Bundled example</option>
        </select>
      </div>
      <Problem message={error} />
      {!data && !error && <p>Loading findings…</p>}
      {data && items.length === 0 && <p>No findings for these live runs.</p>}
      {current && (
        <div className="im-board">
          <nav className="an-card im-inbox" aria-label="Live findings">
            <div className="im-inbox-title">
              <b>Findings</b>
              <small>{items.length} total</small>
            </div>
            {items.map((item) => {
              const Icon = icons[item.kind] || AlertCircle;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => choose(item.id)}
                  aria-pressed={item === current}
                  disabled={!!busy}
                >
                  <Icon size={17} />
                  <span>
                    {item.title}
                    <small>
                      {scopes[item.scope]} · {item.status.replaceAll('-', ' ')} · {item.count}{' '}
                      {item.count === 1 ? 'run' : 'runs'}
                    </small>
                  </span>
                  <ChevronRight size={15} />
                </button>
              );
            })}
          </nav>
          {data.items.map((item) => (
            <div key={item.id} hidden={item !== current}>
              <Finding {...{ item, config, select, submit, busy: !!busy, running: data.running }} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
