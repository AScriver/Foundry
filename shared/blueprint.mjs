import { ancestorIds, graphIssues } from './graph.mjs';
import { normalizeScope, inScope } from './scope.mjs';
import { validateVerification } from './verification.mjs';
import { validateGuards } from './source-guard.mjs';
import { bindProject } from './project-binding.mjs';

export function verifiedPatch(result, patchId, sourceRevision) {
  return result?.passed === true && result.built === true && result.skipped === 0 &&
    Number.isSafeInteger(result.tests) && result.tests > 0 &&
    result.patchId === patchId && result.sourceRevision === sourceRevision;
}

export const checks = {
  changes: ['Patch integrity', 'Require a change and check the diff for whitespace errors.'],
  syntax: ['JavaScript syntax', 'Parse changed JS, MJS and CJS files with Node.'],
  tests: ['Node tests', 'Run the project’s Node test suite in the snapshot.'],
  command: ['Project command', 'Run a local tool in the Codex read-only sandbox. A nonzero exit blocks delivery.'],
  scenario: ['Shipping scenarios', 'Check the example’s pricing contract outside the editable files.'],
};
export const types = {
  input: 'Input',
  agent: 'Agent',
  check: 'Check',
  condition: 'Condition',
  scenario: 'Scenario',
  gate: 'Gate',
  output: 'Output',
};
export const operations = {
  includes: 'Contains text',
  excludes: 'Does not contain text',
  exists: 'File exists',
  absent: 'File is absent',
};
export const targets = {
  brief: 'Task brief',
  criteria: 'Acceptance criteria',
  inputs: 'Earlier results',
  file: 'Workspace file',
  docs: 'Documentation-only diff',
  changes: 'Changed paths?',
};
export const diffAssertions = { within: 'Change scope', protected: 'Protected paths' };
export const jsonAssertions = { jsonEquals: 'JSON scalar equals', jsonType: 'JSON type' };
export const jsonTypes = ['object', 'array', 'string', 'number', 'boolean', 'null'];
export function scenarioLabel(node, fallback) {
  const labels = Array.isArray(node.assertions) ? node.assertions.map(rule =>
    Object.hasOwn(jsonAssertions, rule?.operator) ? 'JSON contract' :
      Object.hasOwn(diffAssertions, rule?.operator) ? diffAssertions[rule.operator] : 'File assertions',
  ) : [];
  return labels.some(label => label !== 'File assertions') ? [...new Set(labels)].join(' + ') : fallback;
}
export const art = ['planner', 'developer', 'reviewer', 'bot', 'terminal', 'shield'];
export const efforts = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
export const programs = ['node', 'python', 'dotnet', 'go', 'cargo', 'git', 'java'];
export const starterAgents = [
  {
    id: 'architect',
    name: 'Planner',
    icon: 'planner',
    model: '',
    effort: '',
    access: 'read-only',
    timeout: 300,
    prompt:
      'Inspect the project. Identify the smallest change that meets the brief, files to touch, boundary cases and commands to verify. Return a short actionable plan, not code.',
  },
  {
    id: 'builder',
    name: 'Developer',
    icon: 'developer',
    model: '',
    effort: '',
    access: 'workspace-write',
    timeout: 900,
    prompt:
      'Implement the brief in this workspace, following project conventions. Add regression tests for the acceptance criteria. Preserve existing tests and public contracts. Verify your work; summarize edits, outcomes and unresolved problems. Do not commit.',
  },
  {
    id: 'audit',
    name: 'Reviewer',
    icon: 'reviewer',
    model: '',
    effort: '',
    access: 'read-only',
    timeout: 420,
    prompt:
      'Independently compare the actual changed files with the brief, not just the author’s summary. Inspect edge cases, error handling, regressions, and test coverage. Flag concrete blockers with file locations. Keep optional suggestions separate.',
  },
];
export const example = {
  id: 'feature',
  name: 'Feature delivery',
  source: '',
  repair: true,
  maxRepairs: 1,
  tokenBudget: 0,
  reviewReserve: 0,
  layers: [
    {
      id: 'intake',
      name: 'Intake',
      nodes: [
        {
          id: 'brief',
          type: 'input',
          name: 'Task brief',
          brief: 'Add free standard shipping for orders of $50 or more in shipping.mjs. Include boundary tests.',
          criteria:
            'shippingCents(subtotalCents, express = false) returns 500 below 5000 cents and 0 from 5000 onward. Express stays 1500. Preserve RangeError for invalid subtotals and the current API. All Node tests must pass.',
        },
      ],
    },
    {
      id: 'plan',
      name: 'Planning',
      nodes: [
        {
          id: 'planJob',
          type: 'agent',
          name: 'Planner',
          agentId: 'architect',
          instructions: '',
          review: false,
        },
      ],
    },
    {
      id: 'build',
      name: 'Build',
      nodes: [
        { id: 'code', type: 'agent', name: 'Developer', agentId: 'builder', instructions: '', review: false },
      ],
    },
    {
      id: 'verify',
      name: 'Verification',
      nodes: [
        {
          id: 'tests',
          type: 'check',
          name: 'Test suite',
          checks: ['changes', 'syntax', 'tests', 'scenario'],
        },
        {
          id: 'review',
          type: 'agent',
          name: 'Code review',
          agentId: 'audit',
          instructions: '',
          review: true,
        },
      ],
    },
    {
      id: 'approve',
      name: 'Approval',
      nodes: [
        {
          id: 'signoff',
          type: 'gate',
          name: 'Human review',
          instructions:
            'Read the patch and verification results. Approve only if the acceptance criteria are met and there are no unrelated changes.',
        },
      ],
    },
    {
      id: 'deliver',
      name: 'Delivery',
      nodes: [{ id: 'handoff', type: 'output', name: 'Release bundle', filename: 'feature', patch: true }],
    },
  ],
};
// Branch on the files that were actually changed, not a writer's description.
// Every path still requires a patch, fresh review, and a matching human decision.
export function routedTemplate() {
  const f = structuredClone(example);
  f.name = 'Routed delivery';
  f.requireApproval = true;
  f.maxRepairs = 2;
  const [code, review] = f.layers[3].nodes;
  Object.assign(code, { name: 'Code checks', repairTo: 'code', outputName: 'Test evidence' });
  Object.assign(review, {
    join: 'any',
    repairTo: 'code',
    contextIds: ['planJob', 'code', 'classify', 'tests', 'docsPatch'],
    instructions:
      'Compare the actual change to the requested behavior. If this is a documentation-only patch, verify that documentation alone fulfills the brief. Require adequate tests for changed behavior.',
  });
  f.layers.splice(
    3,
    1,
    {
      id: 'class',
      name: 'Routing',
      nodes: [
        {
          id: 'classify',
          name: 'Docs only?',
          type: 'condition',
          target: 'docs',
          operator: 'docs',
          previewBranch: 'no',
        },
      ],
    },
    {
      id: 'verify',
      name: 'Verification',
      nodes: [
        code,
        { id: 'docsPatch', name: 'Docs checks', type: 'check', checks: ['changes', 'scenario'], repairTo: 'code' },
      ],
    },
    { id: 'reviewLayer', name: 'Review', nodes: [review] },
  );
  f.edges = [
    ['brief', 'planJob'],
    ['planJob', 'code'],
    ['code', 'classify'],
    ['classify', 'tests', 'no'],
    ['classify', 'docsPatch', 'yes'],
    ['tests', 'review'],
    ['docsPatch', 'review'],
    ['review', 'signoff'],
    ['signoff', 'handoff'],
  ].map(([from, to, when = 'success']) => ({ from, to, when }));
  return f;
}
export const defaultConfig = () => structuredClone({ revision: 1, agents: starterAgents, factories: [example] });

