import { useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleAlert, Loader, ScanLine, WandSparkles, Terminal } from 'lucide-react';
import { api } from './common';
import { allNodes, checks } from '../shared/blueprint.mjs';
import { repairWorkflow } from '../shared/repair-workflow.mjs';
import { RepairMemory } from './repair-strategy';
import './preflight.css';

const bytes = (count) =>
  count < 1024
    ? count + ' B'
    : count < 1048576
      ? Math.ceil(count / 1024) + ' KiB'
      : (count / 1048576).toFixed(1) + ' MiB';
const commandLine = (argv) => argv.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');

export function Preflight({ factory, onApply, onResult, applyLabel = 'Use suggested checks' }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const serial = useRef(0);
  const notify = useRef(onResult);
  notify.current = onResult;
  const signature = JSON.stringify([
    factory.id, factory.learnRepairs, factory.repairMemoryId,
    factory.repairMode, factory.repair, factory.maxRepairs,
    factory.projectId, factory.source,
    factory.ref,
    factory.scope, repairWorkflow(factory),
    allNodes(factory).filter(n => n.type === 'check').map(n => n.name),
  ]);
  useEffect(() => {
    setReport(null);
    setError('');
    setBusy('');
    notify.current?.(null);
    return () => {
      serial.current++;
    };
  }, [signature]);

  async function scan(baseline) {
    const trustHost = baseline && !!factory.verification;
    if (trustHost && !window.confirm(
      'Trust the selected project and run the displayed steps on this computer? This is not a sandbox.\n' +
      factory.source + '\nCommit ' + report.revision + '\n' +
      report.baselineChecks.flatMap(item => item.plan || []).join('\n')
    )) return;
    const id = ++serial.current;
    setBusy(baseline ? 'baseline' : 'scan');
    setError('');
    notify.current?.({ ok: false, pending: true, errors: [] });
    try {
      const next = await api('preflight', {
        factory,
        baseline,
        trustHost,
        expectedRevision: baseline ? report.revision : undefined,
      });
      if (id !== serial.current) return;
      setReport(next);
      notify.current?.(next);
    } catch (e) {
      if (id !== serial.current) return;
      setReport(null);
      setError(e.message);
      notify.current?.({ ok: false, errors: [e.message] });
    } finally {
      if (id === serial.current) setBusy('');
    }
  }

  async function apply() {
    setBusy('apply');
    setError('');
    const next = structuredClone(factory);
    for (const node of allNodes(next)) {
      const update = report.updates.find((item) => item.id === node.id);
      if (!update) continue;
      node.checks = update.checks;
      if (node.checks.includes('command')) node.argv = update.argv;
      else delete node.argv;
    }
    try {
      await onApply(next);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="preflight" aria-label="Project preflight" aria-busy={!!busy}>
      <div className="pf-header">
        <div>
          <strong>Project preflight</strong>
          <p>Check a temporary snapshot. No AI calls or project code during the scan.</p>
        </div>
        <button type="button" onClick={() => scan(false)} disabled={!!busy}>
          {busy === 'scan' ? <Loader className="spin" /> : <ScanLine />}
          {busy === 'scan' ? 'Scanning…' : report ? 'Rescan' : 'Scan project'}
        </button>
      </div>
      {error && (
        <p className="pf-error" role="alert">
          {error}
        </p>
      )}
      {report && (
        <div className="pf-report" aria-live="polite">
          <div className={'pf-status ' + (report.ok ? 'pf-good' : 'pf-error')}>
            {report.ok ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
            <strong>{report.ok ? 'Snapshot checked' : 'Setup needed'}</strong>
            <span>{report.stacks.join(' · ')}</span>
            {report.revision && <code title={report.revision}>{report.revision.slice(0, 10)}</code>}
          </div>
          {report.errors.map((text, i) => (
            <p key={i} className="pf-error">
              {text}
            </p>
          ))}
          <RepairMemory factory={factory} memory={report.repairMemory} />
          {report.updates.length > 0 && (
            <div className="pf-proposal">
              <strong>Suggested verification</strong>
              {report.updates.map((u) => (
                <div key={u.id}>
                  {u.name}: {u.checks.map((id) => checks[id][0]).join(' · ')}
                  {u.checks.includes('command') && <code>{commandLine(u.argv)}</code>}
                </div>
              ))}
              {onApply ? (
                <button type="button" onClick={apply} disabled={!!busy}>
                  <WandSparkles /> {applyLabel}
                </button>
              ) : (
                <p>Edit the factory to change its checks.</p>
              )}
            </div>
          )}
          {report.warnings.map((text, i) => (
            <p key={i} className="pf-warning">
              {text}
            </p>
          ))}
          {report.revision && (
            <details>
              <summary>
                {report.files.toLocaleString()} files · {bytes(report.bytes)} · Tools & limits
              </summary>
              <div className="pf-tools">
                {report.tools.map((t) => (
                  <code key={t.name} className={t.available ? '' : 'pf-error'}>
                    {t.name} {t.available ? t.version || 'found' : 'missing'}
                  </code>
                ))}
              </div>
              <p>
                The scan checks tool paths only. Limit:{' '}
                {report.limits.files.toLocaleString()} files, {bytes(report.limits.bytes)} total,{' '}
                {bytes(report.limits.patch)} patch. No links or submodules.
              </p>
              <code>{report.revision}</code>
              {!!report.scope?.length && <pre>{report.scope.join('\n')}</pre>}
            </details>
          )}
          {report.baseline.results.length > 0 && (
            <details open={report.baseline.status === 'failed'}>
              <summary className={report.baseline.status === 'passed' ? 'pf-good' : 'pf-error'}>
                Baseline {report.baseline.status} · Show output
              </summary>
              {report.baseline.results.map((result, i) => (
                <div key={i}>
                  <b>
                    {result.node} · {result.ok ? 'Passed' : result.setup ? 'Setup issue' : 'Failed'}
                  </b>
                  <pre>{result.output}</pre>
                </div>
              ))}
            </details>
          )}
          {report.ok && report.baselineChecks.length > 0 && (
            <div className="pf-baseline">
              <p>
                {factory.verification
                  ? 'Required for live work. Project verification executes trusted code on the host in a disposable copy, outside the sandbox.'
                  : 'Optional: run checks on the unchanged snapshot without agents. Use trusted code only.'}
              </p>
              {report.baselineChecks.flatMap(item => item.plan ||
                [item.argv ? commandLine(item.argv) : 'node --test (restricted)'])
                .map((line,i) => <code key={i}>{line}</code>)}
              <button type="button" disabled={!!busy} onClick={() => scan(true)}>
                {busy === 'baseline' ? <Loader className="spin" /> : <Terminal />}
                {busy === 'baseline' ? 'Running checks…' : 'Run baseline'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
