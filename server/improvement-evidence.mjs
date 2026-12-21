import { allNodes, byId, reviewVerdict } from '../shared/blueprint.mjs';
import { summarizeRun } from '../shared/metrics.mjs';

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

export function evaluateImprovement(run, project = false) {
  const { workMs, waitMs, tokens, partial, repairs, retries } = summarizeRun(run);
  const metrics = { workMs, waitMs, tokens, partial, repairs, retries };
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
  if ((!docs || results[docs.id].branch !== 'yes') && !checks.some((c) => ['tests', 'command'].includes(c)))
    blockers.push('Run project tests or a project command on the final code.');
  if (project) {
    const baseline = run.baseline?.results;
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
      !baseline?.length ||
      !baseline.every((result) => result.ok === true)
    )
      blockers.push('Require the project’s passing baseline, configured checks and final approval.');
  } else if (factory.fullVerification !== true || !verified(step?.verification, sourceRevision, patchId))
    blockers.push('Require a successful full build and tests with no skips for this source and patch.');
  return { eligible: !blockers.length, blockers, patchId, metrics };
}
