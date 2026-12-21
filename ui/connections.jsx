import { useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Plus, RotateCcw } from 'lucide-react';
import { edgesFor } from '../shared/graph.mjs';
import { allNodes, byId } from '../shared/blueprint.mjs';
import { Dialog, Field, Info, Problem } from './common';

const conditions = {
  success: 'On success',
  failure: 'On failure',
  always: 'On success or failure',
  yes: 'If yes',
  no: 'If no',
};
const short = { success: 'Pass', failure: 'Fail', always: 'Any', yes: 'Yes', no: 'No' };
const same = (a, b) => a.from === b.from && a.to === b.to && a.when === b.when;
const keyOf = (e) => JSON.stringify([e.from, e.to, e.when]);
const summary = (edge, names) =>
  names.get(edge.from)?.name +
  ' → ' +
  names.get(edge.to)?.name +
  ' · ' +
  (edge.label ? edge.label + ' · ' : '') +
  conditions[edge.when];
const branchTypes = (node) =>
  node?.type === 'condition' ? ['yes', 'no', 'success', 'failure', 'always'] : ['success', 'failure', 'always'];

export function suggestedWire(factory, from, to) {
  const node = byId(allNodes(factory), from);
  const used = edgesFor(factory).filter((e) => e.from === from);
  const existing = used.find((e) => e.to === to);
  if (existing) return existing;
  return {
    from,
    to,
    when: node?.type === 'condition' ? (used.some((e) => e.when === 'yes') ? 'no' : 'yes') : 'success',
  };
}

function availableWire(factory, nodes) {
  const edges = edgesFor(factory);
  for (const [i, layer] of factory.layers.entries()) {
    for (const node of layer.nodes) {
      const recipients = factory.layers.slice(i + 1).flatMap((l) => l.nodes);
      const to = recipients.find((n) => !edges.some((e) => e.from === node.id && e.to === n.id));
      if (to) return suggestedWire(factory, node.id, to.id);
    }
  }
  return suggestedWire(factory, nodes[0].id, nodes[1].id);
}

// Execution and context are independent: a matched route isn't proof that the
// destination received the predecessor's text. Never reconstruct historical
// payloads from a current prompt, source result, or edited blueprint.
function evidence(run, edge) {
  const source = run?.results?.[edge.from];
  const target = run?.results?.[edge.to];
  const matched = Array.isArray(target?.matchedEdges) ? target.matchedEdges.some((e) => same(e, edge)) : null;
  const handoff = target?.inputs?.find((item) => item.id === edge.from);
  return { source, target, matched, handoff };
}

