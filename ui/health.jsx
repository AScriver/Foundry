import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from './common';
import { Activity, Server, Users } from 'lucide-react';
import { Environment } from './environment';
import { Workforce } from './workforce';

const actions = { wiring: 'Wiring', factory: 'Factory settings', node: 'Edit node' };

export function Health({ health, factory, agents, cli, run, queueItems, open, wiring }) {
  const [visible, setVisible] = useState(false);
  const [view, setView] = useState('overview');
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
        aria-haspopup="dialog" onClick={() => { setView('overview'); setVisible(true); }}>
        Health · {health.summary}
      </button>
      {visible && createPortal(
        <Dialog wide title="Factory health" close={() => setVisible(false)}
          subtitle="Advisory only. Configuration is not evidence of passing checks.">
          <div className="health-switch" role="group" aria-label="Health view">
            <button type="button" aria-pressed={view === 'overview'} onClick={() => setView('overview')}>
              <Activity size={16} /> Overview
            </button>
            <button type="button" aria-pressed={view === 'environment'} onClick={() => setView('environment')}>
              <Server size={16} /> Environment
            </button>
            <button type="button" aria-pressed={view === 'workforce'} onClick={() => setView('workforce')}>
              <Users size={16} /> Workforce
            </button>
          </div>
          <div className="health-detail" hidden={view !== 'overview'}>
            {run && section(run.mode === 'preview' ? 'Preview · simulated only' : 'Run evidence',
              health.evidenceRows, true)}
            {section(run ? 'Frozen design gaps' : 'Needs attention', health.findings, true)}
            {section('Route coverage', health.coverage, !run, false)}
            {section(run ? 'Frozen configuration' : 'Factory configuration', health.configuration)}
          </div>
          <div hidden={view !== 'environment'}>
            <Environment key={run ? run.id : JSON.stringify([factory, cli?.available])}
              factory={run ? run.factory : factory} run={run} cli={run ? null : cli}
              settings={() => follow({ kind: 'factory' })} />
          </div>
          {view === 'workforce' && <Workforce factory={factory} agents={agents} run={run} queueItems={queueItems} follow={follow} />}
        </Dialog>, document.body
      )}
    </>
  );
}
