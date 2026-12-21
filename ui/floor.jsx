import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import {
  Plus,
  Minus,
  Scan,
  Layers,
  ChevronDown,
  ChevronUp,
  Terminal,
  Box,
  CheckCircle2,
  AlertCircle,
  Info,
  Octagon,
  Maximize2,
  Minimize2,
  Download,
  FileCode,
  FileText,
  ArrowRight,
  FileInput,
  Bot,
  ClipboardCheck,
  ShieldCheck,
  Package,
  GitBranch,
  ListChecks,
  GripVertical,
  Cable,
  RotateCcw,
  X,
  SkipForward,
  TriangleAlert,
} from 'lucide-react';
import { byId, types, allNodes, scenarioLabel } from '../shared/blueprint.mjs';
import { edgesFor, graphIssues } from '../shared/graph.mjs';
import { colors, Sprite } from './sprites';
import { IconButton, Status, time, active, fileLink, Dialog } from './common';
import { RoutingDialog, ConnectionDialog, WireLayer, suggestedWire } from './connections';
import { factoryHealth } from '../shared/health.mjs';
import { Health } from './health';
import { RepairStrategy } from './repair-strategy';
import './designer.css';

const icons = {
  input: FileInput,
  agent: Bot,
  check: ClipboardCheck,
  gate: ShieldCheck,
  output: Package,
  condition: GitBranch,
  scenario: ListChecks,
};
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

export function nodeInfo(n, agents) {
  const a = byId(agents, n.agentId);
  const id =
    { check: 'terminal', gate: 'shield', agent: a?.icon || 'bot', condition: 'bot', scenario: 'terminal' }[
      n.type
    ] || n.type;
  const sub = {
    input: 'Manual input',
    agent: !a
      ? 'Assign an agent'
      : a.name === n.name
        ? 'Codex · ' + (a.access === 'read-only' ? 'Read only' : 'Write')
        : 'Codex · ' + a.name,
    check: n.checks?.length + (n.checks?.length === 1 ? ' quality check' : ' quality checks'),
    gate: 'Approval required',
    output: n.patch ? 'Patch + report' : 'Run report',
    condition:
      { changes: 'Changed paths?', inputs: 'Prior results', criteria: 'Acceptance criteria', file: 'File rule', brief: 'Task brief' }[
        n.target
      ] || 'Yes / No',
    scenario: scenarioLabel(n, (n.assertions?.length || 0) + (n.assertions?.length === 1 ? ' assertion' : ' assertions')),
  }[n.type];
  return {
    id,
    sub: n.needsProjectRule ? 'Set project rule' : sub,
    color: n.type === 'condition' ? '#f8ae71' : n.type === 'scenario' ? '#85dfd3' : colors[id],
    Icon: icons[n.type] || Box,
  };
}

// A pair of signal lights on a diverter, drawn at the machines' pixel scale.
function Diverter() {
  return (
    <svg className="diverter" viewBox="0 0 52 42" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="#0b0d19" d="M5 35H47V38H5ZM19 27H33V38H19ZM23 14H29V29H23ZM11 12H41V18H11Z" />
      <path fill="#697795" d="M24 14H28V30H24ZM12 13H40V17H12Z" />
      <path fill="#e3e8f6" d="M24 15H25V27H24ZM13 13H39V14H13Z" />
      {[4, 32].map((x, i) => (
        <g key={x} transform={'translate(' + x + ' 4)'}>
          <path fill="#0a0d1e" d="M2 0H14V2H16V16H14V18H2V16H0V2H2Z" />
          <path fill={i ? '#a64834' : '#218672'} d="M2 1H14V3H15V15H13V17H2V15H1V3H2Z" />
          <path fill={i ? '#ef8860' : '#61eab9'} d="M3 1H13V3H14V14H2V3H3Z" />
          <rect fill="#152434" x="3" y="4" width="10" height="9" />
          {i ? (
            <path fill="#ff9c73" d="M5 6H7V7H9V6H11V8H9V9H11V11H9V10H7V11H5V9H7V8H5Z" />
          ) : (
            <path fill="#7fffc6" d="M4 8H6V9H7V8H8V7H9V6H12V8H10V9H9V10H8V11H6V10H4Z" />
          )}
        </g>
      ))}
      <path fill="#171524" d="M15 27H37V29H39V37H13V29H15Z" />
      <path fill="#ca502a" d="M15 28H37V30H38V36H14V30H15Z" />
      <path fill="#ff9647" d="M15 29H36V34H15Z" />
      <path fill="#ffe2a9" d="M16 28H36V29H16ZM16 30H21V31H16Z" />
      <path fill="#552734" d="M27 31H30V33H27ZM32 31H35V33H32Z" />
    </svg>
  );
}