export const quickCoverage = 'Quick checks do not establish full coverage: hard-link fixtures need filesystem permissions, opt-in Codex sandbox tests need FOUNDRY_TEST_SANDBOX=1, and no UI build or browser QA runs. Full verification builds and requires the default suite with zero skips. Browser QA is separate.';


// Routing topology is reusable; paths and assertions are not. Keep an
// editable placeholder, never an executable rule for the wrong project.
export function resetProjectRules(factory) {
  for (const node of allNodes(factory)) {
    if (node.type === 'scenario') {
      node.assertions = [{ operator: 'exists', path: 'README.md' }];
    } else if (node.type === 'condition' && node.target !== 'docs') {
      Object.assign(node, { target: 'file', operator: 'exists', path: 'README.md' });
      delete node.value;
    } else continue;
    node.needsProjectRule = true;
  }
}

export function setWorkspace(draft, source, ref) {
  const oldSource = draft.source;
  const f = oldSource === source ? structuredClone(draft) : bindProject(draft, { source });
  if (oldSource !== source) {
    delete f.projectId;
    delete f.projectName;
    resetProjectRules(f);
  }
  f.source = source;
  f.ref = source ? ref.trim() : '';
  const first = f.layers[0].nodes[0];
  const bundled = example.layers[0].nodes[0];
  if (!source) {
    if (f.fullVerification) f.fullVerification = false;
    if (oldSource && !first.brief && !first.criteria)
      Object.assign(first, { brief: bundled.brief, criteria: bundled.criteria });
    return f;
  }
  if (first.brief === bundled.brief) first.brief = '';
  if (first.criteria === bundled.criteria) first.criteria = '';
  for (const n of allNodes(f)) {
    if (n.type !== 'check') continue;
    const wasSample = !oldSource && byId(allNodes(draft), n.id).checks.includes('scenario');
    // Never assume a Git project uses the bundled example's JS/Node stack.
    n.checks = n.checks.filter((c) => c !== 'scenario' && !(wasSample && ['syntax', 'tests'].includes(c)));
    if (!n.checks.length) n.checks = ['changes'];
    if (wasSample && n.name === 'Test suite' && n.checks.length === 1 && n.checks[0] === 'changes')
      n.name = 'Patch integrity';
  }
  return f;
}

