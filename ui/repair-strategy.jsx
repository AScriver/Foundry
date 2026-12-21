import { Route } from 'lucide-react';
import { allNodes, checks } from '../shared/blueprint.mjs';
import './repair-strategy.css';

const tactics = {
  targeted: 'Reproduce and fix',
  replan: 'Replan from evidence',
  redesign: 'Change approach',
  simplify: 'Simplify the fix',
};
const tacticLabel = (kind, coverage) =>
  coverage && kind === 'targeted' ? 'Challenge passing tests' : tactics[kind];

export function RepairMemory({ factory, memory, frozen }) {
  if (!memory) return null;
  const { groups, runs } = memory;
  const names = new Map(allNodes(factory).map(node => [node.id, node.name]));
  const preferences = groups.filter(group => group.preferred).length;
  const titles = groups.map(({ writerId, fromId, check, coverage }) => [
    (names.get(fromId) || fromId) + ' → ' + (names.get(writerId) || writerId),
    check && (checks[check]?.[0] || check),
    coverage && 'Review despite passing tests',
  ].filter(Boolean).join(' · '));
  const counts = new Map();
  for (const title of titles) counts.set(title, (counts.get(title) || 0) + 1);
  return (
    <details className="repair-memory">
      <summary>
        Project repair history · {runs ? runs + ' matching job' + (runs === 1 ? '' : 's') : 'No matching jobs'}
        {preferences > 0 && ' · ' + preferences + (preferences === 1 ? ' preference' : ' preferences')}
      </summary>
      <p>
        {frozen ? 'History at the start of this run.' : 'History at scan time. Live runs check again when they start.'}
        {' '}Foundry compares up to eight recent distinct jobs per matching route in this factory and project.
      </p>
      <p>
        After the default misses twice, Foundry can prefer a strategy with a better record, more wins than
        misses and verified wins on two or more jobs, including its latest use. A miss means the same check
        or reviewer blocked the repair again. Preferences never override budgets or approvals.
      </p>
      {groups.map(({ coverage, preferred, tactics: scores, evidence, route }, index) => (
        <div className="repair-route" key={index}>
          <strong>
            {titles[index]}
            {route && counts.get(titles[index]) > 1 && ' · Route ' + route.slice(0, 8)}
          </strong>
          <small className={preferred ? 'preferred' : ''}>
            {preferred ? 'Preferred: ' + tactics[preferred] : 'No clear preference · Use the default'}
          </small>
          {scores.map(({ kind, wins, misses }) => (
            <div className="repair-score" key={kind}>
              <span>{tacticLabel(kind, coverage)}</span>
              <small>{wins} verified · {misses} blocked again</small>
            </div>
          ))}
          <details>
            <summary>Contributing runs</summary>
            {evidence.map(({ id, kind, won }) => (
              <div className="repair-score" key={id + ':' + kind}>
                <code title={id}>{id.slice(0, 8)}</code>
                <small>{tacticLabel(kind, coverage)} · {won ? 'Verified' : 'Blocked again'}</small>
              </div>
            ))}
          </details>
        </div>
      ))}
    </details>
  );
}

export function RepairStrategy({ strategy, route }) {
  if (!strategy) return null;
  const { label, reason, round, limit, compact, available, priorCost, learning } = strategy;
  return (
    <div className="repair-strategy">
      <div className="row wrap">
        <Route size={15} aria-hidden="true" />
        <strong>{label}</strong>
        <small>Repair {round} of {limit}{compact && ' · Compact'}</small>
      </div>
      {route && <small>{route}</small>}
      <span>{reason}</span>
      {learning && (
        <div className="repair-decision">
          <b>{learning.applied ? 'Used project history' : 'Kept the default'}</b>
          {learning.preferred && !learning.applied && ' · Preferred: ' + tactics[learning.preferred]}
          {Number.isFinite(learning.wins) && Number.isFinite(learning.misses) && (
            <small> · {learning.wins} verified · {learning.misses} blocked again</small>
          )}
          <p>{learning.note}</p>
        </div>
      )}
      {compact && Number.isFinite(available) && (
        <small>
          {available.toLocaleString()} tokens outside review reserve
          {Number.isFinite(priorCost) && ' · Previous writer used ' + priorCost.toLocaleString()}
        </small>
      )}
    </div>
  );
}

export function RepairHistory({ run }) {
  const entries = (run.feedback || []).filter(item => item.strategy);
  const stop = run.recoveryStop;
  if (!entries.length && !stop) return null;
  const names = new Map(allNodes(run.factory).map(n => [n.id, n.name]));
  const name = id => names.get(id) || id;
  return (
    <section aria-label="Adaptive repairs">
      {stop && (
        <div className="repair-strategy stopped">
          <strong>Automatic repairs stopped · {stop.round}/{stop.limit}</strong>
          <span>{stop.reason}</span>
        </div>
      )}
      {entries.length > 0 && (
        <details open={!!stop}>
          <summary>Adaptive repairs · {entries.at(-1).strategy.label}</summary>
          {entries.map(({ to, fromIds, attempt, strategy }) => (
            <RepairStrategy key={to + ':' + attempt} strategy={strategy}
              route={[fromIds.map(name).join(', '), strategy.plannerId && name(strategy.plannerId), name(to)]
                .filter(Boolean).join(' → ')} />
          ))}
        </details>
      )}
    </section>
  );
}
