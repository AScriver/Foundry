import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from './common';
import { Activity, Server } from 'lucide-react';
import { Environment } from './environment';

const actions = { wiring: 'Wiring', factory: 'Factory settings', node: 'Edit node' };

export function Health({ health, factory, cli, run, open, wiring }) {
  const [visible, setVisible] = useState(false);
  const [environment, setEnvironment] = useState(false);
  function follow(action) {
    setVisible(false);
    if (action.kind === 'wiring') wiring();
    else open(action);
  }
  function rows(items) {
    return items.map(({ title, detail, gap, action, secondary }, index) => (
      <div className={'health-row' + (gap ? ' attention' : '')} key={index}>
        <div>
          <strong>{title}</strong>
          <div>{detail}</div>
        </div>
        {action && (
          <span className="health-actions">
            <button type="button" onClick={() => follow(action)}>
              {action.kind === 'node' && !action.node ? 'Add node' : actions[action.kind]}
            </button>
            {secondary && (
              <button type="button" onClick={() => follow(secondary)}>Factory settings · Scan project</button>
            )}
          </span>
        )}
      </div>
    ));
  }
  function section(label, items, expanded = false, counted = true) {
    return items.length > 0 && (
      <details open={expanded}>
        <summary>{label}{counted && ' · ' + items.length}</summary>
        {rows(items)}
      </details>
    );
  }
  return (
    <>
      <button type="button" className={'health-trigger' + (health.alert ? ' attention' : '')}
        aria-haspopup="dialog" onClick={() => { setEnvironment(false); setVisible(true); }}>
        Health · {health.summary}
      </button>
      {visible && createPortal(
        <Dialog wide title="Factory health" close={() => setVisible(false)}
          subtitle="Advisory only. Configuration is not evidence of passing checks.">
          <div className="health-switch" role="group" aria-label="Health view">
            <button type="button" aria-pressed={!environment} onClick={() => setEnvironment(false)}>
              <Activity size={16} /> Overview
            </button>
            <button type="button" aria-pressed={environment} onClick={() => setEnvironment(true)}>
              <Server size={16} /> Environment
            </button>
          </div>
          <div className="health-detail" hidden={environment}>
            {run && section(run.mode === 'preview' ? 'Preview · simulated only' : 'Run evidence',
              health.evidenceRows, true)}
            {section(run ? 'Frozen design gaps' : 'Needs attention', health.findings, true)}
            {section('Route coverage', health.coverage, !run, false)}
            {section(run ? 'Frozen configuration' : 'Factory configuration', health.configuration)}
          </div>
          <div hidden={!environment}>
            <Environment key={run ? run.id : JSON.stringify([factory, cli?.available])}
              factory={run ? run.factory : factory} run={run} cli={run ? null : cli}
              settings={() => follow({ kind: 'factory' })} />
          </div>
        </Dialog>, document.body
      )}
    </>
  );
}
