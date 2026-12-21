import { useEffect, useState } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { observationDraft, observationKinds, observationSummary } from '../shared/observations.mjs';
import { api, Dialog, Field, Info, Problem, stamp, Toggle } from './common';
import './observations.css';

const example = '{"source":"web","key":"search","kind":"latency","value":450,"threshold":300,"at":"2026-01-01T12:00:00Z"}';

function Observation({ item, factory, busy, submit, onDraft }) {
  const draft = observationDraft(item);
  return (
    <section className="observation" aria-label={item.source + ' ' + item.key}>
      <div>
        <div className="observation-heading">
          <strong>{item.key}</strong>
          <small>{item.source} · {observationKinds[item.kind]}</small>
          {item.reopened && !item.dismissed && <b>Reopened</b>}
        </div>
        <p>{observationSummary(item)}</p>
        <small>{item.count} occurrence{item.count !== 1 && 's'} · {item.samples} sample{item.samples !== 1 && 's'}
          {' · '}{item.first !== item.last && stamp(item.first) + ' – '}{stamp(item.last)}</small>
        {!item.dismissed && <details>
          <summary>Suggested work</summary>
          <p>{draft.brief}</p>
          <p>{draft.criteria}</p>
        </details>}
      </div>
      {!item.dismissed ? <div className="observation-controls">
        <button type="button" disabled={busy} onClick={() => submit({
          action: 'dismiss', id: item.id, samples: item.samples,
        })}>Dismiss</button>
        <button type="button" className="primary" disabled={busy || !factory}
          onClick={() => onDraft(draft, factory)}>Plan fix <ArrowRight /></button>
      </div> : <small>Dismissed {stamp(item.dismissed)}</small>}
    </section>
  );
}

export function Observations({ close, onDraft, config }) {
  const [data, setData] = useState();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [factoryId, setFactory] = useState('');
  const factories = config.factories.filter(f => f.source && !f.fullVerification);
  const factory = factories.find(f => f.id === factoryId);
  const active = data?.items.filter(item => !item.dismissed) || [];
  const dismissed = data?.items.filter(item => item.dismissed) || [];
  async function submit(request) {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await api('observations', request);
      setData(result);
      if (request?.action === 'import') setText('');
      if (request?.action === 'import' || request?.action === 'refresh')
        setMessage(result.imported + ' fault samples · ' + result.healthy +
          ' within limits · ' + result.ignored + ' duplicates ignored');
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  }
  useEffect(() => { submit(); }, []);
  const card = item => <Observation key={item.id} {...{item, busy, submit, onDraft, factory}} />;
  return (
    <Dialog title="Observations" wide close={close}
      subtitle="Local CI and runtime summaries. Imports create suggestions only, never queued work.">
      <div className="observation-heading">
        <strong>{active.length} open</strong>
        <small>{data?.total || 0} samples received · {dismissed.length} dismissed</small>
        <button type="button" disabled={busy} onClick={() => submit({ action: 'refresh' })}>
          <RefreshCw /> Refresh
        </button>
      </div>
      <Problem message={error} />
      {!!data?.errors && <Problem message="Some inbox files were unreadable, invalid or over the limit. Use up to 32 files, each with up to 64 rows and 64 KiB." />}
      {message && <div role="status"><Info>{message}</Info></div>}
      <details className="observation-input">
        <summary>Import summaries or watch a local folder</summary>
        <Field label="Newline-delimited JSON" hint="One sanitized event per line. Use short lowercase aliases. Do not include raw logs, customer data or credentials.">
          <textarea rows={4} maxLength={65536} placeholder={example} value={text} disabled={busy}
            onChange={e => setText(e.target.value)} />
        </Field>
        <button type="button" disabled={!text.trim() || busy} onClick={() => submit({ action: 'import', text })}>
          Import summaries
        </button>
        <details>
          <summary>Event format</summary>
          <code>{example}</code>
          <p>Include source, key, kind and UTC at. An optional stable id deduplicates retries.
            Count defaults to one. Only normalized observations are saved.</p>
          <ul>
            <li><b>ci</b>: status “failed” or “passed”. <b>error</b>: a runtime failure.</li>
            <li><b>latency</b>: value above threshold in milliseconds.</li>
            <li><b>regression</b>: value and threshold, with direction “above” or “below”.</li>
          </ul>
          <p>Dismissed items reopen on a newer failure. Healthy readings never claim a fix.
            Up to 128 groups and the latest 4,096 sample fingerprints are retained.</p>
        </details>
        <fieldset disabled={busy || !data}>
          <Toggle label="Watch local summaries" value={!!data?.enabled}
            set={enabled => submit({ action: 'watch', enabled })}
            hint="Check .local/observations/inbox/ for .json or .ndjson files every 15 seconds while Foundry runs. Files remain there until you move them. Refresh to see results." />
        </fieldset>
      </details>
      {!!active.length && (factories.length ?
        <Field label="Target factory for drafts" hint={factory ?
          factory.source + ' · ' + (factory.ref || 'HEAD') : 'Choose a matching checkout before planning a fix.'}>
          <select value={factoryId} onChange={e => setFactory(e.target.value)}>
            <option value="">Choose a project…</option>
            {factories.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </Field> : <Info>Create a local Git factory before planning work from observations.</Info>)}
      {active.map(card)}
      {data && !active.length && <Info>No open faults. Import a failing CI check, runtime error or measurement outside its threshold.</Info>}
      {!!dismissed.length && <details className="observation-input">
        <summary>Dismissed · {dismissed.length}</summary>
        {dismissed.map(card)}
      </details>}
    </Dialog>
  );
}
