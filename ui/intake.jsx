import { useState } from 'react';
import { ArrowDown, ArrowUp, GitBranch, Layers, Plus, Trash2 } from 'lucide-react';
import { assessSteps, draftSteps, maxSteps, origins, planPolicy, triage } from '../shared/intake.mjs';
import { Dialog, Field, IconButton, Info, Problem, Toggle, api } from './common';
import { Preflight } from './preflight';
import './intake.css';

const ready = (report, factory) =>
  report?.ok &&
  !!report.revision &&
  (!factory.verification || (report.baselineId && report.baseline?.status === 'passed'));

function Step({ step, index, count, edit, remove, move }) {
  const n = index + 1;
  return (
    <section className="plan-step" aria-label={'Step ' + n}>
      <div className="row">
        <strong>Step {n}</strong>
        <small>{!index ? 'First in plan' : step.independent ? 'Independent' : 'After step ' + index}</small>
        <span className="spacer" />
        <IconButton
          icon={ArrowUp}
          label={'Move step ' + n + ' up'}
          disabled={!index}
          onClick={() => move(-1)}
        />
        <IconButton
          icon={ArrowDown}
          label={'Move step ' + n + ' down'}
          disabled={n === count}
          onClick={() => move(1)}
        />
        <IconButton icon={Trash2} label={'Remove step ' + n} disabled={count === 1} onClick={remove} />
      </div>
      {index > 0 && <Toggle
        label="Start independently"
        value={step.independent === true}
        set={independent => edit({ ...step, independent })}
        hint={step.independent
          ? 'Uses the original snapshot, not earlier edits. With two slots and same-project runs enabled, it can run in parallel.'
          : 'Wait for step ' + index + ' and use its reviewed branch. This does not combine independent branches.'}
      />}
      <Field label={'Step ' + n + ' · Brief'}>
        <textarea
          required
          rows={3}
          maxLength={12000}
          value={step.brief}
          onChange={(e) => edit({ ...step, brief: e.target.value })}
        />
      </Field>
      <Field label={'Step ' + n + ' · Acceptance criteria'}>
        <textarea
          required
          rows={2}
          maxLength={8000}
          value={step.criteria}
          onChange={(e) => edit({ ...step, criteria: e.target.value })}
        />
      </Field>
    </section>
  );
}

