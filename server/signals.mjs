import { summarizeRun } from '../shared/metrics.mjs';
import { preventionFor } from '../shared/prevention.mjs';
import { diffAssertions, jsonAssertions } from '../shared/blueprint.mjs';

// Recommend a constraint from the kind of check that failed. Never borrow
// filenames, selected values, reviewer text or logs for a generated prompt.
function preventionPlan(kind, failedRules) {
  if (kind === 'rework' && failedRules.length) {
    if (failedRules.every(rule => Object.hasOwn(jsonAssertions, rule.operator)))
      return { strategy: 'api', invariant: 'The producer must enforce the expected JSON contract, including missing versus null values and exact types.' };
    if (failedRules.every(rule => Object.hasOwn(diffAssertions, rule.operator)))
      return { strategy: 'static', invariant: 'Reject the out-of-scope edit while allowing the intended change. Preserve the existing path restrictions.' };
  }
  return preventionFor(kind);
}

// A project gets a project task, never a request to change the orchestrator.
// Descriptions use fixed vocabulary; the linked run holds private diagnostics.
function projectSignals(run, m) {
  const signals = [];
  const failed = (type) => m.nodes.filter((n) => n.type === type && n.attempts.some((a) => a.status === 'failed'));
  const checks = failed('check');
  const regression = checks.some((n) => n.attempts.some((a) => a.reason === 'regression'));
  const setup = checks.some((n) => n.attempts.some((a) => ['existing', 'environment'].includes(a.reason)));
  const scenarios = new Set(failed('scenario').map(n => n.id));
  const scenario = scenarios.size > 0;
  const failedRules = [];
  const revision = /^[a-f0-9]{40,64}$/.test(run.sourceRevision) ? run.sourceRevision.slice(0, 12) : '';
  const checkKinds = new Set();
  for (const node of run.factory.layers.flatMap((l) => l.nodes)) {
    if (scenarios.has(node.id)) failedRules.push(...(node.assertions || []));
    if (!checks.some((n) => n.id === node.id)) continue;
    if (node.checks?.includes('tests')) checkKinds.add('Node tests');
    if (node.checks?.includes('command'))
      checkKinds.add(
        ['node', 'python', 'dotnet', 'go', 'cargo', 'java', 'git'].includes(node.argv?.[0])
          ? node.argv[0] + ' command'
          : 'project command',
      );
  }
  const facts = [
    revision && 'Source ' + revision + '.',
    regression && 'A check failed after passing on the baseline.',
    checks.length && !regression && 'Project verification failed on at least one attempt.',
    checkKinds.size && 'Affected suites include: ' + [...checkKinds].join(', ') + '.',
    scenario && 'An independent scenario failed.',
    failed('agent').some((n) => n.review) && 'A reviewer attempt failed.',
    m.repairs > 0 && 'Writer repairs: ' + m.repairs + '.',
    m.retries > 0 && 'Resumes: ' + m.retries + '.',
    run.status === 'completed' ? 'The run ultimately completed.' : 'The run did not complete.',
  ]
    .filter(Boolean)
    .join(' ');
  const add = (kind, title, brief, criteria) =>
    signals.push({ kind, title, evidence: facts, brief: facts + ' ' + brief, criteria, prevention: preventionPlan(kind, failedRules) });
  if (setup)
    add(
      'setup',
      'Make project verification reproducible',
      'Reproduce the setup or pre-existing failure in this repository. Fix the fixture or check only if the cause is in the project.',
      'Prove the cause with a focused check and rerun the original suite. Do not replace failing tests with skips, change permissions or alter the runner.',
    );
  if (
    regression ||
    scenario ||
    (checks.length && !setup) ||
    failed('agent').some((n) => n.review) ||
    m.repairs ||
    m.retries ||
    run.status === 'rejected'
  ) {
    add(
      'rework',
      regression ? 'Guard against a project regression' : 'Prevent repeat corrections',
      'In this repository, isolate the behavior behind the correction. Make the mistake harder to repeat through a safer interface, an invariant or a focused executable check.',
      'Demonstrate the failing case and a valid boundary case, then run the project checks. Preserve intended behavior and existing tests. If the risk is already covered, report the evidence instead of forcing a change.',
    );
  } else if (!setup && run.status === 'failed') {
    add(
      'failure',
      'Investigate an unfinished project change',
      'Reproduce the incomplete behavior in this repository. Separate infrastructure or budget stops from product defects.',
      'Change code only for a reproducible project defect. Add a regression test, verify expected inputs and preserve the full existing checks.',
    );
  }
  return signals;
}

