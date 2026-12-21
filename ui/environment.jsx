import { useState } from 'react';
import { Box, GitBranch, ScanLine, Settings, Terminal, HardDrive, FlaskConical, AlertCircle } from 'lucide-react';
import { allNodes, checks, scenarioLabel } from '../shared/blueprint.mjs';
import { environmentEvidence } from '../shared/environment.mjs';
import { api } from './common';
import './environment.css';

function Usage({ label, value, limit }) {
  if (!Number.isFinite(value) || !(limit > 0)) return <div>{label} · Unknown</div>;
  const format = n => n.toLocaleString();
  return (
    <label>
      {label} · {format(value)} / {format(limit)}
      <meter min={0} max={limit} value={value} high={limit * 0.9} optimum={0} />
    </label>
  );
}

function Dependencies({ inventory }) {
  const counts = inventory?.declared;
  return (
    <section>
      <h3><Box /> Dependencies</h3>
      {inventory ? (
        <>
          <div className="env-counts">
            <span><strong>{inventory.manifests}</strong> Manifests</span>
            <span><strong>{inventory.lockfiles}</strong> Lockfiles</span>
            <span><strong>{inventory.checksums ?? '—'}</strong> Checksums</span>
          </div>
          <div>Root package.json · {counts
            ? [counts.dependencies + ' runtime', counts.devDependencies + ' dev',
              counts.peerDependencies + ' peer', counts.optionalDependencies + ' optional'].join(' · ')
            : 'counts unknown'}</div>
          <p>File evidence doesn’t confirm installation.</p>
          {(inventory.entries.length > 0 || inventory.overflow > 0) && (
            <details>
              <summary>File evidence · {inventory.entries.length} shown</summary>
              {inventory.entries.map(({ ecosystem, kind, file }) => (
                <div key={file}>{ecosystem} · {kind} · <code>{file}</code></div>
              ))}
              {inventory.overflow > 0 && <p>{inventory.overflow} more files not shown</p>}
            </details>
          )}
        </>
      ) : 'Inventory unknown'}
    </section>
  );
}

function Findings({ title, items, tone }) {
  if (!items?.length) return null;
  return (
    <details>
      <summary className={tone}>{title} · {items.length}</summary>
      <ul>{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
    </details>
  );
}

const availability = value => value === true ? 'Detected' : value === false ? 'Unavailable' : 'Unknown';

function checkList(node) {
  if (node.type === 'scenario') return scenarioLabel(node, 'File assertions') + ' · ' + (node.assertions?.length ?? 'Unknown');
  return node.checks?.map(id => id === 'command' && node.argv?.length
    ? 'Command: ' + node.argv.map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' ')
    : checks[id]?.[0] || id).join(' · ') || 'None';
}

// Keyed by the design in Health: changing inputs unmounts even an in-flight scan.
export function Environment({ factory, cli, run, settings }) {
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const { report, status, baseline } = environmentEvidence(run, scan);
  const configured = allNodes(factory).filter(n => n.type === 'check' || n.type === 'scenario');
  const blockers = report?.errors ?? (run ? [] : scan?.errors ?? []);
  const source = factory.source || 'Bundled example';
  const ref = factory.source ? factory.ref || 'HEAD' : 'starter-v1';
  const tone = blockers?.length || status === 'Blocked' ? 'env-error' : report?.warnings?.length ? 'env-warning' : '';

  async function inspect() {
    setBusy(true);
    setScan(null);
    try {
      setScan(await api('preflight', { factory, baseline: false }));
    } catch (error) {
      setScan({ errors: [error.message || 'Unable to scan project.'] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="environment">
      <section>
        <div className="env-bar">
          <h3 className={tone} role="status"><ScanLine /> Static scan · {busy ? 'Scanning…' : status}</h3>
          {!run && (
            <div className="env-buttons">
              <button type="button" onClick={settings}><Settings size={15} /> Factory settings</button>
              <button type="button" className="primary" onClick={inspect} disabled={busy}>
                {busy ? 'Scanning…' : scan ? 'Rescan' : 'Scan project'}
              </button>
            </div>
          )}
        </div>
        <div className="env-meta">
          <details>
            <summary><GitBranch size={14} /> Project · {source.length > 30 ? '…' + source.slice(-29) : source}
              {' / '}{ref.length > 18 ? ref.slice(0, 17) + '…' : ref}
              {report && <> · Commit <code>{report.revision.slice(0, 8)}</code></>}
            </summary>
            <div>Source · {source}</div>
            <div>Ref · {ref}</div>
            {report && <div>Scanned commit · <code>{report.revision}</code></div>}
          </details>
          <span>CLI · {availability(cli?.available)}</span>
        </div>
        {!!blockers?.length && (
          <div className="env-error"><AlertCircle size={15} /> <strong>Blocker · </strong>{blockers[0]}</div>
        )}
        <div className="env-meta">
          <details>
            <summary>Configured checks · {configured.length} nodes</summary>
            {configured.length ? configured.map(n => (
              <div key={n.id}><strong>{n.name}</strong> · {checkList(n)}</div>
            )) : 'None'}
          </details>
          <Findings title="More blockers" items={blockers.slice(1)} tone="env-error" />
          <Findings title="Warnings" items={report?.warnings} tone="env-warning" />
          <p>{run ? 'Frozen run evidence only.' : 'No installs, command checks or saves.'}</p>
        </div>
      </section>
      <div className="env-grid">
        <div className="env-stack">
          <section>
            <h3><Terminal /> Server tools</h3>
            <div className="env-stacks">Detected stacks
              {report?.stacks?.length ? report.stacks.map(name => <span key={name}>{name}</span>) : ' · Unknown'}
            </div>
            {report?.tools?.length ? (
              <div className="env-tools">
                {report.tools.map(tool => (
                  <div key={tool.name}>
                    <code>{tool.name} {tool.version}</code>
                    <div className={tool.available ? 'env-found' : 'env-warning'}>{availability(tool.available)}</div>
                  </div>
                ))}
              </div>
            ) : 'Availability unknown'}
            <p>PATH lookup does not verify readiness or test results.</p>
          </section>
          <section>
            <h3><HardDrive /> Snapshot limits</h3>
            <Usage label="Files" value={report?.files} limit={report?.limits?.files} />
            <Usage label="Bytes" value={report?.bytes} limit={report?.limits?.bytes} />
          </section>
        </div>
        <div className="env-stack">
          <section>
            <h3><FlaskConical /> Baseline · {baseline}</h3>
            <p>Original snapshot, not a patch verdict.</p>
          </section>
          <Dependencies inventory={report?.inventory} />
        </div>
      </div>
    </div>
  );
}
