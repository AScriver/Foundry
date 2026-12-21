import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ensure, validateStart, verifiedProfile } from '../shared/blueprint.mjs';
import { assessSteps, planPolicy } from '../shared/intake.mjs';
import { Delivery } from './delivery.mjs';
import { checkoutIdentity } from './workspace.mjs';
import { writeState } from './state-file.mjs';

// Never infer success from absence in the queue: a removed, failed, interrupted or
// waiting predecessor cannot release a dependent item, even via Run now.
export function dependency(queue, item) {
  const after = item.plan?.after;
  if (!after) return;
  const parent = queue.engine.history.find((r) => r.queuedId === after);
  if (!parent || parent.status !== 'completed') {
    return {
      runId: parent?.id,
      status: parent?.status || 'queued',
      reason: 'Waiting for step ' + (item.plan.step - 1) + ' · ' + (parent?.status || 'queued'),
    };
  }
  if (item.task.mode === 'preview' && parent.mode === 'preview') return;
  return {
    status: 'handoff',
    runId: parent.id,
    reason: 'Create the previous step’s approved local branch, then adopt that exact commit.',
  };
}

function recorded(factory, sourceRevision, resolveBaseline) {
  const baseline = resolveBaseline?.(factory, sourceRevision);
  if (factory.verification)
    ensure(
      baseline?.status === 'passed' &&
        verifiedProfile(baseline.projectVerification, factory.verification, sourceRevision),
      'Verify this exact snapshot with a trusted passing baseline before queuing.',
    );
  return baseline;
}

async function queueSteps(queue, data, resolveBaseline) {
  const { request, steps, mode, revision, factoryId, sourceRevision, notBefore } = data;
  const assessment = assessSteps(request, steps);
  const config = queue.engine.config;
  const factory = config.factories.find((f) => f.id === factoryId);
  ensure(factory && revision === config.revision, 'Factory changed. Reopen the intake form.');
  if (notBefore) ensure(Date.parse(notBefore) > Date.now(), 'Choose a future local time.');
  let baseline, checkout;
  if (mode === 'live') {
    ensure(data.authorize === true && sourceRevision, 'Review the source and confirm live work.');
    const issue = planPolicy(factory, config.agents, steps.length, assessment.risk);
    ensure(!issue, issue);
    baseline = recorded(factory, sourceRevision, resolveBaseline);
  }
  const prepared = [];
  for (const step of steps) {
    const title = step.brief.trim(),
      criteria = step.criteria.trim();
    const previous = prepared.at(-1);
    const parent = step.independent === true ? undefined : previous;
    const entry = await queue.prepare(
      {
        revision,
        mode,
        factoryId,
        brief: title,
        criteria,
        sourceRevision: mode === 'live' ? sourceRevision : undefined,
        notBefore: !parent ? notBefore : undefined,
      },
      config,
      parent ? undefined : baseline,
    );
    if (factory.source && mode === 'live') {
      checkout ??= await checkoutIdentity(factory.source);
      entry.snapshot.checkout = checkout;
    }
    entry.plan = {
      id: previous?.plan.id || entry.id,
      origin: request.origin,
      risk: assessment.risk,
      kind: assessment.kind,
      size: assessment.size,
      step: prepared.length + 1,
      total: steps.length,
      after: parent?.id,
      independent: !!previous && !parent,
    };
    prepared.push(entry);
  }
  ensure(
    !queue.running && queue.engine.config.revision === revision,
    'Queue or configuration changed before confirmation. Reopen the plan.',
  );
  return queue.append(prepared);
}

async function handoff(queue, item) {
  const hold = dependency(queue, item);
  ensure(item.task.mode === 'live' && hold?.status === 'handoff', 'Complete the previous live step first.');
  const prior = queue.engine.get(hold.runId);
  const { factory } = item.snapshot;
  ensure(
    prior.mode === 'live' &&
      prior.status === 'completed' &&
      prior.queuedId === item.plan.after &&
      prior.factory.id === item.task.factoryId &&
      prior.revision === item.task.revision &&
      prior.factory.source === factory.source &&
      prior.factory.projectId === factory.projectId &&
      isDeepStrictEqual(prior.factory.scope, factory.scope) &&
      prior.checkout &&
      prior.checkout === item.snapshot.checkout &&
      prior.checkout === (await checkoutIdentity(factory.source)),
    'The previous step belongs to a different project or checkout. Plan the work again.',
  );
  const receipt = new Delivery(queue.engine).receipt(prior.id);
  ensure(
    !receipt.pending &&
      receipt.commit &&
      receipt.branch?.startsWith('foundry/') &&
      receipt.patchId &&
      prior.approval?.action === 'approve' &&
      prior.approval.patchId === receipt.patchId,
    'Use Deliver → Create local branch on the previous approved run before continuing.',
  );
  const ref = 'refs/heads/' + receipt.branch;
  ensure(
    (await queue.resolve(factory.source, ref)) === receipt.commit,
    'The delivered branch moved. Review the changes and plan a fresh task.',
  );
  const adopted = { ...factory, ref };
  validateStart(adopted, item.task.brief, item.task.criteria, item.snapshot.agents);
  return { factory: adopted, sourceRevision: receipt.commit, runId: prior.id };
}

export async function intake(queue, data, resolveBaseline) {
  ensure(!queue.running, 'Pause the queue before working on a plan.');
  if (data.action === 'plan') return queueSteps(queue, data, resolveBaseline);
  ensure(['inspect', 'adopt'].includes(data.action), 'Unknown intake action.');
  const item = queue.items.find((i) => i.id === data.id);
  ensure(item?.plan?.after, 'This step is no longer waiting for an earlier step.');
  const candidate = await handoff(queue, item);
  if (data.action === 'inspect') return candidate;
  ensure(
    data.authorize === true && data.sourceRevision === candidate.sourceRevision,
    'Inspect and confirm the exact delivered commit.',
  );
  ensure(!queue.running && queue.items.includes(item), 'The queue changed. Reopen the handoff.');
  const baseline = recorded(candidate.factory, candidate.sourceRevision, resolveBaseline);
  // Change the ID too: a different tab may still have the old queue confirmation open.
  const replacement = {
    ...item,
    id: randomUUID(),
    baseline,
    snapshot: { ...item.snapshot, factory: candidate.factory },
    task: { ...item.task, sourceRevision: candidate.sourceRevision },
    plan: { ...item.plan, after: undefined, adoptedRun: candidate.runId },
  };
  const next = queue.items.map((i) =>
    i === item
      ? replacement
      : i.plan?.after === item.id
        ? { ...i, plan: { ...i.plan, after: replacement.id } }
        : i,
  );
  writeState(queue.queueFile, next);
  queue.items = next;
  return queue.state();
}