const quickSuites = ['test/metrics.test.mjs', 'test/benchmarks.test.mjs'];
// Reviewed for read-only execution. Don't assume a newly discovered test
// is safe to run without writable fixtures, or execute it during setup.
const readOnlySuites = [...quickSuites, 'test/meter.test.mjs', 'test/codex.test.mjs'];

function compatibleSuite(argv, suites) {
  if (argv?.[0] !== 'node') return false;
  // Preserve the existing self-hosted project's broader sandbox suite.
  if (argv.length === 4 && argv[1] === '--test' && argv[3] === 'test/*.test.mjs' &&
    argv[2] === '--test-skip-pattern=^paths outside the snapshot, links and non-text inputs stop the check even for negative rules$' &&
    quickSuites.every((file) => suites.includes(file))) return true;
  let runner = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--test') runner = true;
    else if (arg === '--test-reporter') {
      if (!/^(tap|spec|dot|junit)$/.test(argv[++i])) return false;
    } else if (arg === '--test-isolation') {
      if (argv[++i] !== 'none') return false;
    } else if (arg === '--test-concurrency' || arg === '--test-timeout') {
      if (!/^[1-9]\d*$/.test(argv[++i])) return false;
    } else if (arg === '--test-isolation=none' ||
      /^--test-reporter=(tap|spec|dot|junit)$/.test(arg) ||
      /^--test-(concurrency|timeout)=[1-9]\d*$/.test(arg)) continue;
    else return runner && argv.slice(i).every((file) => {
      const name = file.replaceAll('\\', '/').replace(/^\.\//, '');
      return readOnlySuites.includes(name) && suites.includes(name);
    });
  }
  return false;
}

function insertQuickCheck(factory) {
  const index = factory.layers.findLastIndex((layer) => layer.nodes[0]?.type === 'gate');
  const at = index < 0 ? factory.layers.length - 1 : index;
  const next = factory.layers[at].nodes[0];
  const used = new Set([...factory.layers, ...allNodes(factory)].map((item) => item.id));
  let id = 'quickChecks';
  for (let i = 2; used.has(id) || used.has(id + 'Layer'); i++) id = 'quickChecks' + i;
  const node = { id, type: 'check', name: 'Foundry quick checks', checks: [] };
  if (factory.edges) {
    if (next.join) node.join = next.join;
    for (const edge of factory.edges) if (edge.to === next.id) edge.to = id;
    factory.edges.push({ from: id, to: next.id, when: 'success' });
  }
  factory.layers.splice(at, 0, { id: id + 'Layer', name: 'Verification', nodes: [node] });
}

