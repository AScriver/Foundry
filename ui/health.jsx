import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { factoryHealth } from '../shared/health.mjs';
import { Dialog } from './common';

const actions = { wiring: 'Wiring', factory: 'Factory settings', node: 'Edit node' };

export function Health({ factory, agents, cli, run, open, wiring }) {
  const health = useMemo(() => factoryHealth({ factory, agents, cli, run }), [factory, agents, cli, run]);
  const [visible, setVisible] = useState(false);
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
        aria-haspopup="dialog" onClick={() => setVisible(true)}>
        Health · {health.summary}
      </button>
      {visible && createPortal(
        <Dialog title="Factory health" close={() => setVisible(false)}
          subtitle="Advisory only. Configuration is not evidence of passing checks.">
          <div className="health-detail">
            {run && section(run.mode === 'preview' ? 'Preview · simulated only' : 'Run evidence',
              health.evidenceRows, true)}
            {section(run ? 'Frozen design gaps' : 'Needs attention', health.findings, true)}
            {section('Route coverage', health.coverage, !run, false)}
            {section(run ? 'Frozen configuration' : 'Factory configuration', health.configuration)}
          </div>
        </Dialog>, document.body
      )}
    </>
  );
}
