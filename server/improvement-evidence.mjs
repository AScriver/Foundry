import { allNodes, byId, reviewVerdict, verifiedProfile, verifiedProject } from '../shared/blueprint.mjs';
import { summarizeRun } from '../shared/metrics.mjs';

const positive = (number) => Number.isSafeInteger(number) && number > 0;

// Only recognize test entry points; a command that inventories a project or
// compiles it is useful, but exit status alone is not behavioral evidence.
export function testRunner(argv) {
  if (!Array.isArray(argv)) return;
  const [exe, command, subcommand] = argv;
  if (exe === 'node' && command === '--test') return 'node';
  if (exe === 'python' && command === '-m' && ['unittest', 'pytest'].includes(subcommand)) return subcommand;
  if (exe === 'python' && command === '-B' && subcommand === '-m' &&
      ['unittest', 'pytest'].includes(argv[3])) return argv[3];
  if (['dotnet', 'cargo', 'go'].includes(exe) && command === 'test') return exe;
}

// Parse the complete captured report, before the UI clips or combines checks.
// A known command with an unrecognized reporter or no positive count is not proof.
export function commandPasses(check, argv, report) {
  if (typeof report !== 'string') return 0;
  const text = report.replace(/\r/g, '').trim();
  if (check === 'tests') return Number(/^(\d+) Node test\(s\) passed\./.exec(text)?.[1] || 0);
  if (check !== 'command') return 0;
  function last(pattern) {
    const count = Number([...text.matchAll(pattern)].at(-1)?.[1]);
    return positive(count) ? count : 0;
  }
  switch (testRunner(argv)) {
    case 'node':
      return last(/^[#ℹ] tests \d+\n[#ℹ] suites \d+\n[#ℹ] pass (\d+)\n[#ℹ] fail 0$/gm);
    case 'unittest': {
      const result = /(?:^|\n)Ran (\d+) tests? in [^\n]+\n+OK(?: \(([^\n]+)\))?$/.exec(text);
      if (!result) return 0;
      const omitted = [...(result[2] || '').matchAll(/(?:skipped|expected failures)=(\d+)/g)]
        .reduce((n, match) => n + Number(match[1]), 0);
      const count = Number(result[1]) - omitted;
      return positive(count) ? count : 0;
    }
    case 'pytest':
      return last(/^=*\s*(\d+) passed(?:, [\d\w ]+)* in \d+(?:\.\d+)?s\s*=*$/gm);
    case 'dotnet':
      return last(/^Passed!\s+-\s+Failed:\s*0,\s+Passed:\s*(\d+),\s+Skipped:\s*\d+,\s+Total:\s*\d+/gm);
    case 'cargo':
      return [...text.matchAll(/^test result: ok\. (\d+) passed; 0 failed;/gm)]
        .reduce((n, match) => n + Number(match[1]), 0);
    case 'go':
      return /^ok\s+\S+/m.test(text) ? [...text.matchAll(/^--- PASS: Test\S+/gm)].length : 0;
    default:
      return 0;
  }
}

export function baselinePasses(baseline, factory, revision) {
  if (baseline?.status !== 'passed' || !Array.isArray(baseline.results) ||
      !baseline.results.every((result) => result.ok === true)) return 0;
  if (factory.verification) {
    const proof = baseline.projectVerification;
    return verifiedProfile(proof, factory.verification, revision) && proof.skipped === 0 ? proof.tests : 0;
  }
  // The same tests may run in multiple nodes, so don't sum duplicate suites.
  return Math.max(0, ...baseline.results.map((r) => commandPasses(r.check, r.argv, r.output)));
}

// Follow the edges that actually fired, not every possible path in the blueprint.
function upstream(results, id) {
  const ids = new Set([id]);
  for (const key of ids)
    for (const edge of results[key]?.matchedEdges || [])
      if (results[edge.from]?.status === 'completed') ids.add(edge.from);
  return ids;
}

function approved(gate, step, decisions) {
  return (
    !!gate &&
    !!step.attempt &&
    decisions.every(
      (d) =>
        d?.action === 'approve' &&
        d.nodeId === gate.id &&
        d.attempt === step.attempt &&
        d.time === step.decision?.time &&
        Date.parse(d.time) >= Date.parse(step.started) &&
        Date.parse(d.time) <= Date.parse(step.finished),
    )
  );
}

function verified(v, sourceRevision, patchId) {
  return (
    v?.passed === true &&
    v.built === true &&
    Number.isSafeInteger(v.tests) &&
    v.tests > 0 &&
    v.skipped === 0 &&
    v.patchId === patchId &&
    v.sourceRevision === sourceRevision
  );
}

function deliveryEvidence(run) {
  const blockers = [];
  const { factory, results = {}, approval, sourceRevision } = run;
  const nodes = allNodes(factory);
  const completed = nodes.filter((n) => results[n.id]?.status === 'completed');
  const access = (n) => n.type === 'agent' && byId(run.agents || [], n.agentId)?.access;
  const writer = completed.findLast((n) => access(n) === 'workspace-write');
  const gate = completed.findLast((n) => n.type === 'gate');
  const step = results[gate?.id];
  const output = nodes.at(-1);
  const digest = results[output?.id]?.patchId;
  const patchId = typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? digest : null;
  if (run.mode !== 'live' || run.status !== 'completed' || !run.finished || !sourceRevision)
    blockers.push('Finish a live run against a known source revision.');
  // Only the current attempt counts. Previous failures are retained for metrics.
  if (
    Object.keys(run.invalidated || {}).length ||
    nodes.some((n) => !['completed', 'skipped'].includes(results[n.id]?.status))
  )
    blockers.push('Resolve all failed, incomplete or invalidated steps.');

  const path = upstream(results, gate?.id);
  const afterWriter = completed
    .slice(completed.indexOf(writer) + 1, completed.indexOf(gate))
    .filter(
      (n) =>
        writer &&
        path.has(n.id) &&
        upstream(results, n.id).has(writer.id) &&
        Date.parse(results[n.id].started) >= Date.parse(results[writer.id].finished) &&
        Date.parse(results[n.id].finished) <= Date.parse(step?.started),
    );
  if (
    !writer ||
    !path.has(writer.id) ||
    !upstream(results, output?.id).has(gate?.id) ||
    output?.type !== 'output' ||
    results[output.id]?.status !== 'completed' ||
    !patchId ||
    patchId !== run.checkpoint ||
    patchId !== step?.patchId ||
    patchId !== approval?.patchId
  )
    blockers.push('Deliver the same patch that was reviewed after the final edit.');
  if (!approved(gate, step, [step?.decision, run.decisions?.at(-1), approval]))
    blockers.push('Approve the final gate for this attempt.');

  if (
    !afterWriter.some(
      (n) =>
        n.review &&
        access(n) === 'read-only' &&
        (results[n.id].textTruncated ? results[n.id].verdict : reviewVerdict(results[n.id].text || '')) === 'PASS',
    )
  )
    blockers.push('Obtain a read-only reviewer’s explicit PASS on the final edit.');
  // These checks throw on failure or empty results. Only syntax can be skipped.
  const checks = afterWriter.filter((n) => n.type === 'check').flatMap((n) => n.checks);
  const docs = afterWriter.findLast((n) => n.type === 'condition' && n.target === 'docs');
  if (!checks.includes('changes')) blockers.push('Check patch integrity after the final edit.');
  const code = !docs || results[docs.id].branch !== 'yes';
  return { blockers, patchId, step, writer, afterWriter, checks, code };
}

// A normal delivery need not have commissioned a before/after improvement
// study. It still needs counted post-edit tests, independent review and a
// current approval on the delivered patch. Never relax a configured profile.
export function verifiedRepair(run, { writerId, fromId, check }) {
  const proof = deliveryEvidence(run);
  const blocker = byId(proof.afterWriter, fromId);
  if (proof.blockers.length || proof.writer?.id !== writerId || !blocker) return false;
  // Green sibling tests cannot stand in for the failing suite when it
  // subsequently discovers zero tests, skips all cases or changes reporter.
  if (check && (!blocker.checks?.includes(check) || run.results[fromId].skippedChecks?.includes(check)))
    return false;
  if ((check === 'tests' || (check === 'command' && testRunner(blocker.argv))) &&
      !positive(run.results[fromId].testCounts?.[check])) return false;
  if (run.factory.fullVerification || run.factory.verification)
    return evaluateImprovement(run, !run.factory.fullVerification).eligible;
  return run.baseline?.status !== 'failed' && proof.afterWriter.some(node =>
    node.type === 'check' && node.checks.some(check =>
      (check === 'tests' || (check === 'command' && testRunner(node.argv))) &&
      positive(run.results[node.id].testCounts?.[check])));
}

export function evaluateImprovement(run, project = false) {
  const { workMs, waitMs, tokens, partial, repairs, retries } = summarizeRun(run);
  const metrics = { workMs, waitMs, tokens, partial, repairs, retries };
  const { factory, results = {}, sourceRevision } = run;
  const { blockers, patchId, step, afterWriter, checks, code } = deliveryEvidence(run);
  if (!project && code && !checks.some((c) => ['tests', 'command'].includes(c)))
    blockers.push('Run project tests or a project command on the final code.');
  if (project) {
    const baseline = run.baseline?.results;
    const proof = step?.projectVerification;
    if (factory.verification) {
      if (!verifiedProject(proof, factory.verification, patchId, sourceRevision) || proof.skipped !== 0 ||
          !baselinePasses(run.baseline, factory, sourceRevision))
        blockers.push('Verify the project profile on both the original revision and the reviewed patch with passing tests and no skips.');
    } else if (code && !afterWriter.some(node => node.type === 'check' && node.checks.some(check => {
      if (check !== 'tests' && (check !== 'command' || !testRunner(node.argv))) return false;
      const report = results[node.id];
      // Built-in Node checks before structured counters included this exact
      // count header in their check text. Never borrow it for a command.
      const passed = report.testCounts?.[check] ??
        (check === 'tests' ? Number(/^(\d+) Node test\(s\) passed\./m.exec(report.text || '')?.[1]) : 0);
      if (!positive(passed)) return false;
      return baseline?.some(r => r.nodeId === node.id && r.check === check &&
        (check === 'tests' || JSON.stringify(r.argv) === JSON.stringify(node.argv)) &&
        positive(commandPasses(check, r.argv, r.output)));
    }))) blockers.push('Require a positive test count on the baseline and final code. Inventory and build commands do not run tests.');
    const verifiedChecks = afterWriter
      .filter((n) => n.type === 'check')
      .every((node) =>
        node.checks
          .filter((check) => check === 'tests' || check === 'command')
          .every((check) =>
            baseline?.some(
              (result) =>
                result.nodeId === node.id &&
                result.check === check &&
                (check !== 'command' || JSON.stringify(node.argv) === JSON.stringify(result.argv)),
            ),
          ),
      );
    if (
      !factory.source ||
      factory.fullVerification ||
      !factory.requireApproval ||
      run.expectedRevision !== sourceRevision ||
      !verifiedChecks ||
      run.baseline?.status !== 'passed' ||
      !Array.isArray(baseline) ||
      (!factory.verification && !baseline.length) ||
      !baseline.every((result) => result.ok === true)
    )
      blockers.push('Require the project’s passing baseline, configured checks and final approval.');
  } else if (factory.fullVerification !== true || !verified(step?.verification, sourceRevision, patchId))
    blockers.push('Require a successful full build and tests with no skips for this source and patch.');
  return { eligible: !blockers.length, blockers, patchId, metrics };
}