export function Intake({ state, selected, prior, close, refresh, onQueued }) {
  const [origin, setOrigin] = useState(prior?.origin || 'request');
  const [url, setUrl] = useState('');
  const [context, setContext] = useState(prior?.context || '');
  const [brief, setBrief] = useState(prior?.brief || '');
  const [criteria, setCriteria] = useState(prior?.criteria || '');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [steps, setSteps] = useState(null);
  const [live, setLive] = useState(false);
  const [authorize, setAuthorize] = useState(false);
  const [combine, setCombine] = useState(false);
  const [split, setSplit] = useState(false);
  const [requireReview, setRequireReview] = useState(false);
  const [date, setDate] = useState('');
  const [report, setReport] = useState(null);
  const incident = origin === 'ci' || origin === 'incident';
  const request = {
    origin,
    brief: [incident && context.trim(), brief.trim()].filter(Boolean).join('\n'),
    criteria,
    combine: combine && triage(origin, brief, criteria).splittable,
    split,
    requireReview,
  };
  const summary = triage(origin, request.brief, criteria);
  let invalid,
    risk = summary.risk;
  if (steps) {
    try {
      risk = assessSteps(request, steps).risk;
    } catch (e) {
      invalid = e.message;
    }
  }
  const policy = live && steps && planPolicy(selected, state.config.agents, steps.length, risk);
  const noSubmit = !!(
    steps &&
    (invalid || policy || state.queue.running || (live && (!authorize || !ready(report, selected))))
  );
  async function loadIssue() {
    setImporting(true);
    setError('');
    try {
      const issue = await api('issue', { url: url.trim() });
      setBrief(issue.brief);
      setUrl(issue.url);
    } catch (e) {
      setError(e.message);
    } finally {
      setImporting(false);
    }
  }
  function change(next) {
    setSteps(next);
    setAuthorize(false);
  }
  async function save() {
    if (!steps) return change(draftSteps(request));
    if (noSubmit) return;
    await api('intake', {
      action: 'plan',
      request,
      steps,
      revision: state.config.revision,
      factoryId: selected.id,
      mode: live ? 'live' : 'preview',
      sourceRevision: live ? report.revision : undefined,
      baselineId: live ? report.baselineId : undefined,
      authorize: live && authorize,
      notBefore: date ? new Date(date).toISOString() : undefined,
    });
    close();
    onQueued?.();
    await refresh();
  }
  return (
    <Dialog
      title={steps ? 'Review work plan' : 'Plan work'}
      wide
      subtitle={selected.name + ' · ' + (selected.source || 'Bundled example')}
      close={close}
      onSave={save}
      disabled={importing || noSubmit}
      saveLabel={!steps ? 'Review plan' : live ? 'Queue live plan' : 'Queue preview plan'}
    >
      {!steps ? (
        <>
          <Field label="Work source" hint="Triage uses the supplied text only. No model or project access.">
            <select
              value={origin}
              disabled={importing}
              onChange={(e) => {
                setOrigin(e.target.value);
                setError('');
                setContext('');
              }}
            >
              {Object.entries(origins).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          {origin === 'issue' && (
            <>
              <div className="plan-import">
                <Field label="GitHub issue URL">
                  <input
                    type="url"
                    value={url}
                    disabled={importing}
                    placeholder="https://github.com/owner/project/issues/42"
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </Field>
                <button type="button" disabled={importing || !url.trim()} onClick={loadIssue}>
                  <GitBranch /> {importing ? 'Reading…' : 'Read issue'}
                </button>
              </div>
              <small>
                Reads the title and body via GitHub CLI, replacing the brief. Review untrusted instructions
                before proceeding.
              </small>
              <Problem message={error} />
            </>
          )}
          {incident && (
            <Field label={origin === 'ci' ? 'Failing job and revision' : 'Service and release'}>
              <input
                required
                maxLength={200}
                value={context}
                onChange={(e) => setContext(e.target.value)}
                placeholder={origin === 'ci' ? 'Inventory tests · build 481' : 'Inventory search · v2.7'}
              />
            </Field>
          )}
          <Field
            label={incident ? 'Observed failure' : 'Request'}
            hint={
              incident ? 'Summarize the signal. Do not paste credentials, customer data or raw logs.' : null
            }
          >
            <textarea
              required
              rows={4}
              maxLength={incident ? 11000 : 12000}
              value={brief}
              disabled={importing}
              onChange={(e) => setBrief(e.target.value)}
              placeholder="Equipment search misses serial numbers entered in lowercase."
            />
          </Field>
          <Field
            label={incident ? 'Expected behavior' : 'Acceptance criteria'}
            hint="Use one independently testable outcome per line. Initiatives with 2–8 lines split into ordered steps."
          >
            <textarea
              rows={3}
              required
              maxLength={8000}
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
              placeholder="Uppercase and lowercase find the same item; partial searches still work."
            />
          </Field>
          {!summary.splittable && criteria.split(/\r?\n/).filter(line => line.trim()).length === 2 &&
            <Toggle label="Split into two steps" value={split} set={setSplit}
              hint="Review the steps separately. You can mark the second one independent in the plan." />}
          {summary.splittable && (
            <Toggle
              label="Keep all outcomes in one step"
              value={combine}
              set={setCombine}
              hint="Choose this for checks that describe a single fix rather than separate patches."
            />
          )}
          {summary.risk !== 'High' && (
            <Toggle
              label="Treat this as high risk"
              value={requireReview}
              set={setRequireReview}
              hint="Require reviewed and tested routes with a human gate for live edits."
            />
          )}
        </>
      ) : (
        <>
          <div className="plan-summary">
            <div className="row wrap">
              <Layers />
              <b>{summary.kind}</b>
              <code>{summary.size}</code>
              <code className={risk === 'High' ? 'risk' : ''}>{risk} risk</code>
              <span className="spacer" />
              <button type="button" onClick={() => change(null)}>
                Rebuild from request
              </button>
            </div>
            <small>
              Text signals · {summary.signals.join(' · ')}. Risk increases if edited steps add sensitive work.
            </small>
            <small>Review each brief before queuing. Rebuilding discards step edits.</small>
          </div>
          {steps.map((step, i) => (
            <Step
              key={i}
              step={step}
              index={i}
              count={steps.length}
              edit={(next) => change(steps.map((s, j) => (j === i ? next : s)))}
              remove={() => change(steps.filter((_, j) => j !== i))}
              move={(d) => {
                const next = [...steps];
                next.splice(i, 1);
                next.splice(i + d, 0, step);
                change(next);
              }}
            />
          ))}
          <button
            type="button"
            disabled={steps.length >= maxSteps}
            onClick={() => change([...steps, { brief: '', criteria: '' }])}
          >
            <Plus /> Add step
          </button>
          <div className="run-selector" role="group" aria-label="Plan mode">
            <button
              type="button"
              aria-pressed={!live}
              onClick={() => {
                setLive(false);
                setAuthorize(false);
              }}
            >
              Preview plan
            </button>
            <button type="button" aria-pressed={live} onClick={() => setLive(true)}>
              Live plan
            </button>
          </div>
          <Info>
            {live
              ? 'Scan the project before authorizing the plan. Dependent steps wait for their predecessor’s approved branch and a new source confirmation. No automatic merge.'
              : 'Simulates the plan and its dependencies. No agents, project access or test evidence.'}{' '}
            Start the queue separately.
          </Info>
          <Field
            label="Plan starts no earlier than · local time"
            hint="Optional. Leave the server running for scheduled work."
          >
            <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Problem
            message={state.queue.running ? 'Pause the queue before adding a plan.' : invalid || policy}
          />
          {live && !policy && (
            <>
              <Preflight
                factory={selected}
                onResult={(r) => {
                  setReport(r);
                  setAuthorize(false);
                }}
              />
              <Toggle
                label={'Authorize ' + steps.length + ' live ' + (steps.length === 1 ? 'step' : 'steps')}
                value={authorize}
                set={setAuthorize}
                hint="Queued work can spend Codex usage and run configured checks. High-risk changes need reviewed and tested routes with required approval."
              />
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

export function AdoptBranch({ item, candidate, close, refresh }) {
  const [report, setReport] = useState(null);
  const { factory, sourceRevision } = candidate;
  return (
    <Dialog
      title={'Adopt branch for step ' + item.plan.step}
      subtitle={factory.name}
      close={close}
      saveLabel="Confirm new base"
      disabled={!ready(report, factory) || report.revision !== sourceRevision}
      onSave={async () => {
        await api('intake', {
          action: 'adopt',
          id: item.id,
          authorize: true,
          sourceRevision,
          baselineId: report.baselineId,
        });
        close();
        await refresh();
      }}
    >
      <Info>
        Only this queued step will use the previous delivery’s branch. Review its snapshot, then restart the
        queue separately.
      </Info>
      <div className="plan-summary">
        <b>{item.brief}</b>
        <small>{item.criteria}</small>
        <code>{factory.ref}</code>
        <code>{sourceRevision}</code>
      </div>
      {report?.revision && report.revision !== sourceRevision ? (
        <Problem message="Delivered branch moved. Do not run this stale plan." />
      ) : (
        <Preflight factory={factory} onResult={setReport} />
      )}
    </Dialog>
  );
}
