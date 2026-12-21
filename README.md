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
> Select the **Git root**, not a project subfolder. The entire selected commit must fit within **10,000 regular files and 64 MiB**. Symlinks and submodules are unsupported. **Change scope** restricts the patch, not the snapshot size.

Open the factory name menu and select **New factory**. Choose a starting point:

| Template | Use it when |
| --- | --- |
| **Read-only project assessment** | You want an investigation and recommendations before anyone edits code. |
| **Feature delivery** | A bug fix or feature can follow one set of checks. |
| **Routed delivery · Docs or code** | Documentation-only changes need different checks. Both routes still require review and approval. |

1. Choose **Local Git project**. Enter the absolute repository path and a local branch, tag, commit ID or `HEAD`.
2. Select **Scan project**. Review the suggested checks and choose tests that exercise your application. The scan does not run project code or install dependencies.
3. Select **Create factory**. Open **Run factory**, enter a brief and acceptance criteria, then use **Run baseline** to check the unchanged commit before starting a live run.

Foundry works in a separate snapshot. Uncommitted edits and untracked files stay in your checkout. Approval does not merge or deploy anything. For an approved patch, **Deliver → Create local branch** creates a new branch without switching your checkout. Opening a draft pull request is a separate, optional GitHub action.

## Operating a factory

- **[Design the workflow](docs/operator-guide.md#design-the-workflow)** — assign agents, connect branches and see which routes lack checks.
- **[Verify changes](docs/operator-guide.md#verify-changes)** — restrict changed paths, validate JSON and configure project commands.
- **[Run and recover](docs/operator-guide.md#run-and-recover)** — queue tasks, limit retries and resume interrupted work.
- **[Review results](docs/operator-guide.md#review-results)** — inspect evidence, deliver patches and compare workflow revisions.

## Data and privacy

The server listens on the loopback interface only. Codex can still send project context to your configured provider. Use trusted repositories and keep credentials out of tracked files, task briefs and command arguments.

Foundry stores settings, prompts, run history, snapshots and artifacts in plaintext under `.local/`. Git ignores that directory. Cloning the repository gives you the starter workflow, not another operator’s data.

## Development

The [server](server/) uses Node.js built-ins. The [React editor](ui/) and the server share [workflow definitions and validation](shared/). To rebuild the UI and run the [test suite](test/):

```powershell
npm ci
npm run build
npm test
```

Run `npm start` if the server is stopped, or reload the browser after rebuilding. To include the Windows sandbox integration tests, set `$env:FOUNDRY_TEST_SANDBOX = '1'` before running `npm test`. The tests do not request live model inference.

[Architecture and design rationale](FACTORY-DESIGN.md) · [Third-party notices](THIRD-PARTY.md)
