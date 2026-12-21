import { allNodes, checks, scenarioLabel, verifiedPatch, verifiedProject } from './blueprint.mjs';
import { edgesFor, graphIssues, incomingFor } from './graph.mjs';

// A route is a scheduler outcome, not a single path: parallel siblings
// contribute together. Bound the work for highly branched designs.
function routes(factory, nodes, writer) {
  const edges = edgesFor(factory);
  // Match requireDelivery: always can continue diagnostics, but only an
  // explicit failure handler that completes can recover a nonblocking step.
  const handlers = edges.filter(edge => edge.when === 'failure' &&
    nodes.some(n => n.id === edge.to && n.type !== 'output'));
  let states = [{ results: {}, labels: [] }];
  let truncated = false;
  for (const node of nodes) {
    const outgoing = edges.filter((edge) => edge.from === node.id);
    const split = outgoing.some((edge) => ['yes', 'no'].includes(edge.when));
    const outcomes = split ? ['yes', 'no'] : ['completed'];
    const blocking = node.type === 'check' || node.type === 'scenario' || node.review || writer(node);
    if (!blocking && handlers.some(edge => edge.from === node.id)) outcomes.push('failed');
    const next = [];
    for (const state of states) {
      const active = incomingFor(node, edges, state.results).run;
      for (const outcome of active ? outcomes : ['skipped']) {
        const branch = ['yes', 'no'].includes(outcome) ? outcome : undefined;
        const results = { ...state.results, [node.id]: { status: branch ? 'completed' : outcome, branch } };
        const labels = branch || outcome === 'failed'
          ? [...state.labels, node.name + (node.name.endsWith('?') ? ' ' : ': ') + outcome] : state.labels;
        next.push({ results, labels });
      }
    }
    truncated ||= next.length > 64;
    states = next.slice(0, 64);
  }
  const recovered = ({ results }) => nodes.every(node => results[node.id].status !== 'failed' ||
    handlers.some(edge => edge.from === node.id && results[edge.to].status === 'completed'));
  return { states: states.filter(recovered), truncated };
}

// Match preflight selections, not arbitrary commands or their output.
function pythonSuite(node) {
  if (node.type !== 'check' || !node.checks?.includes('command') || !Array.isArray(node.argv)) return;
  const [python, flag, module, runner, ...args] = node.argv;
  if (python !== 'python' || flag !== '-B' || module !== '-m') return;
  if (runner === 'pytest' && args.length === 2 && args[0] === '-p' && args[1] === 'no:cacheprovider')
    return runner;
  if (runner !== 'unittest' || args.shift() !== 'discover') return;
  if (args[0] === '-s') {
    const directory = args[1];
    // Preflight emits project-relative POSIX paths, never drive prefixes or backslashes.
    if (typeof directory !== 'string' || directory.includes('\\') || /^[A-Za-z]:/.test(directory) ||
      directory.split('/').some(part => !part || part === '.' || part === '..')) return;
    args.splice(0, 2);
  }
  if (!args.length || (args.length === 2 && args[0] === '-p' && args[1] === '*_test.py')) return runner;
}