export function configureFoundry(draft, { source, ref, suites = readOnlySuites }) {
  const factory = setWorkspace(draft, source, ref);
  delete factory.scope;
  delete factory.guards;
  delete factory.verification;
  factory.fullVerification = factory.requireApproval = true;
  if (!allNodes(factory).some((node) => node.type === 'check')) insertQuickCheck(factory);
  for (const node of allNodes(factory)) {
    if (node.type !== 'check') continue;
    const compatible = node.checks.includes('command') && compatibleSuite(node.argv, suites);
    node.checks = ['changes', 'syntax', 'command'];
    if (!compatible) {
      ensure(quickSuites.every((file) => suites.includes(file)), 'Foundry quick tests are missing from this branch.');
      node.argv = ['node', '--test', ...quickSuites];
    }
    if (node.name === 'Patch integrity') node.name = 'Foundry quick checks';
  }
  return factory;
}
export const allNodes = (factory) => factory.layers.flatMap((layer) => layer.nodes);
export const byId = (list, id) => list.find((item) => item.id === id);

export function reviewVerdict(text) {
  return text.trim().split(/\r?\n/).at(-1).replace(/[*_\x60.]/g, '').trim();
}

// Resolve only an unambiguous, exhausted review from the frozen run. The
// operator can request another attempt, never select a different writer.
export function developerReturn(run) {
  if (run?.status !== 'failed' || run.mode !== 'live' || !run.checkpoint || run.budgetStop ||
      !run.files?.some((file) => file.kind === 'patch' && file.diagnostic)) return;
  const factory = run.factory;
  const limit = factory.maxRepairs ?? 1;
  if (!factory.repair || !limit || (factory.tokenBudget && run.usagePartial)) return;
  const failures = allNodes(factory).filter((node) => run.results[node.id]?.status === 'failed');
  const review = failures[0];
  if (failures.length !== 1 || !factory.layers[run.step]?.nodes.includes(review) ||
      !Number.isInteger(run.results[review.id]?.attempt)) return;
  const result = run.results[review.id];
  if (review.type === 'check') {
    // A new test can request a write the sandbox forbids. A passing baseline
    // makes an explicit code correction plausible, never automatic.
    if (!review.repairTo || result.failureClass !== 'environment' || run.baseline?.status !== 'passed' ||
        !review.checks.includes('command') || !run.baseline.results?.some((prior) =>
          prior.ok === true && prior.nodeId === review.id && prior.check === 'command' &&
          JSON.stringify(prior.argv) === JSON.stringify(review.argv))) return;
  } else {
    if (run.repairs !== limit || review.type !== 'agent' || !review.review ||
        byId(run.agents, review.agentId)?.access !== 'read-only') return;
    const verdict = result.textTruncated ? result.verdict : reviewVerdict(result.text || '');
    if (!result.repairable || verdict !== 'REVISE') return;
    if (result.verdict !== undefined && result.verdict !== verdict) return;
  }
  const writer = review.repairTo ? byId(allNodes(factory), review.repairTo) : factory.layers[run.step - 1]?.nodes[0];
  if (writer?.type !== 'agent' || byId(run.agents, writer.agentId)?.access !== 'workspace-write' ||
      run.results[writer.id]?.status !== 'completed') return;
  const step = factory.layers.findIndex((layer) => layer.nodes.includes(writer));
  if (step >= 0 && step < run.step) return { review, writer, step, attempt: result.attempt };
}