// No log, file, prompt or agent-supplied free text is promoted to instructions.
// These are triage rules, not causal conclusions; only a human-approved draft
// should ever be sent to a worker. All numbers come from the cited run.
export function improvementSignals(run, project = !!run.factory.source && !run.factory.fullVerification) {
  if (run.mode !== 'live' || !run.finished || !['completed', 'failed', 'rejected'].includes(run.status)) return [];
  const m = summarizeRun(run);
  if (project) return projectSignals(run, m);
  const signals = [];
  const add = (kind, title, evidence, brief, criteria) => signals.push({ kind, title, evidence, brief, criteria });
  const steps = m.nodes.flatMap((node) => node.attempts);
  const budget = run.budgetLimit ?? run.factory.tokenBudget;
  if (steps.some((a) => a.reason === 'budget') || (budget && m.tokens > budget)) {
    add(
      'budget',
      'Explain budget stops',
      'Reported: ' + (m.tokens ?? 'unknown') + ' tokens · original threshold ' + run.factory.tokenBudget + '.',
      'Make budget failures actionable in Foundry Analytics. Distinguish a budget stop from a code error and show the reported overshoot and review reserve for the affected live run.',
      'Derive overshoot from the actual applicable limit, never invent missing usage. Show a direct link to the affected run. Do not imply a hard billing cap. Add regression tests for exact limit, overshoot, missing usage and previews.',
    );
  }
  let commands = 0;
  for (const node of m.nodes) {
    if (node.type !== 'agent') continue;
    let recorded = false;
    for (let s = run.results?.[node.id] ?? run.invalidated?.[node.id]; s; s = s.previous) {
      if (s.status === 'skipped') continue;
      if (Number.isSafeInteger(s.commandsUsed) && s.commandsUsed >= 0) {
        recorded = true;
        commands = Math.max(commands, s.commandsUsed);
      }
    }
    if (!recorded)
      commands = Math.max(
        commands,
        (run.events || []).filter((e) => e.nodeId === node.id && e.message === 'Running a workspace command')
          .length,
      );
  }
  if (commands >= 20) {
    add(
      'exploration',
      'Make command-heavy agents visible',
      'At least ' +
        commands +
        ' command starts for one agent node. This is a workload signal, not proof of waste.',
      'In Foundry Analytics, add a Commands column to Tokens by agent so operators can spot exploration-heavy nodes without reading the event log.',
      'Aggregate commandsUsed across non-skipped live agent attempts, including failures and retries, using the existing factory filter. Show an explicit unknown or partial label for legacy attempts without a counter; measured zero stays zero. Keep narrow layouts usable. Do not expose commands or arguments. Add regression tests for mixed legacy records, retries, measured zero, previews and filtering.',
    );
  }
  if (m.partial || m.cachePartial) {
    add(
      'telemetry',
      'Check incomplete usage reports',
      m.partial
        ? 'At least one agent attempt has incomplete input or output counts.'
        : 'At least one cached-input report is missing.',
      'Identify which worker attempts lack usage evidence in Foundry and explain how that limits comparisons.',
      'Distinguish missing input/output from missing cache and from measured zero. Link only to affected live attempts. Preserve fail-closed budget checks and avoid logging prompt or tool content. Add tests.',
    );
  }
  if (m.repairs >= 2 || m.retries >= 2) {
    add(
      'rework',
      'Investigate repeated attempts',
      m.repairs + ' repairs and ' + m.retries + ' resumes.',
      'Make repeated work easier to investigate in Foundry. Surface the earliest failed verification and the subsequent recovery on one run timeline.',
      'Include failed and successful attempts, label unresolved steps, preserve independent verification and approval, and test multiple retries. Never display raw command content by default.',
    );
  }
  const environment = steps.some((a) => a.reason === 'environment');
  const existing = steps.some((a) => a.reason === 'existing');
  if (environment || existing) {
    const evidence = [];
    if (environment) evidence.push('A verification attempt reported an environment issue.');
    if (run.baseline?.status === 'passed') evidence.push('The recorded baseline passed.');
    else if (existing) evidence.push('A check failure matched a recorded baseline failure.');
    add(
      'setup',
      'Catch incompatible project checks earlier',
      evidence.join(' '),
      'Investigate the cited verification results and improve Foundry’s preflight diagnostics without weakening any checks.',
      'Reproduce on an isolated test project. Distinguish missing setup from a regression. Include regression tests and preserve required verification.',
    );
  }
  if (m.waitMs >= 120000 && m.waitMs > m.workMs) {
    add(
      'wait',
      'Reduce review search time',
      Math.round(m.waitMs / 1000) + ' seconds of waiting exceeded active work.',
      'Improve the Foundry operator queue so long-waiting decisions are easy to identify.',
      'Show waiting time and a direct link to evidence for each pending gate. Preserve mandatory approval; never auto-approve. Add tests that exclude time spent running agents.',
    );
  }
  if (!signals.length && m.status === 'failed') {
    add(
      'failure',
      'Investigate a failed workflow',
      'The live run failed without a more specific classification.',
      'Inspect the cited unsuccessful run, reproduce the failure and fix its cause in Foundry if it is a product defect.',
      'Write a failing regression test before fixing the defect. If it cannot be reproduced or is a project-specific error, report that rather than weakening checks. No changes to permissions or approvals.',
    );
  }
  return signals;
}
