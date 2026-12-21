# What makes a software factory?

A software factory is a repeatable way to turn a request into software you can verify and hand off. The agents are **optional workers**. An automated check can run without any model, and an operator can keep the final decision.

The [DoD DevSecOps fundamentals, pp. 9–11](https://dl.dod.cyber.mil/wp-content/uploads/devsecops/pdf/DoDEnterpriseDevSecOpsFundamentals.pdf#page=9) describe pipelines, environments, tools and workflows that produce software artifacts. That is a broader concept than a group of agents. Foundry implements a local slice, not a multi-tenant production platform.

## Two useful views

**What the factory needs underneath:** these capabilities span multiple steps and should not be mistaken for extra boxes in the sequence.

| Capability | How Foundry handles it |
| --- | --- |
| Intent and source of truth | A task, acceptance criteria, selected project and recorded source revision. |
| Orchestration | A versioned configuration snapshot, an editable forward graph, a durable queue, bounded concurrency, cancellation, timeouts and up to three shared repair cycles. |
| Environment | One working copy per live run, with stack discovery and optional baseline evidence. Committed source files are copied without changing the original Git checkout. |
| Workers and tools | Short-lived Codex CLI sessions with different roles; deterministic verification where a tool can answer the question. |
| Quality and authority | Independent checks, explicit reviewer verdicts, a visible patch and an operator decision. |
| Artifacts and feedback | Local patch, evidence report, run history, event timestamps, failures, attempts and available token counts. Compare matching tasks across versions and review proposed guidance before saving it. |

**How the example moves work:** these are six editable stages, not an industry-mandated layer count.

| Layer | Node | Evidence required to move forward |
| --- | --- | --- |
| 01 Intake | Task brief | Non-empty request and acceptance criteria; usable live snapshot. |
| 02 Planning | Planner | A read-only session returns a plan. It can inspect the code without editing it. |
| 03 Build | Developer | One writer attempts the change and adds tests. A completed agent message alone does not prove correctness. |
| 04 Verification | Test suite **and** Code review | A non-empty clean diff, valid JS, passing Node tests, independent pricing scenarios, and an explicit PASS from a fresh read-only reviewer. Both branches must finish. |
| 05 Approval | Human review | Review the actual evidence and accept, request changes or reject. An approval is bound to the gate, its attempt, the run and a digest of the reviewed patch. A changed post-review patch stops the default handoff. |
| 06 Delivery | Release bundle | A patch for the change and a JSON report with step evidence. No automatic publish, production access or merge. |

**Routed delivery** adds a classification layer and separates code review from verification. The classifier reads changed paths, not an agent's claim about what it changed. The code and documentation paths are mutually exclusive; the review uses an Any join. A failed check can return to the writer; it cannot satisfy the delivery gate by following a diagnostic edge. Both examples keep patch export separate from the later decision to create a review branch or publish a draft PR.

## Where a correction belongs

[Lauren Tan’s AI Engineer CODE talk](https://ai.engineer/code/2026/talks/lauren-tan) argues for changing the project’s interfaces, architecture and executable checks so the same mistake is harder to repeat. Repeated automation only helps when the underlying verification is useful. Foundry keeps three jobs distinct:

- **Deliver a feature** in the chosen repository through the visual workflow.
- **Strengthen that project** after a failed check, reviewer correction or repair. Examine the actual run, define the invariant, then verify a change in the same repository. Verify behavior, not just an agent's claim. Findings are grouped by factory, checkout, ref and symptom category, not diagnosed root cause.
- **Maintain Foundry** with an explicit self-targeting profile. Only this path needs Foundry's own build and host test suite. A Python project, for instance, can rely on its own configured Python checks.

The trigger is a finished local live run. Findings, history and recurrence are automatic; changing code, authorizing spending and promoting the reviewed patch are distinct operator decisions. This is an implementation of those principles, not a reproduction of Tan's infrastructure.

## Why these choices

| Documented example | What carries over | What does not |
| --- | --- | --- |
| [Stripe Minions, part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2) | Primary pattern: a fixed workflow mixes agent reasoning with ordinary code steps. Bound expensive correction cycles. | Stripe has quarantined devboxes and extensive CI. A local copy is not equivalent; do not grant agents unrestricted laptop access. |
| [OpenAI Symphony draft specification](https://github.com/openai/symphony/blob/main/SPEC.md) | Separate work areas, explicit run ownership, observed state and time limits. | A local operator starts work instead of an always-on issue tracker or distributed scheduler. Foundry is not a Symphony implementation. |
| [OpenAI harness engineering](https://openai.com/index/harness-engineering/) | Make checks and feedback legible to agents. Have a fresh reviewer inspect the work. | Low-friction merging assumes supporting infrastructure and a particular cost of mistakes. Keep the approval gate here. |
| [StrongDM Software Factory](https://factory.strongdm.ai/) | Keep acceptance cases outside the writer's editable files. Test observable behavior, including threshold values. | The example uses fixed assertions, not an LLM satisfaction score, a secret holdout, digital twins or a no-human-review rule. |
| [DORA continuous delivery](https://dora.dev/capabilities/continuous-delivery/) | Delivery and deployment are distinct decisions. | A local patch is a reviewable handoff, not proof of production release readiness. Real deployment needs project CI, environment controls, monitoring and rollback. |

## Why this particular exercise?

The example has an objective boundary: $49.99 costs $5 to ship, $50.00 is free, and express still costs $15. The starter deliberately does not meet the new requirement. Standard tests protect existing behavior while an external check covers seven subtotals in three calling modes and six invalid inputs. The writer cannot make that external test file pass by simply editing the repository tests.

A model reviewer is not an independent oracle, especially if it uses the same model as the writer. Objective tests, a diff, and a decision by someone accountable are the stronger evidence. Passing this example says nothing about the completeness of an unrelated project's checks.

## Codex integration

Foundry uses the documented [non-interactive CLI](https://developers.openai.com/codex/noninteractive/) with JSON events and a per-node sandbox. It does not need a second AI account or a separate agent service. On this PC the default legacy sandbox failed to write during setup; the [Windows MXC preference](https://developers.openai.com/codex/windows/) succeeded. The preference is passed to compatible CLI invocations, not written to the user's configuration.
