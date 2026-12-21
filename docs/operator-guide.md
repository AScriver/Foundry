# Operator guide

[Back to Foundry](../README.md) · [Design](#design-the-workflow) · [Checks](#verify-changes) · [Plans](#plan-work) · [Runs](#run-and-recover) · [Results](#review-results) · [Project signals](#import-project-signals)

## Design the workflow

A **factory** is the reusable definition. A **run** is one task executed against a particular version of that definition. Edit **Task brief** to change the defaults, or override the brief and acceptance criteria in the run dialog for one job.

### Project profiles

**Projects → New project** saves a named local Git root and reference without starting a run. Use **Attach factory** to select one or several existing factories, or choose the saved project under **Workspace source** when creating a factory. Each factory has one active project at a time. Select **Open** on the project card to see its workflow.

| Setting | Where it applies |
| --- | --- |
| Git reference, snapshot scope, architecture rules, optional host verification and approved lessons | All factories attached to the profile. Edit in **Projects → Edit**. |
| Default task, acceptance criteria, node instructions, agent assignments, checks, commands and file rules | One factory on one project. Switching back restores settings for compatible nodes that still exist. |
| Layers, connections, repair policy, token budget and approval policy | The factory. A verification requirement also turns on mandatory approval. Removing verification does not turn off approval. |
| Agent definitions | Shared by every assignment, including saved ones. Duplicate an agent before making a project-specific change to its prompt. |

Switching to a different project for the first time clears task text and custom prompts, assigns starter roles and resets checks to patch integrity. **Scan project** and choose meaningful tests before live work. Configure any nodes marked **Set project rule**; old file rules and text comparisons cannot run on the new project. Cross-project blocks copy the design, not the old commands or prompts. Review manually selected agents and benchmark tasks before reusing them.

Use a new profile for a different root. Separate profiles can point to the same checkout without sharing lessons or learned repairs. **Detach** returns a workflow to the bundled example. Removing an unattached project also removes its saved node settings from the current configuration, not its files, past versions or runs.

Existing Git workflows get separate profiles on upgrade, even at the same path. Share them explicitly if appropriate. Running and queued jobs keep the original settings. Restoring a workflow from a saved version creates private copies of its project and agents. Profile separation is for configuration, not access control: local operators can see all projects.

### Layers and agents

Use **Manage layers** to change execution order. To move a node between layers, edit its **Layer** field. Dragging the card changes its position on the canvas only.

A layer can run up to four read-only agents or checks in parallel. Give each writer and each human approval gate its own layer. Place the independent reviewer and approval gate after the final writer so both see the patch you intend to deliver.

Under **Agents → New agent**, set the instructions, access level and timeout. Leave model and reasoning effort at their defaults unless your account supports the override. Profiles belong to Foundry, not your global Codex configuration. Assign them with **Factories → Add node**.

### Routes and repairs

Automatic wiring connects adjacent layers. In **Manual wiring**, connect two ports and select the wire to set its condition. Routes move forward. A skipped node never activates an outgoing wire.

For example, suppose changes under `src/pricing/` need an extra pricing test:

1. Add **Changed paths?** after the writer and enter `src/pricing/`.
2. Connect **Yes** to the pricing test. Connect **No** directly to the common test suite.
3. Connect the pricing test’s success output to the same suite. Choose **Any source can match** there, since only one route can reach it.
4. Preview both simulated outcomes. Then use live runs to check the actual path matching and test results.

A failure route can collect diagnostics, but a successful diagnostic cannot turn a failed check into a pass. For automatic repair, the first node of the immediately preceding layer must be a completed writer. If a router or check sits between them, select the writer explicitly under **Routing, context & output → Repair target**.

In manual wiring, nodes receive direct incoming reports by default. Automatic wiring includes earlier connected results. Choose specific upstream reports or none when a step needs less context. Each source contributes up to 3,200 characters. The task and acceptance criteria are supplied separately.

### Inspect the configuration

Open **Health** to find routes without verification, review or approval. Inspect the project tools and dependency files, then check workforce assignments and limits. A valid graph can still have missing tests. A configured tool is not evidence that it ran.

## Verify changes

### Scan, baseline and live checks

| Step | What it establishes |
| --- | --- |
| **Scan project** | Inspects a disposable copy of the selected commit for project files and compatible tools. It does not run project code. |
| **Run baseline** | Runs the configured suites and commands against that commit before the writer makes changes. |
| **Workflow checks** | Run on the routes the live task actually takes. Inspect which checks passed, failed or were skipped. |
| **Verify reviewed patch** | With host verification enabled, rebuilds a separate copy from the pinned commit and the patch under review. Runs the selected checks before approval. |

A workflow check that repeats a recorded baseline failure blocks delivery without spending a repair attempt on it. A different error in an already failing suite needs investigation. A host verification profile requires a passing baseline **before** the live run can start.

### Choose checks that prove the requested behavior

- **Patch integrity** requires a nonempty diff and runs `git diff --check`. The patch limit is 2 MiB.
- **JavaScript syntax** parses up to 100 changed JavaScript files. No matching files means skipped, not passed.
- **Node tests** run a test suite. An empty suite is not a successful result.
- **Project command** runs Node, Python, Git, Go, Cargo, Java or .NET directly, without a shell or model request. Choose the executable and enter one literal argument per line. For Python’s standard test discovery, use `-m`, `unittest` and `discover` on separate lines.

Project commands need a compatible Windows Codex CLI (0.162 or later) and run in a read-only sandbox with a 120-second timeout. Built-in checks use 30-second subprocess limits. A successful command is not necessarily a test. For example, `dotnet sln … list` inventories a solution; it does not compile or test it.

For .NET or Node.js projects that need dependencies, writable build outputs or a running application, use **Projects → Edit → Project verification**. Read the [setup, trust requirements and runtime checks](project-verification.md) first. Restored packages and generated files are not shared with the agents or regular workflow checks.

### Inspect the patch

Place path checks after the last writer. They inspect the diff **at that step**; they do not prevent file access or cover later edits.

| Node | Rule |
| --- | --- |
| **Changed paths?** | Route **Yes** if any changed path matches. A mixed patch with one match takes this branch. |
| **Change scope** | Require at least one change and reject any path outside the allowed set. |
| **Protected paths** | Reject changes to the selected paths. An unchanged protected file is fine. |

Enter one literal, case-sensitive Git path per line. Use `README.md` for a file or `src/` for a subtree. The latter does not match `src-old/`. No globs, blank lines, backslashes, traversal or `.git` paths. Use up to 32 entries, 500 characters per entry and 4,096 characters total. Unignored additions, deletions and both sides of renames count.

The **Docs only?** condition requires a nonempty patch consisting entirely of `.md`, `.markdown`, `.rst` or `.adoc` files. If your documentation builds a site or runs code, keep those checks on the documentation route.

### Prevent new uses of an unsupported API

Open **Projects → Edit → Architecture rules → Add rule**. For example:

| Field | Value |
| --- | --- |
| File or directory | `src/views/` |
| Forbidden text | `internal/pricing` |
| Repair guidance | Use the public pricing service instead. |

Foundry checks added lines during patch integrity checks, at approval and on patch export. An unchanged legacy import does not block unrelated work. A new comment containing the same literal **will** match. Use up to 12 rules; use a compiler or project linter for rules that require understanding the language. Keep guidance safe to share with the writer.

### Check structured output

Use **JSON contract** to verify a regular UTF-8 file up to 1 MiB. For example, select `/items/0/ready` in `result.json` and require the scalar `true`. The string `"true"` fails. A missing field is different from `null`.

- A blank JSON Pointer selects the whole document. Array indices start at zero. Escape `/` as `~1` and `~` as `~0` in a key. Pointers can be up to 500 characters.
- **JSON type** checks the selected value’s type. **JSON scalar equals** compares a parsed JSON literal up to 2,000 characters. Use strings for large identifiers.
- Failure reports omit the selector and values. An optional one-line **Failure hint** of up to 160 characters can tell the writer what to investigate. Only include text suitable for the report and repair prompt.

## Plan work

| If the work is… | Use… | Example |
| --- | --- | --- |
| One fix or small feature | **Run factory** with a concrete reproduction and expected result | Searching for `ab12` should find the same item as `AB12` without changing partial matches. |
| Several changes that build on one another | **Plan work** with an ordered sequence | Add a search endpoint, then connect the search page to it. |
| Independent changes that can start from the same commit | Two separate queue entries and two worker slots | Fix search normalization and add an unrelated report export. |

### Chain dependent changes

1. Pause the queue. Open **Factory tools → Plan work** or **Queue → Plan work**. Enter a request, read a GitHub issue with the GitHub CLI, or summarize a CI failure or production incident. Review imported text before sending it to agents.
2. Enter one testable outcome per line and select **Review plan**. Foundry estimates type, size and risk from the text, not the codebase. An initiative with 2–8 outcomes can split into ordered steps. Keep related assertions in one step if they describe one fix.
3. Edit and reorder up to eight steps. Choose **Preview plan** to simulate the sequence or **Live plan** to inspect the source and authorize work. High-risk edits and dependent changes require a healthy factory with mandatory approval. Live dependent steps also require a Git project, a writer and patch export.
4. Queue the plan, review the entries, then **Start queue**. A live successor waits even if a worker slot is free. A failed, rejected or interrupted predecessor does not release it.
5. After approval and completion, use **Deliver → Create local branch** on the previous run. With dispatch paused, select **Adopt branch** on the waiting step. Scan that exact commit, run a fresh baseline if required and **Confirm new base**. Restart the queue. This changes only that step’s source, not the saved factory or checkout.

If someone moved the delivered branch, review its new contents and plan again. To remove a chain, remove dependent entries from the end first.

### Run two independent changes in parallel

1. In a paused **Queue**, set **Worker slots** to **2**. If both tasks target the same checkout, select **Allow independent runs of the same project**. You can use one factory twice.
2. Use **Plan work** with two outcomes on separate lines. Choose **Split into two steps** if offered, then **Review plan** and **Start independently** on step 2. Alternatively, add two separate tasks. Give each run distinct acceptance criteria and name the files or components it owns. Check the commit and scope before **Start queue**. A later dependent step inherits only its immediate predecessor’s branch, not the combined changes.
3. Inspect each run separately. Each gets its own snapshot, budget, checks and approval. In **Parallel changes**, compare the reviewed patches for overlapping paths. An unavailable comparison is not a clean result, and even separate files can interact.
4. Integrate the branches deliberately and rerun tests on the combined result. Foundry does not merge them or certify that the combination works.

Choose one to three worker slots. Live runs can spend Codex usage concurrently. While work is active, you can increase capacity only with an empty, paused queue. A restart pauses dispatch and restores one slot with same-project concurrency off.

## Run and recover

**Queue** captures the workflow and selected agents when a task enters the queue. Live tasks also pin the commit. If a branch moves before dispatch, the job stops before agents run.

By default one job executes at a time. Up to eight additional approvals can wait while unrelated projects proceed. Starting the queue also permits newly added eligible tasks to run. Keep the server running for scheduled work. **Pause queue** stops dispatch, not the runs already in progress.

| Control | Behavior |
| --- | --- |
| **Pause** | Wait at a layer boundary. |
| **Stop** | Cancel active work. Closing a browser tab does not cancel a run. |
| **Resume** | Reuse a valid checkpoint and its workflow, rerun affected layers and obtain approval again. |
| **Replay** | Use the previous brief and criteria with current settings and a new snapshot. |

**Repair attempts per run** allows up to three shared attempts for automated retries and changes requested at a gate. A blocking reviewer must return **PASS**. An explicit **REVISE** or repairable check failure can trigger a return to the writer. A missing verdict or CLI setup failure is not a request to rewrite the code.

### Adaptive repairs

**Factory settings → Adaptive repairs** is on by default. Set **Repair attempts per run** to two or three to allow a change of approach after an unsuccessful repair. The setting does not raise the limit. Turn it off to send only the latest feedback directly to the writer.

| Evidence during a live run | What Foundry does |
| --- | --- |
| First repairable failure | Ask the assigned writer to reproduce the issue and test neighboring cases. |
| A reviewer rejects a patch despite passing tests upstream or alongside review on the same writer output | Ask the writer to check the assumption immediately against the contract or an independent local reference, including cases the reviewer did not mention. |
| The same check or reviewer blocks the same writer again, the patch stays unchanged, or an earlier failed patch comes back | Carry forward the counterexamples and change tactics. When possible, replay the connected read-only planning step before the writer. Otherwise the writer reconsiders the approach directly. |
| The new approach also fails, with an attempt left | Ask for a simpler implementation that preserves existing behavior and earlier fixes. |

Foundry can return to planning automatically **once per run**. The preceding layer must contain one read-only agent, not a reviewer, whose completed output the writer used. The writer must be alone in its layer and the only repair target. The planner uses the existing model and workspace. A failed or empty plan, or a change to the patch during planning, blocks the edit even if a failure route exists. If you resume through an earlier approval gate, Foundry repeats the pending plan against the verified checkpoint. It charges that work to the same run.

For a metered run, Foundry sets aside the review reserve and estimates whether another plan and edit fit using previous measured costs. If space is tight, the writer receives shorter context and smaller command outputs. Estimates can be wrong; no budget increase or additional repair is automatic.

Open **Run history** and select a repair wire or inspect a node attempt to see the reason and route. The report includes the strategy history. A new attempt reruns downstream checks and review. Switching branches cannot erase a failed check or reviewer. Human decisions, environment failures and pre-existing baseline failures do not become permission to keep editing. When the limit is reached the run stops; a diagnostic patch is not approved work.

### Learn from past repairs

**Factory settings → Learn from past repairs** is on by default with adaptive repairs. For example, suppose two different tasks passed the tests but failed review. A targeted edit failed again on both, while a new plan led to an approved patch each time. The next matching review can go straight to the planner on the **first repair**. The initial edit still runs normally. If the planner is unavailable or too expensive, Foundry keeps the usual first repair.

Select **Scan project → Project repair history** to see the current evidence. In **Run details**, the same panel shows the snapshot that the run started with. Expand **Contributing runs** to identify the source jobs. The repair card explains when Foundry used a preference or kept the default. A job already underway does not learn from a concurrent job that finishes later.

- **What matches:** the same local Git checkout, configured reference, snapshot scope, factory, workflow, assigned agent settings, writer, active route and blocking check or reviewer. A review that contradicts passing tests is a separate case. Ordinary commits and canvas movements keep the history. A replacement clone or different scope does not. The bundled example is separate. A reference of `HEAD` remains `HEAD` when you switch branches; set a named reference to keep branch histories apart.
- **What counts:** only the final repair gets credit for a changed patch with fresh checks, counted tests, independent PASS, approval and completed handoff. Configured project or full verification must also pass. A miss means the matching check or reviewer blocked the same writer again. Earlier misses remain misses even if a later tactic worked. Skipped checks, operator substitutions, resumes, ambiguous multi-writer repairs, previews and budget stops do not earn wins.
- **When the choice changes:** Foundry uses up to eight recent distinct tasks for a matching case. Repeating the same brief and criteria does not add votes. The default must have missed at least twice. A challenger needs at least two verified wins, more wins than misses, and a win on its latest recorded use. It must beat the default and all other eligible alternatives using `(wins + 1) / (wins + misses + 2)`. A tie keeps the default. A new matching miss suspends the preference. These are observed outcomes, not a guarantee.
- **Controls:** turn learning off to keep only within-run adaptation. **Reset repair learning → Save changes** starts a fresh history for this factory without deleting run records. Existing jobs and saved versions retain their original settings. Foundry rebuilds the local index from runs with recorded repair context; older runs without it do not count. Prior prompts, source code and diagnostic text are not copied into the next job by this feature.

Learning does not train the underlying model, edit a factory, loosen checks, raise a budget or grant approval.

### Run limits

**Token budget** uses cumulative reported usage, including cached input once. A response can cross the threshold before the meter stops the run. This is not a hard billing cap. Set a review reserve to leave room for independent review. After a measured budget stop, **Resume** can accept a higher total and a reason. It preserves the edits, not a running model session.

**Workspace commands per attempt** counts command starts, not completed commands. Zero disables this guard. The count resets on each attempt.

## Review results

Inspect the patch, checks, reviewer verdict and attempts under **Run history**. Preview records are simulations. A diagnostic patch from an interrupted or failed run is not an approved result.

### Deliver an approved patch

1. At **Review & decide**, inspect the diff. If host verification is configured, use **Verify reviewed patch** before approving. You can instead request changes or reject. Requesting changes requires an available repair. Rejecting preserves the checkpoint.
2. After completion, review **Artifacts**. For a Git project, **Deliver → Create local branch** checks the source and approved patch, then creates a commit on a new `foundry/` branch without switching the original checkout.
3. Optionally use **Push & open draft PR**. This requires an authenticated GitHub CLI and matching GitHub.com fetch and push destinations for `origin`. A push can trigger CI and is not rolled back if PR creation fails. Refresh CI and review status explicitly.

### Improve a project

Under **Analytics → Live runs → Improvements → Project improvements**, inspect verification failures, reviewer corrections and rework. A recurring symptom is a starting point, not a diagnosis. Turn the observed behavior into a check that can fail before the fix and pass afterward.

1. Open **Source evidence** and check the failure. Set **Invariant to protect** to a specific rule, such as “a blank search never returns every record.” Choose the strongest practical **Prevention strategy**: architecture, API or type, static check, regression test, project tool, then written guidance.
2. Select a factory with the same checkout, ref and snapshot scope, a writer, patch integrity, behavioral checks, blocking review, required approval and patch export. Use a local branch if you want to verify integration later.
3. **Authorize & queue live task** requires a passing baseline with recognizable test results. For a project verification profile, the baseline and reviewed patch must pass with **zero skips** for promotion. Review and start the queued task separately.
4. After approval and completion, **Promote to new local branch**. Integrate the reviewed commit into the original target branch separately. **Inspect integration** checks ancestry and whether the reviewed files still match. Squashes and cherry-picks do not preserve the required ancestry.

| Outcome | What was established |
| --- | --- |
| **Operator assessment** | A person recorded a note. No machine verification of integration. |
| **Integration checked** | The reviewed commit reached the original branch, the affected files match and the frozen checks passed again on the target. |
| **Regression verified** | In addition, a named assertion failed on the original code and passed on both the reviewed commit and the integrated revision. |

For the last outcome, choose **Optional regression proof** and select a standalone Node test added or modified in the patch (`.test.js`, `.test.mjs` or `.test.cjs`). Foundry replays that same file with read-only Node permissions. Missing modules, skipped tests and syntax errors do not prove a regression. For other test frameworks, use **Rerun integrated checks** and record any separate reproduction evidence in your review.

A matching later failure can reopen a finding and retain the previous outcome. These checks do not establish that a change was deployed or that the fault can never recur.

Use **Save lesson** for guidance that should appear in future prompts for that factory. It does not change queued tasks, train a model or grant permissions.

### Import project signals

**Factory tools → Project signals → Import summaries or watch a local folder** accepts one sanitized JSON object per line. Use aliases instead of request URLs, customer data, stack traces or credentials. For example:

```jsonl
{"source":"build","key":"search-tests","kind":"ci","status":"failed","at":"2026-01-01T12:00:00Z","id":"build-42"}
{"source":"web","key":"search","kind":"latency","value":450,"threshold":300,"at":"2026-01-01T12:01:00Z"}
```

Each record needs short lowercase `source` and `key` aliases, a `kind` and UTC `at`. An optional stable `id` deduplicates retries; `count` defaults to one. Use `ci` with `failed` or `passed` status, `error` for runtime failures, `latency` for milliseconds above a threshold or `regression` with a numeric value, threshold and direction (`above` or `below`).

Paste a batch or enable **Watch local summaries** to read regular `.json` or `.ndjson` files from `.local/observations/inbox/` every 15 seconds while Foundry runs. Keep at most 32 files, each with up to 64 lines and 64 KiB. Foundry leaves them in place. Move processed files out and select **Refresh** to inspect new samples.

Choose a matching **Target factory for drafts** and select **Plan fix** to review a suggested task. Import never starts a run or connects to the reported service. A newer failure reopens a dismissed signal; a healthy reading alone is not evidence of a fix.

### Compare workflow revisions

Open **Factory tools → Version history** to label a revision or restore a copy. A normal duplicate can share agent profiles. Restoring a factory from a version or run gives it independent profiles.

Under **Factory tools → Test cases**, use **Compare versions** to queue the same task twice. Both versions need the same source and snapshot scope. **Preview both** compares routing only. For a live comparison, scan and confirm a separate passing baseline on each side that uses a project verification profile.

**Analytics → Compare revisions** matches the latest live results for identical source, scope, commit, brief and criteria. Compare time and tokens only when both runs succeeded, and inspect any lost checks or approvals before choosing a faster workflow.