// Run only on a copied draft after moving/removing nodes. Keep manual routing
// manual, including an empty edge list; never reconnect around a deleted gate.
export function pruneReferences(factory, agents) {
  const order = new Map(factory.layers.flatMap((l, i) => l.nodes.map((n) => [n.id, i])));
  if (factory.edges) factory.edges = factory.edges.filter((e) => order.get(e.from) < order.get(e.to));
  const nodes = allNodes(factory);
  for (const n of nodes) {
    if (n.contextIds) {
      const upstream = new Set(ancestorIds(factory, n.id));
      n.contextIds = n.contextIds.filter((id) => upstream.has(id));
    }
    if (n.repairTo) {
      const writer = byId(nodes, n.repairTo);
      if (
        !writer ||
        order.get(writer.id) >= order.get(n.id) ||
        (agents && byId(agents, writer.agentId)?.access !== 'workspace-write')
      )
        delete n.repairTo;
    }
  }
  return factory;
}
export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
export function validText(value, label, limit = 80, required = true) {
  ensure(
    typeof value === 'string' && !value.includes('\0') && value.length <= limit && (!required || value.trim()),
    label + ' must be ' + (required ? '1' : '0') + '–' + limit + ' characters.',
  );
}
export function unique(list, kind, max) {
  ensure(Array.isArray(list) && list.length <= max, 'Limit: ' + max + ' ' + kind + '.');
  const ids = new Set();
  for (const it of list) {
    ensure(
      it &&
        typeof it.id === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(it.id) &&
        !Object.hasOwn(Object.prototype, it.id) &&
        !ids.has(it.id),
      'Invalid or duplicate ID in ' + kind + '.',
    );
    ids.add(it.id);
    validText(it.name, 'Name', 60);
  }
}
export function changeRules(path) {
  const normalized = typeof path === 'string' ? path.replaceAll('\r\n', '\n') : path;
  validText(normalized, 'Git paths', 4096);
  const rules = normalized.split('\n');
  ensure(rules.length <= 32, 'Use at most 32 Git paths.');
  for (const [i, name] of rules.entries()) {
    const parts = name.replace(/\/$/, '').split('/');
    ensure(
      name.length <= 500 && !/[\\:*?\[\]\x00-\x1f\x7f-\x9f]/.test(name) &&
        parts.every(part => part.trim() && !['.', '..', '.git'].includes(part.toLowerCase())),
      'Line ' + (i + 1) + ': enter a literal relative Git path (src/ or README.md). No blanks, traversal, .git or wildcards.',
    );
  }
  return rules;
}
function validateFilePath(rule) {
  validText(rule?.path, 'Relative file path', 500);
  const parts = rule.path.split(/[\\/]/);
  ensure(
    parts.every(
      (part) =>
        part &&
        !['.', '..', '.git'].includes(part.toLowerCase()) &&
        !/[<>:"|?*\x00-\x1f]|[ .]$/.test(part) &&
        !/^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
    ),
    'Use a regular file inside the workspace, e.g. src/index.js. No parent paths, wildcards or .git files.',
  );
}
export function validateFileRule(rule) {
  validateFilePath(rule);
  ensure(
    typeof rule.operator === 'string' && Object.hasOwn(operations, rule.operator),
    'Choose a file comparison.',
  );
  if (['includes', 'excludes'].includes(rule.operator)) validText(rule.value, 'Expected text', 2000);
}
function validateJsonRule(rule) {
  validateFilePath(rule);
  if (rule.failureHint !== undefined) {
    validText(rule.failureHint, 'Failure hint', 160, false);
    ensure(!/[\p{Cc}\u2028\u2029]/u.test(rule.failureHint), 'Use one line without control characters for the failure hint.');
  }
  validText(rule.pointer, 'JSON Pointer', 500, false);
  ensure((!rule.pointer || rule.pointer.startsWith('/')) && !/~(?![01])/.test(rule.pointer),
    'Use an empty JSON Pointer or start with /. Escape ~ as ~0 and / as ~1.');
  if (rule.operator === 'jsonType') {
    ensure(jsonTypes.includes(rule.value), 'Choose a JSON type.');
    return;
  }
  validText(rule.value, 'JSON literal', 2000);
  let scalar;
  try {
    scalar = JSON.parse(rule.value);
  } catch {
    throw new Error('Enter one valid JSON scalar literal.');
  }
  ensure(scalar === null || typeof scalar !== 'object', 'Enter a JSON scalar, not an array or object.');
  ensure(typeof scalar !== 'number' || Math.abs(scalar) <= Number.MAX_SAFE_INTEGER,
    'Use a finite JSON number within the safe range.');
}
export function validateUtility(node) {
  if (node.type === 'scenario') {
    ensure(
      Array.isArray(node.assertions) && node.assertions.length > 0 && node.assertions.length <= 20,
      'A scenario requires 1–20 file assertions.',
    );
    for (const rule of node.assertions) {
      if (['within', 'protected'].includes(rule?.operator)) changeRules(rule.path);
      else if (typeof rule?.operator === 'string' && Object.hasOwn(jsonAssertions, rule.operator)) validateJsonRule(rule);
      else validateFileRule(rule);
    }
  } else if (node.type === 'condition') {
    ensure(typeof node.target === 'string' && Object.hasOwn(targets, node.target), 'Choose a condition source.');
    if (node.target === 'file') validateFileRule(node);
    else if (node.target === 'changes') {
      ensure(node.operator === 'changed', 'Choose changed paths routing.');
      changeRules(node.path);
    }
    else if (node.target === 'docs') ensure(node.operator === 'docs', 'Choose documentation-only routing.');
    else {
      ensure(['includes', 'excludes'].includes(node.operator), 'Choose a text comparison.');
      validText(node.value, 'Comparison text', 2000);
    }
    if (node.previewBranch !== undefined)
      ensure(['yes', 'no'].includes(node.previewBranch), 'Choose a preview branch.');
  } else throw new Error('Unknown utility type.');
}

export function verifiedProfile(proof, profile, revision) {
  if (!profile || proof?.passed !== true || !revision || proof.sourceRevision !== revision) return false;
  return Number.isSafeInteger(proof.tests) && proof.tests > 0 &&
    Number.isSafeInteger(proof.skipped) && proof.skipped >= 0 &&
    (!profile.build || proof.built === true) && (!profile.restore || proof.restored === true) &&
    (!profile.runtime || (proof.runtime?.ok === true && Number.isSafeInteger(proof.runtime.tests) && proof.runtime.tests > 0));
}
export function verifiedProject(proof, profile, patchId, revision) {
  return !!patchId && verifiedProfile(proof, profile, revision) && proof.patchId === patchId;
}

export function validateProjectOptions(f) {
  const scope = normalizeScope(f.scope);
  if (scope.length || f.verification || f.guards?.length)
    ensure(f.source && !f.fullVerification, 'Select a local Git project for project settings.');
  if (f.guards !== undefined) validateGuards(f.guards);
  if (f.verification !== undefined) {
    validateVerification(f.verification);
    ensure(f.requireApproval, 'Project verification requires a human approval gate.');
    for (const name of [f.verification.project, f.verification.tests].filter(Boolean))
      ensure(!scope.length || inScope(name, scope), 'Include ' + name + ' in the snapshot scope.');
  }
}

export function validateFactoryOptions(f) {
  validateProjectOptions(f);
  if (f.ref !== undefined) {
    validText(f.ref, 'Git reference', 256, false);
    ensure(
      !f.ref || (/^[a-zA-Z0-9_][a-zA-Z0-9_./+#-]*$/.test(f.ref) && !f.ref.includes('..') && !f.ref.includes('//')),
      'Choose a local branch, tag or commit. Leave blank for HEAD.',
    );
  }
  if (f.maxRepairs !== undefined)
    ensure(
      Number.isInteger(f.maxRepairs) && f.maxRepairs >= 0 && f.maxRepairs <= 3,
      'Choose 0–3 automatic repairs.',
    );
  if (f.repairMode !== undefined)
    ensure(['adaptive', 'direct'].includes(f.repairMode), 'Choose adaptive or direct repairs.');
  if (f.learnRepairs !== undefined)
    ensure(typeof f.learnRepairs === 'boolean', 'Choose whether to learn from past repairs.');
  if (f.repairMemoryId !== undefined)
    ensure(typeof f.repairMemoryId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(f.repairMemoryId),
      'Invalid repair history identifier.');
  if (f.tokenBudget !== undefined)
    ensure(
      Number.isSafeInteger(f.tokenBudget) && f.tokenBudget >= 0 && f.tokenBudget <= 100_000_000,
      'Set the token budget to an integer between 0 and 100,000,000.',
    );
  if (f.reviewReserve !== undefined)
    ensure(
      Number.isSafeInteger(f.reviewReserve) && f.reviewReserve >= 0 &&
        (!f.reviewReserve || f.reviewReserve < f.tokenBudget),
      'Review reserve must be zero or a positive integer below the token budget.',
    );
  if (f.fullVerification !== undefined) {
    ensure(typeof f.fullVerification === 'boolean', 'Choose whether to require full verification.');
    ensure(!f.fullVerification || f.source, 'Full verification requires a local Git project.');
  }
  if (f.requireApproval !== undefined)
    ensure(typeof f.requireApproval === 'boolean', 'Choose whether approval is mandatory.');
  if (f.lessons !== undefined) {
    ensure(Array.isArray(f.lessons) && f.lessons.length <= 12, 'Keep up to 12 lessons.');
    f.lessons.forEach((entry) => validText(entry, 'Lesson', 1800));
  }
}

function validateRouting(f) {
  if (f.edges === undefined) return;
  ensure(Array.isArray(f.edges) && f.edges.length <= 512, 'Keep up to 512 connections.');
  const nodes = new Set(allNodes(f).map((n) => n.id)),
    seen = new Set();
  for (const edge of f.edges) {
    ensure(nodes.has(edge?.from) && nodes.has(edge?.to), 'A connection refers to a missing node.');
    ensure(['success', 'failure', 'always', 'yes', 'no'].includes(edge.when), 'Choose a valid connection event.');
    const key = [edge.from, edge.to, edge.when].join(':');
    ensure(!seen.has(key), 'Remove the duplicate connection.');
    seen.add(key);
    if (edge.label !== undefined) validText(edge.label, 'Connection label', 100, false);
  }
}

function validateNodeOptions(n, earlier, agents) {
  if (n.join !== undefined) ensure(['all', 'any'].includes(n.join), 'Choose All or Any for the incoming routes.');
  if (n.position !== undefined)
    ensure(
      n.position && [n.position.x, n.position.y].every((v) => Number.isFinite(v) && Math.abs(v) <= 100000),
      'Invalid node position.',
    );
  if (n.outputName !== undefined) validText(n.outputName, 'Output label', 80, false);
  if (n.contextIds !== undefined)
    ensure(
      Array.isArray(n.contextIds) &&
        new Set(n.contextIds).size === n.contextIds.length &&
        n.contextIds.every((id) => byId(earlier, id)),
      'Select distinct context sources from earlier layers.',
    );
  if (n.repairTo !== undefined && n.repairTo !== '') {
    const target = byId(earlier, n.repairTo);
    ensure(
      (n.type === 'check' || n.type === 'scenario' || (n.type === 'agent' && n.review)) &&
        target?.type === 'agent' &&
        byId(agents, target.agentId)?.access === 'workspace-write',
      'Repair targets must be earlier writers. Check the repair settings for ' + n.name + '.',
    );
  }
}

export function validateConfig(config) {
  unique(config.agents, 'agents', 100);
  unique(config.factories, 'factories', 50);
  ensure(config.factories.length, 'Keep at least one factory.');
  for (const a of config.agents) {
    ensure(art.includes(a.icon) && ['read-only', 'workspace-write'].includes(a.access), 'Invalid agent settings.');
    validText(a.prompt, 'Agent instructions', 12000);
    ensure(
      typeof a.model === 'string' && /^(?:[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119})?$/.test(a.model),
      'Use a model ID or leave it blank.',
    );
    ensure(efforts.includes(a.effort), 'Unknown reasoning effort.');
    ensure(
      a.maxCommands === undefined || (Number.isInteger(a.maxCommands) && a.maxCommands >= 0 && a.maxCommands <= 200),
      'Set maxCommands to an integer between 0 and 200.',
    );
    ensure(
      Number.isInteger(a.timeout) && a.timeout >= 30 && a.timeout <= 3600,
      'Timeout must be 30–3600 seconds.',
    );
  }
  for (const f of config.factories) {
    validText(f.source, 'Project path', 1024, false);
    ensure(typeof f.repair === 'boolean', 'Choose a repair policy.');
    validateFactoryOptions(f);
    unique(f.layers, 'layers', 16);
    const nodes = allNodes(f);
    unique(nodes, 'nodes', 48);
    validateRouting(f);
    ensure(
      f.layers.length >= 2 &&
        f.layers[0].nodes[0]?.type === 'input' &&
        f.layers.at(-1).nodes[0]?.type === 'output',
      'Start with a brief and end with an output.',
    );
    for (const [i, l] of f.layers.entries()) {
      ensure(Array.isArray(l.nodes) && l.nodes.length <= 4, 'Each layer supports up to four nodes.');
      for (const n of l.nodes) {
        ensure(typeof n.type === 'string' && Object.hasOwn(types, n.type), 'Unknown node type.');
        validateNodeOptions(
          n,
          f.layers.slice(0, i).flatMap((layer) => layer.nodes),
          config.agents,
        );
        if (n.type === 'condition' || n.type === 'scenario') validateUtility(n);
        if (n.type === 'input') {
          ensure(!i && l.nodes.length === 1, 'One brief starts each factory.');
          validText(n.brief, 'Brief', 12000, false);
          validText(n.criteria, 'Acceptance criteria', 8000, false);
        }
        if (n.type === 'agent') {
          const a = byId(config.agents, n.agentId);
          ensure(a, 'Assign an agent to ' + n.name + '.');
          ensure(typeof n.review === 'boolean', 'Choose the agent’s review policy.');
          validText(n.instructions, 'Node instructions', 6000, false);
          if (a.access === 'workspace-write') {
            ensure(
              l.nodes.length === 1,
              'A writer needs its own layer. Move it out of ' + l.name + ' before running in parallel.',
            );
            ensure(!n.review, 'A blocking reviewer must be read-only.');
          }
        }
        if (n.type === 'check')
          ensure(
            Array.isArray(n.checks) &&
              n.checks.length > 0 &&
              n.checks.length <= Object.keys(checks).length &&
              new Set(n.checks).size === n.checks.length &&
              n.checks.every((c) => Object.hasOwn(checks, c)),
            'Select at least one valid check.',
          );
        if (n.type === 'check' && n.checks.includes('command')) {
          ensure(
            Array.isArray(n.argv) && n.argv.length <= 33 && programs.includes(n.argv[0]),
            'Choose a supported project command and at most 32 arguments.',
          );
          n.argv.forEach((a) => validText(a, 'Argument', 500));
        }
        if (n.type === 'gate') {
          validText(n.instructions, 'Approval instructions', 4000);
          ensure(l.nodes.length === 1, 'Approval needs its own layer.');
        }
        if (n.type === 'output') {
          ensure(i === f.layers.length - 1 && l.nodes.length === 1, 'Output must be last.');
          ensure(
            typeof n.patch === 'boolean' &&
              typeof n.filename === 'string' &&
              /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(n.filename),
            'Use a file prefix with letters, numbers, _ or -.',
          );
        }
      }
    }
  }
  return config;
}
export function validateStart(factory, brief, criteria, agents) {
  validateProjectOptions(factory);
  const unresolved = allNodes(factory).find(node => node.needsProjectRule);
  ensure(!unresolved, 'Configure and save the rule for “' + unresolved?.name + '” on this project before running.');
  if (factory.verification) {
    const nodes = allNodes(factory);
    const last = nodes.findLastIndex(n => n.type === 'agent' && byId(agents, n.agentId)?.access === 'workspace-write');
    ensure(last >= 0 && nodes.at(-1).patch && nodes.slice(last + 1).some(n => n.type === 'gate'),
      'Project verification needs a writer, then human approval and a patch output.');
  }
  validText(brief, 'Task brief', 12000);
  validText(criteria, 'Acceptance criteria', 8000);
  ensure(factory.layers.length > 2, 'Add a working layer between the brief and output.');
  for (const layer of factory.layers)
    ensure(layer.nodes.length, 'Add a node to ' + layer.name + ' or remove that layer.');
  ensure(
    !factory.source || !allNodes(factory).some((n) => n.checks?.includes('scenario')),
    'Shipping scenarios are specific to the example. Remove that check for a Git project.',
  );
  const problems = graphIssues(factory, agents);
  if (problems.length) throw new Error(problems.join('\n'));
  if (factory.requireApproval)
    ensure(
      allNodes(factory).some((n) => n.type === 'gate'),
      'Add a human approval gate or update the approval policy in Factory settings.',
    );
}