function evidence(node, result, run) {
  const status = result?.status;
  const row = { title: node.name, gap: status === 'failed', skipped: status === 'skipped' };
  if (run.mode === 'preview')
    return { ...row, detail: 'Preview · ' + (status || 'pending') + ' · unverified' };
  if (run.mode === 'live' && node.type === 'gate' && run.factory.verification) {
    if (result?.verificationError) return { ...row, gap: true, detail: 'Project verification failed · ' + result.verificationError };
    const proof = result?.projectVerification;
    if (result?.patchId === run.checkpoint && ['waiting', 'completed'].includes(status) &&
        verifiedProject(proof, run.factory.verification, run.checkpoint, run.sourceRevision))
      return { ...row, detail: status + ' · ' + proof.tests + ' project tests passed · ' + proof.skipped + ' skipped' +
        (proof.runtime ? ' · ' + proof.runtime.tests + ' runtime checks' : '') };
    return { ...row, unverified: true, detail: (status || 'No result') + ' · project verification unverified' };
  }
  if (run.mode === 'live' && node.type === 'gate' && run.factory.fullVerification) {
    if (result?.verificationError) return { ...row, gap: true, detail: 'Full verification failed · ' + result.verificationError };
    if (result?.patchId && run.sourceRevision && verifiedPatch(result.verification, result.patchId, run.sourceRevision)
      && ['waiting', 'completed'].includes(status))
      return { ...row, detail: status + ' · full verification passed' };
    return { ...row, unverified: true, detail: (status || 'No result') + ' · full verification unverified' };
  }
  if (status !== 'completed' || run.mode !== 'live')
    return { ...row, unverified: true, detail: (status || 'No result') + ' · unverified' };
  if (node.type === 'check') {
    const report = result.text || '';
    const skipped = /^(?:Skipped:|[#ℹ] skipped [1-9]\d*\b)/m.test(report);
    const tested = node.checks.includes('tests') && /^Node tests\r?\n[1-9]\d* Node test\(s\) passed\./m.test(report);
    const scenario = node.checks.includes('scenario') && /^Shipping scenarios\r?\nShipping scenarios passed:/m.test(report);
    const detail = ['Completed', skipped && 'skips reported', tested && 'Node tests passed',
      scenario && 'scenario passed', !tested && !scenario && 'test coverage unverified'].filter(Boolean).join(' · ');
    return { ...row, detail, skipped, unverified: !tested && !scenario };
  }
  return { ...row, detail: 'Completed' + (result.branch ? ' · ' + result.branch : '') };
}

export function factoryHealth({ factory, agents, cli, run }) {
  if (run) {
    factory = run.factory;
    agents = run.agents;
  }
  const nodes = allNodes(factory);
  const issues = graphIssues(factory, agents);
  const rows = [];
  const add = (title, detail, action, gap = false, secondary) =>
    rows.push({ title, detail, action: run ? undefined : action, secondary: run ? undefined : secondary, gap });
  const edit = (node) => node ? { kind: 'node', node, layerId: factory.layers.find(l => l.nodes.includes(node)).id }
    : { kind: 'node' };
  const settings = { kind: 'factory' };
  const role = (node) => agents?.find(a => a.id === node.agentId);
  const writer = (node) => node.type === 'agent' && role(node)?.access === 'workspace-write';
  add('Wiring', issues.join(' ') || 'Valid graph', { kind: 'wiring' }, !!issues.length);
  for (const node of nodes.filter(n => n.needsProjectRule))
    add(node.name, 'Review and save this rule for the selected project before running.', edit(node), true);
  add('Source', factory.source ? 'Local Git · ' + factory.source + ' · ' + (factory.ref || 'HEAD') : 'Bundled example', settings);
  if (factory.scope?.length) add('Snapshot scope', factory.scope.join(' · '), settings);
  if (factory.guards?.length) add('Architecture', factory.guards.length + ' rules on added lines', settings);
  add('Environment', run ? (run.sourceRevision ? 'Snapshot · ' + run.sourceRevision : 'Snapshot unverified')
    : (cli?.available ? 'CLI detected' : 'CLI unavailable or unverified') + ' · workspace unverified · scan in Factory settings',
    settings, !run && !cli?.available);
  const workers = nodes.filter(n => n.type === 'agent');
  if (!workers.length) add('Workers', 'No agents configured', edit(), true);
  for (const n of workers) {
    const agent = role(n);
    add(n.name, agent ? [agent.name, agent.access, n.review && 'review'].filter(Boolean).join(' · ') : 'Missing agent', edit(n), !agent);
  }
  const routeStart = rows.length;
  if (!issues.length) {
    const { states, truncated } = routes(factory, nodes, writer);
    if (truncated) add('Routes', 'Branch limit reached · remaining routes unverified', { kind: 'wiring' }, true);
    for (const { labels, results } of states) {
      const title = labels.join(' → ') || 'Main route';
      const active = nodes.filter(n => results[n.id].status === 'completed');
      const last = active.findLast(writer);
      const after = active.slice(active.indexOf(last) + 1);
      const docs = after.some(n => n.type === 'condition' && n.target === 'docs' && results[n.id].branch === 'yes');
      const suites = after.filter(n => n.type === 'check' || n.type === 'scenario');
      const configured = suites.flatMap(n => n.checks || []);
      const python = suites.map(pythonSuite).find(Boolean);
      const tests = python || configured.includes('tests') || (!factory.source && configured.includes('scenario'));
      const gate = after.find(n => n.type === 'gate');
      const full = factory.fullVerification && gate;
      const profile = factory.verification && gate;
      const proof = profile && run?.results?.[gate.id]?.projectVerification;
      const coverage = !last ? 'Read-only · no patch tests required' : docs ? 'Docs only · code tests exempt'
        : profile ? 'Project tests · ' + factory.verification.kind + (run
          ? verifiedProject(proof, factory.verification, run.checkpoint, run.sourceRevision)
            ? ' · ' + proof.tests + ' passed' : ' · unverified'
          : ' · required at ' + gate.name)
        : python ? 'Python ' + python + ' configured · ' + (run ? 'coverage unverified' : 'not run')
        : tests ? 'Tests configured' : full ? 'Full verification configured at ' + gate.name
        : configured.includes('command') ? 'Custom command configured · test coverage unknown'
        : 'No code tests after ' + last.name;
      const names = suites.map(n => n.name + ': ' + (n.type === 'scenario' ? scenarioLabel(n, 'file assertions')
        : n.checks?.map(c => checks[c]?.[0]).join(', ') || 'no checks'));
      const custom = suites.find(n => n.type === 'check' && n.checks?.includes('command'));
      const check = custom || suites.find(n => n.type === 'check');
      const missing = !!last && !docs && !tests && !full && !profile;
      const finding = custom ? 'Custom command · Test coverage unknown' : 'Missing tests';
      add(missing ? [check?.name || last.name, finding, title].join(' · ') : title,
        [coverage, ...names].join(' · '), edit(check), missing, missing ? settings : undefined);
      if (last) {
        const review = after.find(n => n.type === 'agent' && n.review && role(n)?.access === 'read-only');
        add(title + ' · Review', review ? 'Independent · ' + review.name : 'No independent review after ' + last.name,
          edit(review || workers.find(n => n.review)), !review);
        add(title + ' · Approval', gate ? gate.name + ' after ' + last.name : 'No approval gate after ' + last.name,
          edit(gate || nodes.find(n => n.type === 'gate')), !gate);
      }
      const output = active.find(n => n.type === 'output');
      const handoff = title + ' · Handoff';
      if (!output) add(handoff, 'No active output', { kind: 'wiring' }, true);
      else add(handoff, output.name + (output.patch ? ' · Patch + report' : ' · Report only · patch export disabled'),
        edit(output), !!last && !output.patch);
    }
  } else add('Coverage', 'Routes unverified · resolve wiring first', { kind: 'wiring' });
  const routeEnd = rows.length;
  const repairs = factory.repair === false ? 0 : factory.maxRepairs ?? 1;
  add('Repair & budget', 'Repairs: ' + repairs + ' · tokens: ' + (factory.tokenBudget || 'uncapped') +
    ' · review reserve: ' + (factory.reviewReserve || 0), settings);
  const evidenceRows = run ? nodes.map(n => evidence(n, run.results?.[n.id], run)) : [];
  if (run?.mode === 'live' && run.baseline?.status)
    evidenceRows.unshift({ title: 'Snapshot baseline', detail: run.baseline.status + ' · not patch verification' });
  if (run?.mode === 'live' && run.status === 'failed' && !evidenceRows.some(r => r.gap))
    evidenceRows.unshift({ title: 'Run failed', detail: 'No failed step recorded', gap: true });
  const findings = rows.filter(r => r.gap);
  const gaps = findings.length;
  const summary = run?.mode === 'preview' ? 'Preview' : evidenceRows.some(r => r.gap) ? 'Failed'
    : gaps ? gaps + (gaps === 1 ? ' gap' : ' gaps') : !run ? 'Configured'
    : evidenceRows.some(r => !r.skipped && r.unverified) ? 'Unverified'
    : evidenceRows.some(r => r.skipped) ? 'Skips' : 'Evidence';
  const coverage = rows.slice(routeStart, routeEnd).filter(r => !r.gap);
  const configuration = [...rows.slice(0, routeStart), ...rows.slice(routeEnd)].filter(r => !r.gap);
  return { rows, findings, coverage, configuration, evidenceRows, summary, alert: !!gaps || summary === 'Failed' };
}
