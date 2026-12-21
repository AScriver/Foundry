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
import { strategies, preventionInstruction } from '../shared/prevention.mjs';
import { normalizeScope } from '../shared/scope.mjs';
import { verificationPlan } from '../shared/verification.mjs';
import './improvements.css';

const icons = {
  budget: Gauge,
  exploration: ScanSearch,
  telemetry: Activity,
  rework: RotateCcw,
  wait: Clock3,
  setup: Wrench,
};
const stages = ['Evidence', 'Task', 'Run', 'Local branch', 'Integration'];
const scopes = { project: 'Project', self: 'Foundry', sample: 'Example' };
const statusText = (status) => ({
  closed: 'Operator assessment', integrated: 'Integration checked', verified: 'Regression verified',
}[status] || status.replaceAll('-', ' '));

function Progress({ status, scope }) {
  if (status === 'dismissed') return null;
  const progress =
    ['verified','integrated'].includes(status) || (scope !== 'project' && status === 'closed')
      ? 5
      : status === 'branch-ready' || status === 'closed'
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
          {index === 4 && scope !== 'project' ? 'Assessment' : label}
        </li>
      ))}
    </ol>
  );
}

function HostConsent({ profile, revision, trusted, setTrusted }) {
  return (
    <div className="im-record">
      <strong>Trusted host verification</strong>
      {verificationPlan(profile).map((line, i) => <code key={i}>{line}</code>)}
      <label className="im-confirm">
        <input type="checkbox" checked={trusted} onChange={e => setTrusted(e.target.checked)} />
        Run this project’s code outside the worker sandbox on this computer at {revision.slice(0,12)}.
      </label>
    </div>
  );
}

