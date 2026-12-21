# Verify a local project

[Back to Foundry](../README.md) · [Operator guide](operator-guide.md) · [.NET example](#example-aspnet-core-in-a-monorepo) · [Node.js](#nodejs-packages) · [Runtime checks](#runtime-checks)

Use **Workflow checks only** when a read-only check can settle the question. Choose a **Project verification** profile when you need a fresh dependency restore, writable build outputs, counted tests or a running web app. A profile adds checks to a delivery factory; it does not replace its workflow nodes.

> [!WARNING]
> Project verification executes code **outside the Codex sandbox**, on the computer running Foundry. The disposable directory separates files, not permissions or network access. Review build scripts, package sources, tests and startup code before authorizing either version. Use trusted projects, synthetic data and isolated services. Never point a test at a production database.

## Example: ASP.NET Core in a monorepo

Suppose `C:\Code\CurrentSprint` is the Git root, the web application lives under `Projects/WWW/`, and a sibling project provides shared business logic. These are illustrative paths, not a required solution layout.

1. Create a **Routed delivery** factory. Choose **Local Git project**. Set **Absolute repository path** to `C:\Code\CurrentSprint`, not `C:\Code\CurrentSprint\Projects\WWW`. Select the local branch or commit to test. A local branch is useful for [checking integration later](operator-guide.md#improve-a-project).
2. Leave **Snapshot scope** blank for the entire commit, or enter the subset below under **Include paths**. Match the actual committed names, remove nonexistent entries and include all transitive project references and build inputs.

   ```text
   Projects/WWW/
   Projects/Shared/
   Tests/WWW.Tests/
   Directory.Build.props
   Directory.Build.targets
   Directory.Packages.props
   global.json
   NuGet.Config
   ```

3. Under **Project verification**, choose **.NET · Restore, build and test**. Enter `Projects/WWW/Web.csproj` for **Application project** and `Tests/WWW.Tests/Web.Tests.csproj` for **Test project**. Keep **Build application before tests** on. Select project files, not a solution. Install the SDK required by the project on the Foundry host.
4. Select **Scan project**. Check the commit, scope and tools. The scan does not prove that dependencies restore or tests run. Review any suggested workflow checks. For example, a `dotnet sln … list` command reports solution membership, not working behavior.
5. Save the factory. Open **Run factory**, enter the task, then **Scan project → Run baseline**. Review the displayed commands and source revision before confirming. A successful baseline restores the selected projects, builds the application and obtains at least one passing test from VSTest TRX results. It cannot depend on a developer’s existing `bin/` or `obj/` directories.
6. Start a live run. At **Review & decide**, read the patch and reviewer findings. Choose **Verify reviewed patch** only if you trust the changed code. Review the test counts, runtime results and patch identifier before approving. [Delivery is a separate step](operator-guide.md#deliver-an-approved-patch).

For a smaller change, constrain edits without hiding dependencies: include shared libraries in **Snapshot scope**, then add a **Change scope** node after the writer permitting just `Projects/WWW/` and `Tests/WWW.Tests/`.

### Snapshot boundaries

- Include up to 32 literal, case-sensitive Git paths, one per line. Use `/` separators, with a trailing slash for directories. Every entry must match the selected commit. No globs or traversal. Limit: 500 characters per entry, 4,096 total.
- The snapshot keeps repository-relative paths. Selected content must fit within 50,000 regular files and 512 MiB. Links, submodules and paths that differ only by case are unsupported. Changes outside a configured scope are rejected. The exported patch has a separate 2 MiB limit.
- The source is a commit, not the current working tree. Uncommitted fixes, local packages, secrets and machine-specific files are not a substitute for declared build inputs. Keep required inputs in source control without credentials. Run Foundry outside the target checkout.

## Node.js packages

Choose **Node.js · Package and tests** and enter the root-relative manifest path, for example `apps/api/package.json`. Include the package, its tests, lockfile and any local dependencies in scope.

- **Install locked dependencies** runs `npm ci --ignore-scripts --no-fund --no-audit`. It requires a compatible lockfile. Packages that depend on installation scripts may not work.
- **Run the package build script** runs `npm run build --ignore-scripts`. The named build script still executes.
- Foundry runs `node --test` from the package directory, **not** `npm test`. Use discoverable Node tests. An empty file, an all-skipped suite or a successful build with no passing tests does not qualify.

## What the profile verifies

The factory needs a writer, an approval gate after the final writer and patch export. The baseline checks the original commit. At approval, Foundry reconstructs the candidate from that commit and the reviewed patch rather than trusting build outputs in the writer’s directory. A changed patch requires new evidence.

Each verification gets fresh working files, cache directories and a temporary directory exposed as `FOUNDRY_TEST_DATA`. Point tests at that directory for disposable fixtures; Foundry does not create a database or supply credentials. Restore may require network access, and local private feed settings may not be available. The profile has a five-minute time limit.

Compare passed and skipped counts with the baseline. Fewer passes, additional skips or fewer runtime checks block approval. Stable counts do not prove that the same assertions ran. Check the test diff and look for a test that would fail without the requested change. The [project improvement workflow](operator-guide.md#improve-a-project) additionally requires no skips for profile-based promotion.

## Runtime checks

Enable **Run the application after tests** in either profile. Use assertions that should pass on **both** the baseline and the candidate. For a brand-new endpoint, put its acceptance test in the patch first; making a nonexistent route a required baseline check would prevent the run from starting.

| Setting | How to configure it |
| --- | --- |
| **Built application DLL** | Enter the Git-root-relative build output, e.g. `Projects/WWW/bin/Debug/net8.0/Web.dll`. Match the actual target framework and assembly name. The app must honor the supplied `--urls` loopback address and use the `Testing` environment. |
| **Server entry file** | For Node.js, use a repository-relative `.js`, `.mjs` or `.cjs` entry point. Listen on `process.env.HOST` and `process.env.PORT`. Foundry sets `NODE_ENV=test`. |
| **HTTP checks** | Configure 1–8 local GET paths. The first waits for startup. Match the exact HTTP status and optionally a text fragment, e.g. `/health`, `200`, `ready`. Responses are limited to 1 MiB. Redirects are not followed. |
| **Generate boundary cases** | Enter a path such as `/shipping?amount={n}`, threshold `50` and distinct markers `paid` below and `free` at or above. Each response must return 200 and contain only the correct marker. **Sample a wider range** adds both endpoints and up to 16 repeatable values to the nine boundary cases. A failure reports the input to replay. |
| **Browser acceptance check** | Enter a page path, optional exact button name and exact visible text. For example, open `/cart`, click **Review** and require **Cart ready** to become visible. If a click is specified, the target must not already be visible before it. |

Runtime checks use a temporary loopback port and have a 45-second limit. Browser checks support same-origin GET requests only, not form submissions, external assets or WebSocket-dependent flows. An optional PNG captures the visible state of a successful candidate check, not a visual comparison against the baseline.

### Optional browser setup

Install Playwright 1.48 or later and its matching managed Chromium in the **Foundry** installation, not the target project. For example, from the Foundry directory:

```powershell
npm install --no-save --package-lock=false playwright
.\node_modules\.bin\playwright.cmd install chromium
```

This local installation is not part of Foundry’s locked dependencies. Repeat it after `npm ci` if needed. The check launches a separate headless browser, not your everyday browser profile.

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| Missing path or project | Confirm the selected commit, exact case, trailing directory slash and referenced projects. Do not create a nested Git repository to solve a scope error. |
| Successful scan, failed restore | Check the SDK, lockfile, feed availability and root build files. A scan does not download packages. |
| A workflow test cannot find installed packages | Profile dependencies exist only in its temporary copy. Keep independent workflow checks compatible with a clean snapshot. |
| No passing tests | Check the test target and discovery format. A solution listing, build output or test process exit code is not a positive count. |
| Runtime startup fails | Check the entry path, framework version, loopback binding and test-only configuration. Confirm the app works without external login or live services. |
