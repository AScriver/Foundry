// Prefer constraints that also protect changes made outside the factory.
export const strategies = [
  ['architecture', 'Architecture', 'Remove the invalid path at its source. Put the invariant in the component that owns it.'],
  ['api', 'API or type', 'Make the invalid call unavailable or reject it at the interface, before any side effects.'],
  ['static', 'Static check', 'Reject the forbidden dependency or pattern at build time and show the supported alternative.'],
  ['regression', 'Regression test', 'Capture the counterexample and its nearest valid boundary in a repeatable test.'],
  ['tool', 'Project tool', 'Make reproduction or verification deterministic in a fresh checkout. Keep real failures visible.'],
  ['guidance', 'Guidance', 'Use prose only for a judgment that cannot be encoded. Explain that limit and retain executable checks.'],
];

export function preventionFor(kind) {
  if (kind === 'setup')
    return { strategy: 'tool', invariant: 'The same committed project and toolchain must reproduce the original check without skipped tests.' };
  return {
    strategy: 'architecture',
    invariant: 'Reject the reproduced failure while preserving the nearest valid input. Document both cases in the test.',
  };
}

export function preventionInstruction(plan) {
  const option = strategies.find(([key]) => key === plan?.strategy);
  if (!option || typeof plan.invariant !== 'string' || !plan.invariant.trim() || plan.invariant.length > 800)
    throw new Error('Choose a prevention strategy and describe the invariant in 1–800 characters.');
  return [
    'Prevention: ' + option[1] + '. ' + option[2],
    'Invariant: ' + plan.invariant.trim(),
    'Prefer architecture, then an API constraint, static enforcement, a regression test, tooling or guidance. ' +
      'Use the smallest change justified by evidence. Demonstrate what fails before the change and passes after it. ' +
      'For setup failures, distinguish missing prerequisites from product defects.',
  ].join('\n');
}