function ProfileBaseline({ factory, authorized, authorize }) {
  const [revision, setRevision] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function scan() {
    setBusy(true);
    setError('');
    authorize('');
    setRevision('');
    try {
      const result = await api('preflight', { factory });
      if (!result.ok || !result.revision) throw Error(result.errors?.join(' ') || 'Review the project preflight.');
      setRevision(result.revision);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <>
    <button onClick={scan} disabled={busy}>{busy ? 'Scanning…' : 'Inspect baseline revision'}</button>
    <Problem message={error} />
    {revision && <HostConsent profile={factory.verification} revision={revision}
      trusted={authorized === revision} setTrusted={v => authorize(v ? revision : '')} />}
  </>;
}

function IntegrationCheck({ item, act, busy }) {
  const [target, setTarget] = useState(null);
  const [guard, setGuard] = useState('');
  const [trusted, setTrusted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = { id: item.id, version: item.version, runId: item.runId, patchId: item.patchId };
  const profile = item.task.verification;
  async function inspect() {
    setLoading(true);
    setError('');
    setTrusted(false);
    setGuard('');
    setTarget(null);
    try { setTarget(await api('improvements', { ...request, action: 'inspectIntegration' })); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }
  return (
    <fieldset disabled={busy || loading}>
      <b>Did the change land?</b>
      <small>Merge the reviewed commit into the original target separately. Checking it here never performs a merge.</small>
      <button onClick={inspect}>{loading ? 'Inspecting…' : 'Inspect integration'}</button>
      <Problem message={error} />
      {target && <>
        <div className="im-record">
          <b>{target.branch} · {target.revision.slice(0, 12)}</b>
          <small>{target.files} reviewed file(s) still match. Rerun the frozen baseline on this commit.</small>
          {target.commands.map((argv, i) => <code key={i}>{JSON.stringify(argv)}</code>)}
        </div>
        {!!target.guards.length && <label>
          Optional regression proof
          <select value={guard} onChange={e => setGuard(e.target.value)}>
            <option value="">Check integration only</option>
            {target.guards.map(path => <option key={path} value={path}>{path}</option>)}
          </select>
          <small>Run the selected Node test with read-only Node permissions. Require an assertion failure on the
            original code and the same named test passing on the reviewed patch and integrated target.</small>
        </label>}
        {profile && <HostConsent profile={profile} revision={target.revision} trusted={trusted} setTrusted={setTrusted} />}
        <button className="primary" disabled={!!profile && !trusted}
          onClick={() => act('verifyIntegration', { ...request, guard, trustHost: trusted, expectedRevision: target.revision })}>
          {guard ? 'Verify integration & replay regression' : 'Rerun integrated checks'}
        </button>
      </>}
    </fieldset>
  );
}

function IntegrationReceipt({ proof }) {
  return (
    <div className="im-validation">
      <CircleCheck size={18} />
      <div>
        <strong>{proof.branch} · {proof.revision.slice(0,12)} · {proof.files} matching file(s)</strong>
        <small>A passing suite reported {proof.passed} tests. {proof.guard
          ? proof.guard.path + ': ' + proof.guard.reproduced + ' assertion failure(s) reproduced before, then passed.'
          : 'No before/after regression proof recorded.'} Not deployment evidence.</small>
      </div>
    </div>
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
  const { brief, criteria, prevention, version, conflict } = draftState(item, draft);
  function edit(fields) {
    const next = { brief, criteria, prevention, version, ...fields };
    setDraft(next.brief === item.brief && next.criteria === item.criteria &&
      JSON.stringify(next.prevention) === JSON.stringify(item.prevention) ? null : next);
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
      (!item.projectId || item.projectId === f.projectId) &&
      f.requireApproval &&
      (project ? !f.fullVerification && f.source === item.source && f.ref === item.ref &&
        JSON.stringify(normalizeScope(f.scope)) === JSON.stringify(normalizeScope(item.gitScope)) : f.fullVerification),
  );
  const chosen = targets.find((f) => f.id === target);
  const [consent, setConsent] = useState(null);
  const key = [target, config.revision, item.version].join(':');
  const authorized = consent?.key === key ? consent.revision : '';
  const validPlan = !prevention || !!prevention.invariant.trim();
  async function act(action, fields) {
    setConsent(null);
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
                {item.source} · {item.ref || 'HEAD'}{item.gitScope?.length ? ' · ' + item.gitScope.join(', ') : ''}
              </bdi>
            </small>
          )}
        </div>
        <strong className="im-stage" data-status={item.status}>
          {statusText(item.status)}
        </strong>
      </div>
      {!sample && <Progress status={item.status} scope={item.scope} />}
      {item.resolution?.note && (
        <div className="im-record">
          <strong>Operator assessment</strong> · {item.resolution.note}
          {project && !item.resolution.integration && <small>No integration or regression proof recorded.</small>}
        </div>
      )}
      {item.resolution?.integration && <IntegrationReceipt proof={item.resolution.integration} />}
      {project && item.history.some(h => h.resolution?.integration) &&
        <small>New evidence in this category reopened the finding. Compare the cases before assuming the same defect.</small>}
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
          Previous {statusText(h.resolution?.status || 'attempt')} {h.resolution?.note}
          {h.resolution?.receipt?.branch}{' '}
          {(h.runId || h.resolution?.runId) && runLink(h.runId || h.resolution.runId, 'Previous candidate')}
          {h.brief && (
            <details>
              <summary>Previous task</summary>
              <p>{h.brief}</p>
              <p>{h.criteria}</p>
              {h.prevention && <p>{preventionInstruction(h.prevention)}</p>}
              {h.resolution?.integration && <IntegrationReceipt proof={h.resolution.integration} />}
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
            {item.prevention && <p>{preventionInstruction(item.prevention)}</p>}
          </details>
          {item.editable && (
            <button disabled={busy} onClick={() => setDraft({ brief, criteria, prevention, version: item.version })}>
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
                  Inspect the source run first. Agents receive your plan, brief and criteria, not the source logs.
                </small>
              )}
              {project && prevention && <>
                <label>Prevention strategy
                  <select value={prevention.strategy}
                    onChange={e => edit({ prevention: { ...prevention, strategy: e.target.value } })}>
                    {strategies.map(([value, title], i) =>
                      <option key={value} value={value}>{i + 1}. {title}</option>)}
                  </select>
                  <small>{strategies.find(([value]) => value === prevention.strategy)?.[2]}</small>
                </label>
                <label>Invariant to protect
                  <textarea rows={2} maxLength={800} value={prevention.invariant}
                    onChange={e => edit({ prevention: { ...prevention, invariant: e.target.value } })} />
                </label>
                {validPlan && <details>
                  <summary>Instructions added to the task</summary>
                  <p>{preventionInstruction(prevention)}</p>
                </details>}
              </>}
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
            {!sample && <button disabled={!validPlan} onClick={() => act('save', { brief, criteria, prevention })}>Save draft</button>}
            <button className="ghost" onClick={() => act('dismiss')}>
              Dismiss
            </button>
          </div>
          {!sample && (
            <>
              <label>
                Implementation factory
                <select value={chosen?.id || ''} onChange={(e) => { setConsent(null); choose(e.target.value); }}>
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
                  ? 'Match the repository, ref and snapshot scope. Require patch checks, passing tests, blocking review and approval. Inventory alone does not count.'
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
              {chosen?.verification && <ProfileBaseline key={key} factory={chosen} authorized={authorized}
                authorize={revision => setConsent({ key, revision })} />}
              <small>
                {running
                  ? 'Pause the queue first.'
                  : 'Runs preflight and baseline now. Live work may spend tokens when started separately.'}
              </small>
              <button
                className="primary"
                disabled={running || !chosen || !brief.trim() || !criteria.trim() || !validPlan || (!!chosen.verification && !authorized)}
                onClick={() => act('queue', { factoryId: target, revision: config.revision, brief, criteria, prevention,
                  ...(chosen.verification ? { trustHost: true, expectedRevision: authorized } : {}) })}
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
          {item.prevention && <p>{preventionInstruction(item.prevention)}</p>}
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
      {!conflict && project && ['branch-ready','closed'].includes(item.status) &&
        item.receipt?.commit && item.task?.targetBranch && (
        <IntegrationCheck key={item.version} {...{ item, act, busy }} />
      )}
      {project && ['branch-ready','closed'].includes(item.status) && !item.task?.targetBranch &&
        <small>Machine verification requires a local integration branch recorded when this task was queued.</small>}
      {!conflict && item.status === 'branch-ready' && (
        <fieldset disabled={busy}>
          <label>
            Operator assessment · does not prove integration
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
            Record assessment & close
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
            : busy === 'verifyIntegration'
              ? 'Checking the original target, patch and behavioral evidence…'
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
                      {scopes[item.scope]} · {statusText(item.status)} · {item.count}{' '}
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
