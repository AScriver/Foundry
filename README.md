# Foundry

Foundry is a **visual software factory for local Git projects**. Connect Codex agents, automated checks and human approvals on a canvas. Reuse the workflow for each bug report or feature request, then review the resulting patch before it reaches your repository.

[Quick start](#quick-start) · [Connect a repository](#connect-a-repository) · [Operator guide](docs/operator-guide.md) · [Design](FACTORY-DESIGN.md) · [Development](#development)

![Foundry’s routed delivery workflow. A developer’s patch goes through code or documentation checks, then independent review and human approval before delivery.](docs/images/routed-delivery.jpg)

*Routed delivery selects checks based on the files that changed. Dashed lines show where failed checks can send work back for repair.*

## Quick start

On **Windows**, install **Node.js 24+** and **Git**. Live agent steps use your existing signed-in **Codex** installation. You can try the designer and preview a run without making a model request.

```powershell
git clone https://github.com/AScriver/Foundry.git
Set-Location Foundry
node open.mjs
```

You can also double-click **Start Foundry.cmd**. Both launchers open [Foundry in your browser](http://127.0.0.1:4319/). The UI is prebuilt. No package installation is required to start the app.

### Try the shipping example

1. In **Feature delivery**, read the **Task brief**: make standard shipping free on orders of `$50` or more while keeping express shipping at `$15`.
2. Select **Preview**. Follow the steps to **Review & decide**, then select **Approve preview**. This simulates the route without reading a project, running tests or calling a model.
3. For a real change, return to **Editor** and select **Run factory → Start live run**. Live agents use your Codex account. At the approval step, inspect the diff and check results. Did the tests cover both `$49.99` and `$50.00`?
4. After approval, open **Artifacts** to inspect the Git patch and JSON report.

## Connect a repository

> [!IMPORTANT]
> Select the **Git root**, even for a single application in a monorepo. Use **Snapshot scope** to include just the application, tests and shared build inputs. The selected files must fit within **50,000 regular files and 512 MiB**. No symlinks or submodules. [See the .NET web project example](docs/project-verification.md#example-aspnet-core-in-a-monorepo).

Open the factory name menu and select **New factory**. Choose a starting point:

| Template | Use it when |
| --- | --- |
| **Read-only project assessment** | You want an investigation and recommendations before anyone edits code. |
| **Feature delivery** | A bug fix or feature can follow one set of checks. |
| **Routed delivery · Docs or code** | Documentation-only changes need different checks. Both routes still require review and approval. |

1. Choose a saved project under **Workspace source**, or select **Local Git project** and enter the absolute Git root and a branch, tag, commit ID or `HEAD`. Saving a new root creates a profile.
2. Select **Scan project**. Review the suggested checks and choose tests that exercise your application. The scan does not run project code or install dependencies.
3. For changes that need writable build outputs, configure **Project verification** for .NET or Node.js. These optional profiles run trusted code **on your computer, outside the agent sandbox**. You confirm the baseline and reviewed patch separately.
4. Select **Create factory**. Open **Run factory**, enter a brief and acceptance criteria, then select **Scan project → Run baseline** to test the unchanged commit. A passing baseline is required for live work with a verification profile.

Foundry works in a separate snapshot. Uncommitted edits and untracked files stay in your checkout. Approval does not merge or deploy anything. For an approved patch, **Deliver → Create local branch** creates a new branch without switching your checkout. Opening a draft pull request is a separate, optional GitHub action.

### Reuse a project

Open **Projects → New project** to configure a repository once, then **Attach factory** to connect one or more workflows. The profile shares the Git reference, snapshot scope, architecture rules, verification settings and approved lessons. Each workflow keeps its own task and check commands for that project.

Switch projects in **Factory settings → Workspace source**. On first use, scan the new repository and review the suggested checks. Switching back restores compatible node settings. [How project isolation works](docs/operator-guide.md#project-profiles).

## Operating a factory

- **[Design the workflow](docs/operator-guide.md#design-the-workflow)** — assign agents, connect branches and see which routes lack checks.
- **[Verify changes](docs/operator-guide.md#verify-changes)** — restrict changed paths, enforce architecture rules and validate JSON.
- **[Test the application](docs/project-verification.md)** — restore dependencies, run tests and check HTTP responses or browser behavior.
- **[Plan work](docs/operator-guide.md#plan-work)** — split a large feature into dependent steps or run independent changes in parallel.
- **[Run and recover](docs/operator-guide.md#run-and-recover)** — schedule tasks, limit retries and resume interrupted work.
- **[Adaptive repairs](docs/operator-guide.md#adaptive-repairs)** — recognize repeated failures, revisit the plan and recheck the patch without increasing the run budget.
- **[Project repair history](docs/operator-guide.md#learn-from-past-repairs)** — use verified outcomes from similar jobs to pick a better first repair. Inspect the evidence or reset the preference without deleting earlier runs.
- **[Review results](docs/operator-guide.md#review-results)** — inspect evidence, deliver patches and compare workflow revisions.
- **[Improve a project](docs/operator-guide.md#improve-a-project)** — investigate recurring faults and verify that a regression test catches the original failure.

## Data and privacy

The server listens on the loopback interface only. Codex can still send project context to your configured provider. Use trusted repositories and keep credentials out of tracked files, task briefs and command arguments.

Foundry stores settings, prompts, run history, snapshots, [project signals](docs/operator-guide.md#import-project-signals) and artifacts in plaintext under `.local/`. Screenshots can include visible page data. Use synthetic fixtures. Git ignores that directory. Cloning the repository gives you the starter workflow, not another operator’s data.

## Development

The [server](server/) uses Node.js built-ins. The [React editor](ui/) and the server share [workflow definitions and validation](shared/). To rebuild the UI and run the [test suite](test/):

```powershell
npm ci
npm run build
npm test
```

Run `npm start` if the server is stopped, or reload the browser after rebuilding. Tests do not request live model inference. For additional integration coverage, set either variable before running `npm test`:

- `$env:FOUNDRY_TEST_SANDBOX = '1'` — Windows Codex sandbox checks.
- `$env:FOUNDRY_TEST_BROWSER = '1'` — managed Chromium checks after [browser setup](docs/project-verification.md#optional-browser-setup).

[Architecture and design rationale](FACTORY-DESIGN.md) · [Third-party notices](THIRD-PARTY.md)