function Machine({
  point,
  warning,
  agents,
  state,
  view,
  first,
  last,
  open,
  connect,
  pending,
  dragging,
  highlight,
  join,
  collision,
}) {
  const { node: n, layer, x, y, w, h } = point;
  const { id, sub, color, Icon } = nodeInfo(n, agents);
  const current = state?.status;
  const label =
    current === 'running'
      ? 'Working…'
      : current === 'waiting'
        ? 'Review required'
        : current === 'completed' && state.branch
          ? 'Branch · ' + state.branch
          : current
            ? current[0].toUpperCase() + current.slice(1)
            : view
              ? 'Queued'
              : sub;
  const selected = pending?.id === n.id;
  const configure = () => open({ kind: view ? 'result' : 'node', layerId: layer.id, node: n });
  const side = (direction) => {
    const output = direction === 'out';
    const title = (output ? 'Output' : 'Input') + ' port · ' + n.name;
    const marked = selected && direction === pending.side;
    const cls =
      'port ' +
      direction +
      (marked ? ' armed' : '') +
      (highlight && pending.side !== direction ? ' available' : '');
    if (view) return <i className={cls} />;
    return (
      <button
        type="button"
        className={cls}
        data-port={direction}
        title={title + ' · drag or select to connect'}
        aria-label={title}
        aria-pressed={!!marked}
        onClick={() => connect(n.id, direction)}
      />
    );
  };
  return (
    <div
      className={
        'station ' +
        (current || '') +
        (dragging ? ' moved' : '') +
        (collision ? ' conflict' : '') +
        (highlight ? ' available' : '')
      }
      style={{ left: x - w / 2, top: y - h / 2, width: w, height: h, '--accent': color }}
      data-station={n.id}
    >
      <button
        type="button"
        className={'machine ' + (current || '') + (warning ? ' health-warning' : '')}
        data-node={n.id}
        aria-label={(view ? 'Inspect ' : 'Configure ') + n.name}
        title={
          (warning ? warning + '\n' : '') +
          n.name + ' · ' + sub + (view ? '' : ' · Drag to place, click to configure')
        }
        onClick={pending ? () => connect(n.id, pending.side === 'out' ? 'in' : 'out') : configure}
      >
        <div className="machine-head">
          <span>
            <Icon size={14} />
            {types[n.type]}
          </span>
          {current === 'skipped' ? (
            <SkipForward size={14} />
          ) : current ? (
            <Status status={current} short />
          ) : (
            <GripVertical size={16} className="grip" />
          )}
        </div>
        <div className="art">
          {n.type === 'condition' ? <Diverter /> : <Sprite id={id} size={Math.min(114, w - 22)} />}
          {warning && <span className="health-badge" aria-hidden="true">!</span>}
        </div>
        <b>{n.name}</b>
        <small>{label}</small>
      </button>
      {!first && side('in')}
      {!last && side('out')}
      {join && (
        <div className="join-label" title={'Join · ' + join + ' sources'}>
          {join}
        </div>
      )}
    </div>
  );
}

