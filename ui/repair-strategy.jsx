import { Route } from 'lucide-react';
import { allNodes } from '../shared/blueprint.mjs';
import './repair-strategy.css';

export function RepairStrategy({ strategy, route }) {
  if (!strategy) return null;
  const { label, reason, round, limit, compact, available, priorCost } = strategy;
  return (
    <div className="repair-strategy">
      <div className="row wrap">
        <Route size={15} aria-hidden="true" />
        <strong>{label}</strong>
        <small>Repair {round} of {limit}{compact && ' · Compact'}</small>
      </div>
      {route && <small>{route}</small>}
      <span>{reason}</span>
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