export function RoutingDialog({ factory, run, issues, close, edit, commit }) {
  const [reset, confirm] = useState(false);
  const manual = factory.edges !== undefined;
  const edges = edgesFor(factory);
  const names = new Map(allNodes(factory).map((n) => [n.id, n]));
  async function toggle() {
    const next = structuredClone(factory);
    if (manual) delete next.edges;
    else next.edges = edgesFor(next);
    await commit(next);
  }
  return (
    <Dialog
      title={run ? 'Run connections' : 'Wiring'}
      close={close}
      subtitle={
        manual ? 'Manual · Only the connections below are used.' : 'Automatic · Every node feeds the next layer.'
      }
      onSave={!run && (!manual || reset) ? toggle : undefined}
      saveLabel={manual ? 'Restore automatic' : 'Use manual wiring'}
      extra={
        !run && manual && !reset ? (
          <button type="button" onClick={() => confirm(true)}>
            <RotateCcw />
            Restore automatic wiring
          </button>
        ) : null
      }
    >
      {!run && reset && (
        <Info>
          Replace the manual routes and labels with success connections between adjacent layers? Node positions and
          join settings are preserved.
        </Info>
      )}
      {!run && !reset && (
        <Info>
          Drag a round port to another machine or select two ports. Editing a wire switches to manual wiring.
          Connect new nodes yourself in manual mode.
        </Info>
      )}
      {!run && (
        <small>
          Automatic wiring includes reports from earlier connected steps. Manual wiring uses direct inputs only by
          default. You can override this in a node’s context settings.
        </small>
      )}
      {!run && !!issues.length && (
        <div className="routing-issues">
          <b>
            <AlertTriangle size={15} /> Resolve before running
          </b>
          <ul>
            {issues.map((message, i) => (
              <li key={i}>{message}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="row">
        <b>
          {edges.length} {edges.length === 1 ? 'connection' : 'connections'}
        </b>
        <span className="spacer" />
        {!run && (
          <button type="button" onClick={() => edit(null)}>
            <Plus />
            Add connection
          </button>
        )}
      </div>
      <div className="route-list">
        {edges.map((e) => {
          const { matched } = evidence(run, e);
          return (
            <button type="button" key={keyOf(e)} onClick={() => edit(e)} title={summary(e, names)}>
              <span>{names.get(e.from)?.name || 'Missing'}</span>
              <ArrowRight />
              <span>{names.get(e.to)?.name || 'Missing'}</span>
              <code data-route={e.when}>
                {matched === true && <Check size={12} />}
                {short[e.when]}
              </code>
              {!!e.label && <small>{e.label}</small>}
            </button>
          );
        })}
        {!edges.length && <small>No wires yet.</small>}
      </div>
    </Dialog>
  );
}

export function ConnectionDialog({ factory, run, edge, close, commit }) {
  const nodes = allNodes(factory);
  const layers = new Map(factory.layers.flatMap((l, i) => l.nodes.map((n) => [n.id, i])));
  const edges = edgesFor(factory);
  const index = edge ? edges.findIndex((e) => same(e, edge)) : -1;
  const [draft, setDraft] = useState(() => edge || availableWire(factory, nodes));
  const node = byId(nodes, draft.from),
    target = byId(nodes, draft.to);
  const [join, setJoin] = useState(target?.join || 'all');
  const [label, setLabel] = useState(draft.label || '');
  const choices = (from) => nodes.filter((n) => layers.get(n.id) > layers.get(from));
  const change = (from, to) => {
    if (!(layers.get(to) > layers.get(from))) to = choices(from)[0]?.id;
    const dest = byId(nodes, to);
    const possible = branchTypes(byId(nodes, from));
    const when = possible.find((w) => !edges.some((e, i) => i !== index && same(e, { from, to, when: w })));
    setDraft({ from, to, when: when || possible[0] });
    setJoin(dest?.join || 'all');
  };
  const destinationCount = new Set([
    ...edges.filter((e, i) => i !== index && e.to === draft.to).map((e) => e.from),
    draft.from,
  ]).size;
  const duplicate = edges.some((e, i) => i !== index && same(e, draft));
  const issue =
    !node || !target
      ? 'An endpoint is missing. Choose a replacement or remove this wire.'
      : layers.get(draft.from) >= layers.get(draft.to)
        ? 'Connect to a later layer. For feedback, configure a node’s repair target.'
        : duplicate
          ? 'This route already exists. Choose a different condition.'
          : '';
  async function submit(remove = false) {
    const next = structuredClone(factory);
    next.edges = edgesFor(next);
    if (remove) next.edges.splice(index, 1);
    else {
      const wire = { from: draft.from, to: draft.to, when: draft.when };
      if (label.trim()) wire.label = label.trim();
      if (index < 0) next.edges.push(wire);
      else next.edges[index] = wire;
      if (destinationCount > 1) byId(allNodes(next), draft.to).join = join;
    }
    await commit(next);
  }
  const title = (node?.name || 'Missing') + ' → ' + (target?.name || 'Missing');
  if (run) {
    const { source, target: result, matched, handoff } = evidence(run, draft);
    const status =
      matched === true
        ? 'Matched'
        : matched === false
          ? 'Not matched'
          : result
            ? 'Route not recorded'
            : 'No destination result';
    return (
      <Dialog title="Connection details" subtitle={title} close={close} wide>
        <div className="row">
          <code className="route-tag" data-route={draft.when}>
            {conditions[draft.when]}
          </code>
          <b>{status}</b>
          <span className="spacer" />
          <small>{run.mode === 'preview' ? 'Simulation' : 'Recorded run'}</small>
        </div>
        {draft.label && <strong>{draft.label}</strong>}
        <div className="wire-ends">
          <div>
            <small>Source</small>
            <b>
              {source?.status || 'Not run'}
              {source?.branch ? ' · ' + source.branch : ''}
            </b>
          </div>
          <ArrowRight />
          <div>
            <small>Destination · {target?.join === 'any' ? 'any' : 'all'} sources</small>
            <b>{result?.status || 'Not run'}</b>
          </div>
        </div>
        {result?.reason && <Info>{result.reason}</Info>}
        {handoff ? (
          <>
            <h4>
              Recorded input · {handoff.outputName || handoff.name} · attempt {handoff.attempt}
            </h4>
            {handoff.truncated && (
              <small>
                Only part of this output was passed along. Open the source node for its full recorded result.
              </small>
            )}
            <pre>{handoff.text || '(Empty input)'}</pre>
          </>
        ) : (
          <Info>
            {run.mode === 'preview'
              ? 'A preview does not send work to Codex.'
              : 'No input text from this source was recorded at the destination. A route can control execution without passing text.'}
          </Info>
        )}
        {source?.error && <Problem message={source.error} />}
      </Dialog>
    );
  }
  return (
    <Dialog
      title={index < 0 ? 'Add connection' : 'Edit connection'}
      subtitle={title}
      close={close}
      onSave={() => submit()}
      disabled={!!issue}
      saveLabel={index < 0 ? 'Connect' : 'Save changes'}
      onDelete={index < 0 ? null : () => submit(true)}
      deleteLabel="Remove wire"
    >
      <div className="cols">
        <Field label="From">
          <select value={draft.from} onChange={(e) => change(e.target.value, draft.to)}>
            {nodes.slice(0, -1).map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="To">
          <select value={draft.to} onChange={(e) => change(draft.from, e.target.value)}>
            {choices(draft.from).map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field
        label="Follow this route"
        hint={
          node?.type === 'condition'
            ? 'On success includes both Yes and No. Pick If yes or If no to follow only one branch.'
            : 'A skipped source does not activate any route. Different conditions from the same source are alternatives.'
        }
      >
        <select value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })}>
          {branchTypes(node).map((value) => (
            <option key={value} value={value}>
              {conditions[value]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Wire label" hint="Optional. Long labels appear in full in the wiring list.">
        <input
          value={label}
          maxLength={100}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Tests passed"
        />
      </Field>
      {destinationCount > 1 && (
        <Field
          label={'Join at ' + target?.name}
          hint="The destination waits for all sources to finish, then checks which routes matched. This setting applies to all its incoming wires."
        >
          <select value={join} onChange={(e) => setJoin(e.target.value)}>
            <option value="all">All sources must match</option>
            <option value="any">Any source can match</option>
          </select>
        </Field>
      )}
      {factory.edges === undefined && (
        <Info>
          Changing a wire keeps the other connections but switches to manual wiring. Nodes then use direct inputs
          by default, not all earlier reports.
        </Info>
      )}
      <Problem message={issue} />
    </Dialog>
  );
}

function stepped(points) {
  let path = 'M' + points[0].join(' ');
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [ax, ay] = points[i - 1],
      [bx, by] = points[i + 1];
    const r = Math.min(15, Math.hypot(ax - x, ay - y) / 2, Math.hypot(bx - x, by - y) / 2);
    path +=
      ' L' +
      (x + Math.sign(ax - x) * r) +
      ' ' +
      (y + Math.sign(ay - y) * r) +
      ' Q' +
      x +
      ' ' +
      y +
      ' ' +
      (x + Math.sign(bx - x) * r) +
      ' ' +
      (y + Math.sign(by - y) * r);
  }
  return path + ' L' + points.at(-1).join(' ');
}

// Use the space between consecutive columns for the common case; jump over
// intervening machines on an exterior track for long or reverse-placed wires.
export function routeLine(source, target, bounds, offset = 0, track = 0, feedback = false) {
  const x = source.x + source.w / 2,
    y = source.y,
    end = target.x - target.w / 2,
    t = target.y;
  const mid = (x + end) / 2;
  const side = feedback || y + t >= 0 ? 1 : -1;
  if (feedback || target.layerIndex - source.layerIndex > 1 || end - x < 18) {
    const v = (side > 0 ? bounds.bottom : bounds.top) + side * (26 + track * 23) + offset;
    const egress = x + 18,
      ingress = end - 18;
    return {
      path: stepped([
        [x, y],
        [egress, y],
        [egress, v],
        [ingress, v],
        [ingress, t],
        [end, t],
      ]),
      x: mid,
      y: v,
      space: Math.max(34, Math.abs(ingress - egress) - 22),
      reverse: ingress < egress,
    };
  }
  const space = end - x - 6;
  if (!offset && y === t) return { path: 'M' + x + ' ' + y + ' H' + end, x: mid, y, space };
  const cy = (y + t) / 2 + offset;
  if (offset) {
    return {
      path: stepped([
        [x, y],
        [x + 10, y],
        [x + 10, cy],
        [end - 10, cy],
        [end - 10, t],
        [end, t],
      ]),
      x: mid,
      y: cy,
      space,
    };
  }
  return {
    path: 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + t + ' ' + end + ' ' + t,
    x: mid,
    y: cy,
    space,
    angle: (Math.atan2(2 * (t - y), end - x) * 180) / Math.PI,
  };
}

export function WireLayer({ points, bounds, edges, run, edit, draw, feedback, inspectFeedback }) {
  const groups = new Map(),
    tracks = [0, 0];
  for (const edge of edges) {
    const key = JSON.stringify([edge.from, edge.to]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(edge);
  }
  const all = [...edges, ...feedback];
  const left = bounds.left - 40,
    top = bounds.top - 150;
  const width = bounds.right - left + 40,
    height = bounds.bottom - top + 150;
  return (
    <svg className="route-svg" style={{ left, top, width, height }} viewBox={[left, top, width, height].join(' ')}>
      {all.map((edge) => {
        const from = points.get(edge.from),
          to = points.get(edge.to);
        if (!from || !to) return null;
        const repair = edge.when === 'repair';
        const peers = repair ? [edge] : groups.get(JSON.stringify([edge.from, edge.to]));
        const offset = 24 * (peers.indexOf(edge) - (peers.length - 1) / 2);
        const isLong = repair || to.layerIndex - from.layerIndex > 1 || to.x - from.x - from.w < 18;
        const track = isLong ? tracks[Number(repair || from.y + to.y >= 0)]++ % 4 : 0;
        const style = routeLine(from, to, bounds, offset, track, repair);
        const { source, target, matched } = evidence(run, edge);
        const pathState = repair
          ? run
            ? 'repaired'
            : ''
          : !run
            ? ''
            : matched === false || target?.status === 'skipped'
              ? 'unused'
              : matched === true ||
                  (matched === null && source?.status === 'completed' && target && !run.factory.edges)
                ? ['running', 'waiting'].includes(target?.status)
                  ? 'flow'
                  : 'passed'
                : '';
        const full = repair
          ? edge.label || 'Repair'
          : edge.label || (edge.when !== 'success' || peers.length > 1 ? short[edge.when] : '');
        const max = Math.max(3, Math.floor((Math.min(style.space, 146) - 10) / 6));
        const text = full.length > max ? full.slice(0, max - 1) + '…' : full;
        const ww = Math.min(Math.max(28, style.space), text.length * 6.3 + 11);
        const title =
          from.node.name +
          ' → ' +
          to.node.name +
          ' · ' +
          (repair ? 'Repair' : conditions[edge.when]) +
          (edge.label ? ' · ' + edge.label : '');
        const select = () => (repair ? inspectFeedback(edge) : edit(edge));
        return (
          <g
            key={keyOf(edge)}
            role="button"
            tabIndex={0}
            aria-label={(run ? 'Inspect ' : 'Edit ') + title}
            className={'graph-wire ' + pathState}
            data-route={edge.when}
            onClick={select}
            onKeyDown={(e) => {
              if (['Enter', ' '].includes(e.key)) {
                e.preventDefault();
                select();
              }
            }}
          >
            <title>{title}</title>
            <path className="wire-hit" d={style.path} />
            <path className="wire" d={style.path} />
            <path className="pulse" d={style.path} />
            <g transform={'translate(' + style.x + ',' + style.y + ')'}>
              {text ? (
                <>
                  <rect width={ww} height="18" x={-ww / 2} y="-9" rx="5" />
                  <text y="3.4" textAnchor="middle">
                    {text}
                  </text>
                </>
              ) : (
                <path
                  className="arrow"
                  transform={'rotate(' + (style.angle || 0) + ')'}
                  d={style.reverse ? 'M2 -4l-4 4 4 4' : 'M-2 -4l4 4-4 4'}
                />
              )}
            </g>
          </g>
        );
      })}
      {draw && <path className="drawing-wire" d={draw} />}
    </svg>
  );
}
