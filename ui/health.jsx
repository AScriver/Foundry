import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { factoryHealth } from '../shared/health.mjs';
import { Dialog } from './common';

const actions = { wiring: 'Wiring', factory: 'Settings', node: 'Edit node' };

export function Health({ factory, agents, cli, run, open, wiring }) {
  const [visible, setVisible] = useState(false);
  const health = useMemo(() => factoryHealth({ factory, agents, cli, run }), [factory, agents, cli, run]);
  function follow(action) {
    setVisible(false);
    if (action.kind === 'wiring') wiring();
    else open(action);
  }
  function rows(items) {
    return items.map(({ title, detail, gap, action }, index) => (
      <div className="health-row" key={index}>
        <div>
          <strong>{gap && <b>Attention · </b>}{title}</strong>
          <div>{detail}</div>
        </div>
        {action && (
          <button type="button" onClick={() => follow(action)}
            aria-label={(action.node?.name || title) + ' · ' + actions[action.kind]}>
            {action.kind === 'node' && !action.node ? 'Add node' : actions[action.kind]}
          </button>
        )}
      </div>
    ));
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
            {run && <>
              <h3>{run.mode === 'preview' ? 'Preview · simulated only' : 'Run evidence'}</h3>
              {rows(health.evidenceRows)}
            </>}
            <h3>{run ? 'Frozen configuration · possible routes' : 'Design · possible routes'}</h3>
            {rows(health.rows)}
          </div>
        </Dialog>, document.body
      )}
    </>
  );
}
