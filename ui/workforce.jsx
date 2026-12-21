import { Sprite } from './sprites';
import { duration, stamp } from './common';
import { workforce } from '../shared/workforce.mjs';
import './workforce.css';

function measurement({ tokens, pending, partial, attempts }) {
  if (!attempts) return 'No measured attempts';
  const incomplete = pending || partial;
  const state = pending ? 'Pending' : partial ? 'Partial' : 'Measured';
  if (tokens == null || (incomplete && tokens === 0)) return state + ' · tokens unknown';
  return state + ' · ' + tokens.toLocaleString() + ' tokens' + (incomplete ? ' reported so far' : '');
}

export function Workforce({ factory, agents, run, queueItems, follow }) {
  const plan = workforce({ factory, agents, run, queueItems });
  const { limit, balance, live, simulated, queueEntries, approval } = plan;
  return (
    <section className="workforce" aria-label="Workforce allocation">
      <header>
        <div className="wf-line">
          <strong>{plan.profiles} {plan.profiles === 1 ? 'profile' : 'profiles'} · {plan.assignments} {plan.assignments === 1 ? 'assignment' : 'assignments'}</strong>
          {plan.unassigned > 0 && <b>{plan.unassigned} unassigned</b>}
          {queueEntries != null && <span>{queueEntries} queue {queueEntries === 1 ? 'entry' : 'entries'} · all revisions</span>}
          {approval && (approval.waiting
            ? <b>Waiting at approval gate{approval.since && ' since ' + stamp(approval.since)}</b>
            : <span>Last approval wait · {duration(approval.waitMs)}</span>)}
          <span>{simulated ? 'Frozen preview · simulated' : live ? 'Frozen run · ' + run.status : 'Design'}</span>
        </div>
        <div className="wf-line">
          <span>Factory token budget <strong>{limit?.toLocaleString() ?? 'Uncapped'}</strong></span>
          <span>Review reserve <strong>{plan.reserve.toLocaleString()}</strong></span>
          {!run && <button type="button" onClick={() => follow({ kind: 'factory' })}>Edit budget</button>}
        </div>
        {live && <div className="wf-line" role="status">
          <strong>{measurement(plan.usage)}</strong>
          {limit && <span>{balance == null ? 'Balance unknown' :
            Math.abs(balance).toLocaleString() + (balance < 0 ? ' overrun' : ' remaining')}</span>}
        </div>}
      </header>
      <div>
        {live ? 'Bars compare shares of reported tokens when fully measured.' :
          'Bars compare planned agent steps, not concurrency or token estimates.'}
        {!run && ' Shared profile edits affect every factory using that profile.'}
        {live && ' Usage includes retries and repairs.'}
      </div>
      {!plan.lanes.length && <div>No agent steps in this factory.</div>}
      {plan.lanes.map(({ agent, tasks, usage, share }) => (
        <article key={agent ? 'agent:' + agent.id : 'missing'}>
          <div className="wf-profile">
            <div className="wf-line">
              {agent && <Sprite id={agent.icon} size={44} />}
              <div>
                <strong>{agent?.name ?? 'Unassigned'}</strong>
                <div>{agent?.access}</div>
              </div>
            </div>
            {agent && <div className="wf-line">
              <details>
                <summary>Settings</summary>
                <div>Model: {agent.model || 'Codex default'} · Effort: {agent.effort || 'Codex default'}</div>
                <div>Timeout: {agent.timeout == null ? 'unknown' : agent.timeout + 's'} · Commands/attempt: {agent.maxCommands || 'unlimited'}</div>
              </details>
              {!run && <button type="button" aria-label={'Edit shared profile: ' + agent.name}
                onClick={() => follow({ kind: 'agent', agent })}>Edit shared profile</button>}
            </div>}
          </div>
          <div className="wf-share">
            <span>{tasks.length} of {plan.steps} agent {plan.steps === 1 ? 'step' : 'steps'}</span>
            {live && <strong>{measurement(usage)}</strong>}
            {share != null && <div className="wf-track" aria-hidden="true">
              <div style={{ width: (share * 100) + '%' }} />
            </div>}
          </div>
          <ol>
            {tasks.map(({ node, layerId, layer, position, status }) => (
              <li key={node.id}>
                <div>
                  <div>Layer {position} · {layer}</div>
                  <strong>{node.name}</strong>
                  {node.review && <b> · Blocking review</b>}
                </div>
                {run ? <span className="wf-status" data-status={status}>{status}</span> :
                  <button type="button" aria-label={(agent ? 'Reassign ' : 'Assign ') + node.name + ' in ' + layer}
                    onClick={() => follow({ kind: 'node', layerId, node })}>
                    {agent ? 'Reassign' : 'Assign'}
                  </button>}
              </li>
            ))}
          </ol>
        </article>
      ))}
    </section>
  );
}
