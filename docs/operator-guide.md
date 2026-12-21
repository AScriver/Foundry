# Operator guide

[Back to Foundry](../README.md) · [Design](#design-the-workflow) · [Checks](#verify-changes) · [Runs](#run-and-recover) · [Results](#review-results)

## Design the workflow

A **factory** is the reusable definition. A **run** is one task executed against a particular version of that definition. Edit **Task brief** to change the defaults, or override the brief and acceptance criteria in the run dialog for one job.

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
| **Live verification** | Runs the checks reached by the workflow against the working snapshot. Inspect which checks passed, failed or were skipped. |

A failure identical to a recorded baseline failure blocks delivery without spending a repair attempt on it. A different error in an already failing suite needs investigation. Foundry does not install dependencies or copy uncommitted build products into a run.

### Choose checks that prove the requested behavior

- **Patch integrity** requires a nonempty diff and runs `git diff --check`. The patch limit is 2 MiB.
- **JavaScript syntax** parses up to 100 changed JavaScript files. No matching files means skipped, not passed.
- **Node tests** run a test suite. An empty suite is not a successful result.
- **Project command** runs Node, Python, Git, Go, Cargo, Java or .NET directly, without a shell or model request. Choose the executable and enter one literal argument per line. For Python’s standard test discovery, use `-m`, `unittest` and `discover` on separate lines.

Project commands need a compatible Windows Codex CLI (0.162 or later) and run in a read-only sandbox with a 120-second timeout. Built-in checks use 30-second subprocess limits. Commands that restore packages, write caches or build outputs may need a separate verification environment. For example, `dotnet sln … list` inventories a solution; it does not compile or test it.

### Inspect the patch

Place path checks after the last writer. They inspect the diff **at that step**; they do not prevent file access or cover later edits.

| Node | Rule |
| --- | --- |
| **Changed paths?** | Route **Yes** if any changed path matches. A mixed patch with one match takes this branch. |
| **Change scope** | Require at least one change and reject any path outside the allowed set. |
| **Protected paths** | Reject changes to the selected paths. An unchanged protected file is fine. |

Enter one literal, case-sensitive Git path per line. Use `README.md` for a file or `src/` for a subtree. The latter does not match `src-old/`. No globs, blank lines, backslashes, traversal or `.git` paths. Use up to 32 entries, 500 characters per entry and 4,096 characters total. Unignored additions, deletions and both sides of renames count.

The **Docs only?** condition requires a nonempty patch consisting entirely of `.md`, `.markdown`, `.rst` or `.adoc` files. If your documentation builds a site or runs code, keep those checks on the documentation route.

### Check structured output

Use **JSON contract** to verify a regular UTF-8 file up to 1 MiB. For example, select `/items/0/ready` in `result.json` and require the scalar `true`. The string `"true"` fails. A missing field is different from `null`.

- A blank JSON Pointer selects the whole document. Array indices start at zero. Escape `/` as `~1` and `~` as `~0` in a key. Pointers can be up to 500 characters.
- **JSON type** checks the selected value’s type. **JSON scalar equals** compares a parsed JSON literal up to 2,000 characters. Use strings for large identifiers.
- Failure reports omit the selector and values. An optional one-line **Failure hint** of up to 160 characters can tell the writer what to investigate. Only include text suitable for the report and repair prompt.

## Run and recover

**Queue** captures the workflow and selected agents when a task enters the queue. Live tasks also pin the commit. If a branch moves before dispatch, the job stops before agents run. For dependent changes, select the first result’s branch or integrate it before queuing the next task.

One job executes at a time. Up to eight additional approvals can wait while unrelated projects proceed. Starting the queue also permits newly added eligible tasks to run. Keep the server running for scheduled work. Restarting pauses dispatch.

| Control | Behavior |
| --- | --- |
| **Pause** | Wait at a layer boundary. |
| **Stop** | Cancel active work. Closing a browser tab does not cancel a run. |
| **Resume** | Reuse a valid checkpoint and its workflow, rerun affected layers and obtain approval again. |
| **Replay** | Use the previous brief and criteria with current settings and a new snapshot. |

**Repair attempts per run** allows up to three shared attempts for automated retries and changes requested at a gate. A blocking reviewer must return **PASS**. An explicit **REVISE** or repairable check failure can trigger a return to the writer. A missing verdict or CLI setup failure is not a request to rewrite the code.

**Token budget** uses cumulative reported usage, including cached input once. A response can cross the threshold before the meter stops the run. This is not a hard billing cap. Set a review reserve to leave room for independent review. After a measured budget stop, **Resume** can accept a higher total and a reason. It preserves the edits, not a running model session.

**Workspace commands per attempt** counts command starts, not completed commands. Zero disables this guard. The count resets on each attempt.

## Review results

Inspect the patch, checks, reviewer verdict and attempts under **Run history**. Preview records are simulations. A diagnostic patch from an interrupted or failed run is not an approved result.

### Deliver an approved patch

1. At **Review & decide**, approve, request changes or reject. Requesting changes requires an available repair. Rejecting preserves the checkpoint.
2. After completion, review **Artifacts**. For a Git project, **Deliver → Create local branch** checks the source and approved patch, then creates a commit on a new `foundry/` branch without switching the original checkout.
3. Optionally use **Push & open draft PR**. This requires an authenticated GitHub CLI and matching GitHub.com fetch and push destinations for `origin`. A push can trigger CI and is not rolled back if PR creation fails. Refresh CI and review status explicitly.

### Improve a project

Under **Analytics → Live runs → Improvements → Project improvements**, inspect verification failures, reviewer corrections and rework. A recurring symptom is a starting point, not a diagnosis. Turn the observed behavior into a check that can fail before the fix and pass afterward.

Select a factory for the same checkout and ref with a writer, patch integrity, behavioral checks, blocking review, required approval and patch export. **Authorize & queue live task** requires a green baseline at the selected commit. Review the queued work before starting it. After delivery, record the outcome separately from the approval decision.

Use **Save lesson** for guidance that should appear in future prompts for that factory. It does not change queued tasks, train a model or grant permissions.

### Compare workflow revisions

Open **Factory tools → Version history** to label a revision or restore a copy. A normal duplicate can share agent profiles. Restoring a factory from a version or run gives it independent profiles.

Under **Factory tools → Test cases**, use **Compare versions** to queue the same task twice. **Analytics → Compare revisions** matches the latest live results for identical source, commit, brief and criteria. Compare time and tokens only when both runs succeeded, and inspect any lost checks or approvals before choosing a faster workflow.