function repairLinks(factory, run) {
  const items = new Map();
  if (run) {
    for (const entry of run.feedback || [])
      for (const from of entry.fromIds) {
        const to = entry.strategy?.plannerId || entry.to;
        const key = JSON.stringify([from, to]);
        if (!items.has(key)) items.set(key, { from, to, when: 'repair', history: [] });
        const wire = items.get(key);
        wire.label = entry.strategy?.label;
        wire.history.push(entry);
      }
  } else if (factory.repair !== false && factory.maxRepairs !== 0) {
    for (const node of allNodes(factory))
      if (node.repairTo) items.set(node.id, { from: node.id, to: node.repairTo, when: 'repair' });
  }
  return [...items.values()];
}

function geometry(factory, width, height, drag, feedbackCount) {
  const { layers } = factory,
    count = layers.length;
  const gap = clamp(Math.floor((width - 44) / count), 188, 282);
  const w = clamp(gap - 52, 144, 194),
    h = height >= 595 ? 202 : 188;
  const sep = h + 28;
  const column = (i) => (i - (count - 1) / 2) * gap;
  const points = new Map();
  const bounds = { left: (-gap * count) / 2, right: (gap * count) / 2, top: -h / 2, bottom: h / 2 };
  for (const [i, layer] of layers.entries())
    for (const [j, node] of layer.nodes.entries()) {
      const position = drag?.id === node.id ? drag : node.position;
      const x = column(i) + (position?.x || 0);
      const y = sep * (j - (layer.nodes.length - 1) / 2) + (position?.y || 0);
      points.set(node.id, { node, layer, layerIndex: i, x, y, w, h });
      if (drag?.id === node.id) continue;
      bounds.left = Math.min(bounds.left, x - w / 2);
      bounds.right = Math.max(bounds.right, x + w / 2);
      bounds.top = Math.min(bounds.top, y - h / 2);
      bounds.bottom = Math.max(bounds.bottom, y + h / 2);
    }
  // The same return lanes as WireLayer extend outside the card bounds.
  // Include them when framing so a repair destination is never below the console.
  const tracks = [0, Number(feedbackCount) || 0];
  for (const edge of edgesFor(factory)) {
    const from = points.get(edge.from),
      to = points.get(edge.to);
    if (!from || !to) continue;
    if (to.layerIndex - from.layerIndex > 1 || to.x - from.x - from.w < 18) tracks[Number(from.y + to.y >= 0)]++;
  }
  const clearance = (n) => (n ? 38 + 23 * Math.min(3, n - 1) : 0);
  const left = bounds.left - 20,
    right = bounds.right + 20;
  const top = bounds.top - clearance(tracks[0]),
    bottom = bounds.bottom + clearance(tracks[1]);
  const footer = tracks[1] ? 20 : 56,
    header = 56;
  const freeHeight = Math.max(18, height - header - footer);
  const fitScale = Math.max(0.025, Math.min(1, width / (right - left), freeHeight / (bottom - top)));
  const rows = Math.max(...layers.map((l) => l.nodes.length));
  const standard = Math.max(
    width >= 900 ? 0.61 : 0.76,
    Math.min(1, width / (count * gap + 40), Math.max(18, height - 112) / (h + (rows - 1) * sep)),
  );
  function frame(scale) {
    return {
      scale,
      x: (right - left) * scale > width ? -left * scale : width / 2 - ((left + right) * scale) / 2,
      y: header + Math.max(0, freeHeight - (bottom - top) * scale) / 2 - top * scale,
    };
  }
  // Fit desktop side panels without cropping the last machine. On a phone
  // prefer legible, pannable cards; Fit to view remains available.
  const initialScale = Math.max(width >= 900 ? 0.61 : 0.76, Math.min(standard, fitScale));
  return { column, gap, points, bounds, standard, initial: frame(initialScale), fit: frame(fitScale) };
}

