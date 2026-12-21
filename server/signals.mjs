import { summarizeRun } from '../shared/metrics.mjs';

// No log, file, prompt or agent-supplied free text is promoted to instructions.
// These are triage rules, not causal conclusions; only a human-approved draft
// should ever be sent to a worker. All numbers come from the cited run.
export function improvementSignals(run) {
  if (run.mode !== 'live' || !run.finished || !['completed', 'failed', 'rejected'].includes(run.status)) return [];
  const m = summarizeRun(run);
  const signals = [];
  const add = (kind, title, evidence, brief, criteria) =>
    signals.push({ kind, title, evidence, brief, criteria });
  const steps = m.nodes.flatMap((node) => node.attempts);
  const budget = run.budgetLimit ?? run.factory.tokenBudget;
  if (steps.some((a) => a.reason === 'budget') || (budget && m.tokens > budget)) {
    add('budget', 'Explain budget stops',
      'Reported: ' + (m.tokens ?? 'unknown') + ' tokens · original threshold ' + run.factory.tokenBudget + '.',
      'Make budget failures actionable in Foundry Analytics. Distinguish a budget stop from a code error and show the reported overshoot and review reserve for the affected live run.',
      'Derive overshoot from the actual applicable limit, never invent missing usage. Show a direct link to the affected run. Do not imply a hard billing cap. Add regression tests for exact limit, overshoot, missing usage and previews.');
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
    if (!recorded) commands = Math.max(commands, (run.events || []).filter(
      (e) => e.nodeId === node.id && e.message === 'Running a workspace command').length);
  }
  if (commands >= 20) {
    add('exploration', 'Make command-heavy agents visible',
      'At least ' + commands + ' command starts for one agent node. This is a workload signal, not proof of waste.',
      'In Foundry Analytics, add a Commands column to Tokens by agent so operators can spot exploration-heavy nodes without reading the event log.',
      'Aggregate commandsUsed across non-skipped live agent attempts, including failures and retries, using the existing factory filter. Show an explicit unknown or partial label for legacy attempts without a counter; measured zero stays zero. Keep narrow layouts usable. Do not expose commands or arguments. Add regression tests for mixed legacy records, retries, measured zero, previews and filtering.');
  }
  if (m.partial || m.cachePartial) {
    add('telemetry', 'Check incomplete usage reports',
      m.partial ? 'At least one agent attempt has incomplete input or output counts.' : 'At least one cached-input report is missing.',
      'Identify which worker attempts lack usage evidence in Foundry and explain how that limits comparisons.',
      'Distinguish missing input/output from missing cache and from measured zero. Link only to affected live attempts. Preserve fail-closed budget checks and avoid logging prompt or tool content. Add tests.');
  }
  if (m.repairs >= 2 || m.retries >= 2) {
    add('rework', 'Investigate repeated attempts',
      m.repairs + ' repairs and ' + m.retries + ' resumes.',
      'Make repeated work easier to investigate in Foundry. Surface the earliest failed verification and the subsequent recovery on one run timeline.',
      'Include failed and successful attempts, label unresolved steps, preserve independent verification and approval, and test multiple retries. Never display raw command content by default.');
  }
  const environment = steps.some(a => a.reason === 'environment');
  const existing = steps.some(a => a.reason === 'existing');
  if (environment || existing) {
    const evidence = [];
    if (environment) evidence.push('A verification attempt reported an environment issue.');
    if (run.baseline?.status === 'passed') evidence.push('The recorded baseline passed.');
    else if (existing) evidence.push('A check failure matched a recorded baseline failure.');
    add('setup', 'Catch incompatible project checks earlier',
      evidence.join(' '),
      'Investigate the cited verification results and improve Foundry’s preflight diagnostics without weakening any checks.',
      'Reproduce on an isolated test project. Distinguish missing setup from a regression. Include regression tests and preserve required verification.');
  }
  if (m.waitMs >= 120000 && m.waitMs > m.workMs) {
    add('wait', 'Reduce review search time',
      Math.round(m.waitMs / 1000) + ' seconds of waiting exceeded active work.',
      'Improve the Foundry operator queue so long-waiting decisions are easy to identify.',
      'Show waiting time and a direct link to evidence for each pending gate. Preserve mandatory approval; never auto-approve. Add tests that exclude time spent running agents.');
  }
  if (!signals.length && m.status === 'failed') {
    add('failure', 'Investigate a failed workflow',
      'The live run failed without a more specific classification.',
      'Inspect the cited unsuccessful run, reproduce the failure and fix its cause in Foundry if it is a product defect.',
      'Write a failing regression test before fixing the defect. If it cannot be reproduced or is a project-specific error, report that rather than weakening checks. No changes to permissions or approvals.');
  }
  return signals;
}
