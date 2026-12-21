import { Sprite } from './sprites';
import { workforce } from '../shared/workforce.mjs';
import './workforce.css';

function measurement({ tokens, pending, partial, attempts }) {
  if (!attempts) return 'No measured attempts';
  const incomplete = pending || partial;
  const state = pending ? 'Pending' : partial ? 'Partial' : 'Measured';
  if (tokens == null || (incomplete && tokens === 0)) return state + ' · tokens unknown';
  return state + ' · ' + tokens.toLocaleString() + ' tokens' + (incomplete ? ' reported so far' : '');
}

export function Workforce({ factory, agents, run, follow }) {
  const plan = workforce({ factory, agents, run });
  const { limit, balance, live, simulated } = plan;
  return (
    <section className="workforce" aria-label="Workforce allocation">
      <header>
        <div className="wf-line">
          <strong>{plan.profiles} {plan.profiles === 1 ? 'profile' : 'profiles'} · {plan.assignments} {plan.assignments === 1 ? 'assignment' : 'assignments'}</strong>
          {plan.unassigned > 0 && <b>{plan.unassigned} unassigned</b>}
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
        Lanes show planned steps, not concurrency or token estimates.
        {!run && ' Shared profile edits affect every factory using that profile.'}
        {live && ' Usage includes retries and repairs.'}
      </div>
      {!plan.lanes.length && <div>No agent steps in this factory.</div>}
      {plan.lanes.map(({ agent, tasks, usage }) => (
        <article key={agent ? 'agent:' + agent.id : 'missing'}>
          <div className="wf-profile">
            <div className="wf-line">
              {agent && <Sprite id={agent.icon} size={54} />}
              <div>
                <strong>{agent?.name ?? 'Unassigned'}</strong>
                <div>{tasks.length} {tasks.length === 1 ? 'step' : 'steps'} {agent && '· ' + agent.access}</div>
              </div>
            </div>
            {agent && <>
              <div>Model: {agent.model || 'Codex default'} · Effort: {agent.effort || 'Codex default'}</div>
              <div>Timeout: {agent.timeout == null ? 'unknown' : agent.timeout + 's'} · Commands/attempt: {agent.maxCommands || 'unlimited'}</div>
              {!run && <button type="button" aria-label={'Edit shared profile: ' + agent.name}
                onClick={() => follow({ kind: 'agent', agent })}>Edit shared profile</button>}
            </>}
            {live && <strong>{measurement(usage)}</strong>}
          </div>
          <ol>
            {tasks.map(({ node, layerId, layer, position, status }) => (
              <li key={node.id}>
                <span>Layer {position} · {layer}</span>
                <strong>{node.name}</strong>
                {node.review && <b>Blocking review</b>}
                {run ? <span className="wf-status">{status}</span> :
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