function collisionAt(points, id) {
  const p = points.get(id);
  if (!p) return false;
  for (const q of points.values())
    if (p !== q && Math.abs(p.x - q.x) < p.w + 12 && Math.abs(p.y - q.y) < p.h + 10) return true;
  return false;
}

function drawingPath(origin, end, port) {
  const x = origin.x + origin.w * (port.side === 'out' ? 0.5 : -0.5);
  const dx = clamp(Math.abs(x - end.x) / 2, 28, 160) * (port.side === 'out' ? 1 : -1);
  return (
    'M' +
    x +
    ' ' +
    origin.y +
    ' C' +
    (x + dx) +
    ' ' +
    origin.y +
    ' ' +
    (end.x - dx) +
    ' ' +
    end.y +
    ' ' +
    end.x +
    ' ' +
    end.y
  );
}

export function Floor({ factory, agents, run, open, onChange, cli, queueItems }) {
  const ref = useRef(null),
    pointer = useRef(null),
    suppress = useRef(false),
    saving = useRef(false);
  const [{ width, height }, setSize] = useState({ width: 1280, height: 560 });
  const [view, setView] = useState(null),
    [drag, setDrag] = useState(null),
    [panning, pan] = useState(false);
  const [pending, setPending] = useState(null),
    [cursor, setCursor] = useState(null);
  const [panel, show] = useState(null),
    [notice, say] = useState('');
  const layers = factory.layers,
    manual = factory.edges !== undefined;
  const edges = useMemo(() => edgesFor(factory), [factory]),
    feedback = repairLinks(factory, run);
  const health = useMemo(() => factoryHealth({ factory, agents, cli, run }), [factory, agents, cli, run]);
  const machineWarnings = useMemo(() => {
    const warnings = new Map();
    if (run) return warnings;
    for (const { action, title, detail } of health.findings) {
      const id = action?.node?.id;
      if (id == null) continue;
      const message = title + ': ' + detail;
      warnings.set(id, warnings.has(id) ? warnings.get(id) + '\n' + message : message);
    }
    return warnings;
  }, [health, run]);
  const issues = useMemo(() => {
    if (run) return [];
    const warnings = layers.filter((l) => !l.nodes.length).map((l) => l.name + ' has no nodes.');
    if (layers.length < 3) warnings.push('Add a working layer between the brief and output.');
    return warnings.concat(graphIssues(factory, agents));
  }, [factory, agents, run]);
  const geo = geometry(factory, width, height, drag, feedback.length);
  const { column, gap, points, bounds, standard } = geo;
  const { scale, x, y } = view || geo.initial;
  const overlap = drag && collisionAt(points, drag.id);
  const origin = pending && points.get(pending.id);
  const moving = !!drag || panning;
  const draw = origin && cursor ? drawingPath(origin, cursor, pending) : null;
  function reset() {
    pointer.current = null;
    setDrag(null);
    pan(false);
    setPending(null);
    setCursor(null);
    say('');
  }
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) =>
      setSize({ width: e.target.clientWidth, height: e.target.clientHeight }),
    );
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    reset();
    show(null);
    setView(null);
  }, [factory.id, run?.id]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => say(''), 4600);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape' && !panel) reset();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [panel]);
  useEffect(() => {
    if (!active(run)) return;
    const layer = layers[run.step];
    const focus = points.get(run.gate) || points.get(layer?.nodes[0]?.id);
    if (!focus) return;
    const fx = x + focus.x * scale,
      fy = y + focus.y * scale;
    if (fx < 72 || fx > width - 72 || fy < 95 || fy > height - 95)
      setView({ x: width / 2 - focus.x * scale, y: height / 2 - focus.y * scale, scale });
  }, [run?.step, run?.gate]);
  function zoomTo(amount, cx = width / 2, cy = height / 2) {
    const next = clamp(amount, Math.min(0.38, geo.fit.scale), 2.1);
    setView({ scale: next, x: cx - ((cx - x) * next) / scale, y: cy - ((cy - y) * next) / scale });
  }
  useEffect(() => {
    const el = ref.current;
    const wheel = (e) => {
      if (pointer.current) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey)
        zoomTo(scale * Math.exp(-e.deltaY * 0.003), e.clientX - rect.left, e.clientY - rect.top);
      else setView({ x: x - e.deltaX - (e.shiftKey ? e.deltaY : 0), y: y - (e.shiftKey ? 0 : e.deltaY), scale });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [x, y, scale, width, height]);
  async function commit(next) {
    if (run || saving.current) throw new Error('A change is already in progress.');
    saving.current = true;
    try {
      await onChange(next);
      show(null);
      reset();
    } finally {
      saving.current = false;
    }
  }
  async function place(next) {
    const updated = structuredClone(factory);
    const node = byId(allNodes(updated), next.id);
    if (!node) return;
    if (!next.x && !next.y) delete node.position;
    else node.position = { x: next.x, y: next.y };
    try {
      await commit(updated);
    } catch (e) {
      say(e.message);
      setDrag(null);
    }
  }
  function resetLayout() {
    const next = structuredClone(factory);
    for (const node of allNodes(next)) delete node.position;
    commit(next)
      .then(() => setView(null))
      .catch((e) => say(e.message));
  }
  function edit(edge) {
    reset();
    show({ kind: 'edge', edge });
  }
  function wire(start, id, side) {
    if (start.id === id) return reset();
    if (start.side === side) {
      setPending({ id, side });
      setCursor(null);
      return;
    }
    const from = start.side === 'out' ? start.id : id,
      to = start.side === 'in' ? start.id : id;
    if (!(points.get(from)?.layerIndex < points.get(to)?.layerIndex)) {
      reset();
      say('Connect an output to a later layer. Set a repair target for feedback.');
      return;
    }
    edit(suggestedWire(factory, from, to));
  }
  function connect(id, side) {
    if (run) return;
    if (pending) wire(pending, id, side);
    else {
      say('');
      setPending({ id, side });
      setCursor(null);
    }
  }
  function world(e) {
    const rect = ref.current.getBoundingClientRect();
    return { x: (e.clientX - rect.left - x) / scale, y: (e.clientY - rect.top - y) / scale };
  }
  function down(e) {
    if (e.button !== 0 || !e.isPrimary || pointer.current || saving.current) return;
    suppress.current = false;
    const button = e.target.closest('button'),
      station = e.target.closest('[data-station]');
    if (e.target.closest('.graph-wire') || (button && !station)) return;
    const side = button?.dataset.port;
    if (station && (run || (pending && !side))) return;
    if (!station && pending) reset();
    const id = station?.dataset.station;
    const start = points.get(id)?.node.position;
    pointer.current = { pointer: e.pointerId, id, side, start, view: { x, y, scale }, x: e.clientX, y: e.clientY };
    (button || e.currentTarget).setPointerCapture(e.pointerId);
  }
  function move(e) {
    const p = pointer.current;
    if (!p) {
      if (pending) setCursor(world(e));
      return;
    }
    if (e.pointerId !== p.pointer) return;
    const dx = e.clientX - p.x,
      dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < 4) return;
    if (!p.moved) {
      p.moved = true;
      suppress.current = true;
      setView(p.view);
    }
    if (p.side) {
      setPending({ id: p.id, side: p.side });
      setCursor(world(e));
    } else if (p.id) {
      const unit = e.altKey ? 1 : 8;
      const snap = (d, v) => Math.round(((v || 0) + d / p.view.scale) / unit) * unit;
      p.last = { id: p.id, x: snap(dx, p.start?.x), y: snap(dy, p.start?.y) };
      setDrag(p.last);
    } else {
      pan(true);
      setView({ ...p.view, x: p.view.x + dx, y: p.view.y + dy });
    }
  }
  function up(e) {
    const p = pointer.current;
    if (!p || e.pointerId !== p.pointer) return;
    pointer.current = null;
    pan(false);
    if (!p.moved) return;
    if (p.side) {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const id = target?.closest('[data-station]')?.dataset.station;
      if (!id) {
        reset();
        return;
      }
      wire(p, id, target.closest('[data-port]')?.dataset.port || (p.side === 'out' ? 'in' : 'out'));
    } else if (p.last) {
      if (collisionAt(geometry(factory, width, height, p.last, feedback.length).points, p.id)) {
        reset();
        say('That space is occupied. Drop the machine in a clear area.');
        return;
      }
      void place(p.last);
    }
  }
  const shifted = allNodes(factory).some((n) => n.position);
  const joinSources = new Map();
  for (const edge of edges) {
    if (!joinSources.has(edge.to)) joinSources.set(edge.to, new Set());
    joinSources.get(edge.to).add(edge.from);
  }
  const wiring = () => {
    reset();
    show({ kind: 'wiring' });
  };
  return (
    <section className={'floor designer' + (run ? ' monitoring' : '')}>
      <div
        ref={ref}
        className={'viewport design-viewport' + (moving ? ' moving' : '') + (origin ? ' connecting' : '')}
        style={{ '--dx': x + 'px', '--dy': y + 'px', '--dots': clamp(20 * scale, 12, 38) + 'px' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={reset}
        onLostPointerCapture={(e) => {
          if (pointer.current?.pointer === e.pointerId) reset();
        }}
        onClickCapture={(e) => {
          if (e.detail && suppress.current) {
            suppress.current = false;
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {layers.map((layer, i) => {
          const editable = !run && i > 0 && i < layers.length - 1;
          return (
            <div
              key={layer.id}
              className={'lane designer-lane ' + (run?.step === i && active(run) ? 'current' : '')}
              style={{ width: gap * scale, left: x + (column(i) - gap / 2) * scale }}
            >
              <div className="lane-heading">
                <button
                  type="button"
                  title={run ? layer.name : 'Manage layers'}
                  disabled={!!run}
                  className="layer-label"
                  onClick={() => open({ kind: 'layers' })}
                >
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  <b>{layer.name}</b>
                </button>
                {editable && layer.nodes.length < 4 && (
                  <IconButton
                    label={'Add node to ' + layer.name}
                    size={13}
                    icon={Plus}
                    onClick={() => open({ kind: 'node', layerId: layer.id })}
                  />
                )}
              </div>
            </div>
          );
        })}
        <div
          className="machine-plane"
          style={{ transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' }}
        >
          <WireLayer
            points={points}
            bounds={bounds}
            edges={edges}
            run={run}
            edit={edit}
            draw={draw}
            feedback={feedback}
            inspectFeedback={(edge) =>
              run
                ? show({ kind: 'repair', edge })
                : open({ kind: 'node', node: points.get(edge.from).node, layerId: points.get(edge.from).layer.id })
            }
          />
          {[...points.values()].map((point) => (
            <Machine
              key={point.node.id}
              point={point}
              warning={machineWarnings.get(point.node.id)}
              agents={agents}
              state={run?.results[point.node.id]}
              view={!!run}
              first={point.layerIndex === 0}
              last={point.layerIndex === layers.length - 1}
              open={open}
              connect={connect}
              pending={pending}
              dragging={drag?.id === point.node.id}
              collision={overlap && drag?.id === point.node.id}
              highlight={
                origin &&
                (pending.side === 'out'
                  ? point.layerIndex > origin.layerIndex
                  : point.layerIndex < origin.layerIndex)
              }
              join={
                joinSources.get(point.node.id)?.size > 1 &&
                (manual || point.node.join === 'any') &&
                (point.node.join || 'all')
              }
            />
          ))}
          {layers.map(
            (layer, i) =>
              !layer.nodes.length &&
              !run && (
                <button
                  type="button"
                  key={layer.id}
                  className="emptyNode"
                  style={{ left: column(i) - 72, width: 144, top: -45 }}
                  onClick={() => open({ kind: 'node', layerId: layer.id })}
                >
                  <Plus />
                  Add node
                </button>
              ),
          )}
        </div>
      </div>
      <div className="tools zoom">
        <IconButton
          label="Zoom out"
          icon={Minus}
          disabled={scale <= Math.min(0.38, geo.fit.scale)}
          onClick={() => zoomTo(scale / 1.2)}
        />
        <button type="button" onClick={() => setView({ ...geo.initial, scale: standard })} title="Reset zoom">
          {Math.round((scale / standard) * 100)}%
        </button>
        <IconButton label="Zoom in" icon={Plus} disabled={scale >= 2.1} onClick={() => zoomTo(scale * 1.2)} />
        <i />
        <IconButton label="Fit to view" icon={Scan} onClick={() => setView(geo.fit)} />
      </div>
      <div className="tools manage">
        <Health health={health} factory={factory} agents={agents} cli={cli} run={run} queueItems={queueItems} open={open} wiring={wiring} />
        <i />
        {!run && shifted && <IconButton icon={RotateCcw} label="Reset layout" onClick={resetLayout} />}
        <button
          type="button"
          onClick={wiring}
          title={run ? 'Inspect run connections' : 'Manage wiring and connection conditions'}
          aria-label={run ? 'Run connections' : manual ? 'Manual wiring' : 'Auto wiring'}
        >
          <Cable />
          <span>{run ? 'Connections' : manual ? 'Manual wiring' : 'Auto wiring'}</span>
          <ChevronDown className="route-expand" />
        </button>
        {!run && (
          <>
            <i />
            <button
              type="button"
              aria-label="Manage layers"
              title="Manage layers"
              onClick={() => open({ kind: 'layers' })}
            >
              <Layers />
              <span>Manage layers</span>
            </button>
          </>
        )}
      </div>
      {origin || notice ? (
        <button type="button" className="drawing-hint" onClick={reset}>
          <span>
            {notice ||
              'Connect ' +
                origin.node.name +
                ' · select ' +
                (pending.side === 'out' ? 'a later input' : 'an earlier output')}
          </span>
          <X />
        </button>
      ) : (
        issues.length > 0 && (
          <button type="button" className="drawing-hint blocked" onClick={wiring} title={issues.join('\n')}>
            <TriangleAlert />
            <span>
              {issues.length} {issues.length === 1 ? 'wiring issue' : 'wiring issues'}
            </span>
          </button>
        )
      )}
      {panel?.kind === 'wiring' && (
        <RoutingDialog
          factory={factory}
          run={run}
          issues={issues}
          close={() => show(null)}
          commit={commit}
          edit={edit}
        />
      )}
      {panel?.kind === 'edge' && (
        <ConnectionDialog factory={factory} run={run} edge={panel.edge} close={() => show(null)} commit={commit} />
      )}
      {panel?.kind === 'repair' && (
        <Dialog
          title="Repair feedback"
          subtitle={points.get(panel.edge.from)?.node.name + ' → ' + points.get(panel.edge.to)?.node.name}
          close={() => show(null)}
        >
          {panel.edge.history.map((item) => (
            <div key={item.to + ':' + item.attempt}>
              <b>
                {item.strategy?.plannerId && (points.get(item.to)?.node.name || item.to) + ' · '}
                Attempt {item.attempt} · {time(item.time)}
              </b>
              <RepairStrategy strategy={item.strategy} />
              <pre>{item.message}</pre>
            </div>
          ))}
        </Dialog>
      )}
    </section>
  );
}
export function FilesPanel({ run, open }) {
  return (
    <div className="file-list">
      {run?.files.length ? (
        run.files.map((f) => (
          <div key={f.kind} className="row">
            {f.kind === 'patch' ? <FileCode /> : <FileText />}
            <button className="link" onClick={() => open({ kind: 'file', file: f })}>
              {f.name}
            </button>
            <small>{(f.size / 1024).toFixed(1)} KB</small>
            <a href={fileLink(run, f)} download={f.name}>
              <Download /> Download
            </a>
          </div>
        ))
      ) : (
        <p>
          {run?.mode === 'preview'
            ? 'Preview simulates the flow without creating files.'
            : 'Live patches appear at review. The handoff report is available after delivery.'}
        </p>
      )}
    </div>
  );
}
export function Console({ run, factory, cli, open, loaded }) {
  const [tab, setTab] = useState('Activity'),
    [collapsed, setCollapsed] = useState(false),
    [large, setLarge] = useState(false);
  const ref = useRef(),
    following = useRef(true);
  const nodes = allNodes(factory);
  const events = run?.events || [
    {
      label: 'System',
      message: 'Loaded ' + factory.name + '  ·  ' + factory.layers.length + ' layers, ' + nodes.length + ' nodes',
      level: 'info',
    },
    {
      label: 'Codex',
      message: cli.available ? 'Local CLI detected  ·  v' + cli.version : cli.error,
      level: cli.available ? 'success' : 'warn',
    },
    { label: 'Workspace', message: factory.source
      ? [factory.projectName, factory.source, factory.ref || 'HEAD'].filter(Boolean).join(' · ')
      : 'Shipping calculator  ·  Bundled example', level: 'info' },
  ];
  useLayoutEffect(() => {
    if (ref.current && following.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [run?.events?.at(-1)?.time, tab, collapsed]);
  useEffect(() => {
    following.current = true;
    setTab('Activity');
    setCollapsed(false);
  }, [run?.id]);
  const tabs = [
    ['Activity', Terminal],
    ['Artifacts', Box],
    ['Brief', FileText],
  ];
  const task = run || factory.layers[0].nodes[0];
  return (
    <section className={'console ' + (large ? 'large ' : '') + (collapsed ? 'collapsed' : '')}>
      <div className="row tabbar">
        {tabs.map(([label, Icon]) => (
          <button
            className={label === tab && !collapsed ? 'selected' : ''}
            key={label}
            onClick={() => {
              setTab(label);
              setCollapsed(false);
            }}
          >
            <Icon />
            {label}
            {label === 'Artifacts' && !!run?.files.length && <code>{run.files.length}</code>}
          </button>
        ))}
        <span className="spacer" />
        {run && (
          <button className="details" onClick={() => open({ kind: 'summary' })}>
            Run details <ArrowRight />
          </button>
        )}
        <IconButton
          label={large ? 'Restore panel' : 'Expand panel'}
          icon={large ? Minimize2 : Maximize2}
          onClick={() => {
            setLarge(!large);
            setCollapsed(false);
          }}
        />
        <IconButton
          label={collapsed ? 'Show panel' : 'Hide panel'}
          icon={collapsed ? ChevronUp : ChevronDown}
          onClick={() => setCollapsed(!collapsed)}
        />
      </div>
      {!collapsed && (
        <div
          className="console-body"
          ref={ref}
          onScroll={(e) => {
            const el = e.currentTarget;
            following.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 10;
          }}
        >
          {tab === 'Activity' ? (
            events.map((e, i) => {
              const Icon = { warn: AlertCircle, error: Octagon, success: CheckCircle2 }[e.level] || Info;
              return (
                <div className={'event ' + e.level} key={i}>
                  <time>{time(e.time || loaded)}</time>
                  <Icon size={14} />
                  <b title={e.label}>{e.label}</b>
                  <span>{e.message}</span>
                </div>
              );
            })
          ) : tab === 'Artifacts' ? (
            <FilesPanel run={run} open={open} />
          ) : (
            <div className="mini-brief">
              <b>{task.brief || 'No default task brief yet.'}</b>
              <p>{task.criteria}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
