# OpenAgent

**Development build.** Use trusted repositories. The [independent review](docs/REVIEW.md) identified security and recovery defects in an earlier revision. The branch includes fixes and regression tests, with a follow-up review pending.

A Bun and TypeScript terminal coding agent with OpenTUI Solid, Vercel AI SDK, explicit permissions, and project-bound sessions.

Version 0.4.0 adds GitHub issue and draft PR workflows, resumable task checkpoints, affected workspace checks, review patch previews and a paired SWE-bench evaluation. Version 0.3.0 adds code search and change impact analysis, automatic context selection, reviewable memory suggestions, regression-driven debugging, read-only Git review and a 100-task evaluation suite.

## Install and run

Requires **Bun 1.5.0 or newer**. Install Bun using the instructions at [bun.sh](https://bun.sh/docs/installation). Optional TypeScript language-server diagnostics also require Node 22.22.2 or newer.

### First run

With a running tool-capable Ollama model, install dependencies, build, check the environment, validate live inference and save project defaults in one command.

```sh
bun run setup --provider ollama --live
```

On Windows, first set `$env:OPENAGENT_WSL_DISTRO = 'Ubuntu'` to select a trusted WSL 2 distribution with bubblewrap. For read-only use, add `--plan` to skip the shell check. For another provider, pass `--provider` and `--model`. For API-key providers, interactive setup prompts for a missing key and saves it in the OS credential store. Omit `--live` to skip model inference.

For an already installed CLI, run in each project where you want defaults.

```sh
openagent doctor --setup --provider openai --model MODEL_ID --live
openagent doctor --json
openagent
```

`openagent setup` is an alias for `openagent doctor --setup`. Doctor checks Bun, Git, project memory, verification configuration, shell availability and model setup. It does not execute project hooks or project tests. A protected branch is reported as a warning so planning remains available. Without `--live`, adapter loading alone cannot confirm the model works. The live probe makes two small inference requests that may incur charges. It asks the model to call an isolated lookup tool and return its random code. No repository files, memories or session messages are included in that probe.

Setup saves the provider, model and optional credential-free base URL outside the checkout after checks pass. Shell privileges and credentials are excluded. CLI flags override saved defaults. Projects without defaults can still be used with explicit flags.

For a manual build from this checkout:

```sh
bun install --frozen-lockfile
bun run build
bun --no-env-file bin/openagent.mjs
```

For a global `openagent` command, install the built checkout once:

```sh
bun add --global .
cd /path/to/any/project
openagent
```

If your global Bun is older than 1.5, the project includes a development runtime at `node_modules/bun/bin/bun.exe` on Windows. `bun run dev` runs source with the Solid compiler; the built app does not need that compiler preload.

## Connect a model

In the terminal, type `/connect` and search by provider name or ID. Choose a provider and enter the API key in the masked prompt. ChatGPT and GitHub Copilot use device sign-in. Select a saved provider to reuse, replace, or remove its credential. You can also type `/connect PROVIDER` for direct entry or `/disconnect PROVIDER` to remove a saved credential after confirmation.

OpenAgent verifies the write by reading the credential back from the OS store. User settings record provider IDs and recent models. On a fresh interactive launch, OpenAgent checks the store before choosing a remembered provider. Explicit provider selection, a resumed session's provider, and `OPENAGENT_PROVIDER` take precedence in that order. Use `/models` to select a model. For catalogue providers, OpenAgent can select a tool-capable model on the first task.

The CLI also supports direct login.

```sh
openagent login openai
openagent models openai
openagent --provider openai --model MODEL_ID
```

`login` reads a hidden key and stores it in the OS credential store through `Bun.secrets`: Windows Credential Manager, macOS Keychain, or Linux libsecret. It fails closed when the store is unavailable. There is no plaintext fallback. CI can pipe a key to `openagent login PROVIDER --key-stdin`, or use the provider's environment variable / `OPENAGENT_API_KEY`. Avoid putting credentials on a command line or in project configuration.

The Models.dev catalogue supplies provider SDKs, model IDs, advertised tool support, context/output limits, and token prices. `/refresh` refreshes the cache. Offline cached data is marked stale. Models without advertised tool calling are excluded from the coding picker. Optional provider adapters load when selected; an unavailable adapter produces an installation instruction. Providers with additional cloud identity or deployment settings accept `--provider-options '{"region":"us-east-1"}'`, `--adapter PACKAGE`, and `--factory EXPORT`. AWS/Vertex keep their SDK credential chains; Azure accepts `AZURE_RESOURCE_NAME` and `AZURE_API_KEY`.

GitLab's optional SDK is not bundled because its current release requires a vulnerable legacy Zod dependency. The generic adapter loader can use a separately installed `gitlab-ai-provider` when the user explicitly chooses it; its upstream dependency risk and live compatibility remain unverified. The source compiler pins patched parse5 8.1.1, with build and TUI compatibility checks.

Local and compatible endpoints:

```sh
openagent --provider ollama --model MODEL_ID
openagent --provider lmstudio --model MODEL_ID
openagent --provider compatible --base-url http://localhost:8080/v1 --model MODEL_ID
```

Ollama defaults to `localhost:11434/v1`; LM Studio to `localhost:1234/v1`. These services must already be running.

`openagent models ollama` and `openagent models lmstudio` query the running server's installed models. Native metadata supplies context and tool support when available; unknown prices remain unpriced. Compatible endpoints can list models with `openagent models compatible --base-url URL`.

### ChatGPT and GitHub Copilot

```sh
openagent login chatgpt
openagent login github-copilot
openagent logout PROVIDER
```

Device authorization is implemented, including token storage and ChatGPT refresh. You must supply an **authorized OAuth client registration** with `OPENAGENT_CHATGPT_CLIENT_ID` or `OPENAGENT_GITHUB_CLIENT_ID`; then approve the code in your browser using an entitled account. OpenAgent does not silently reuse another application's OAuth identity. GitHub Copilot additionally requires an app/token authorized for Copilot's entitlement exchange. An existing authorized token can be supplied through `COPILOT_GITHUB_TOKEN`. There is no Claude subscription sign-in.

Protocol tests cover both account flows. Live account validation remains pending. See the [verification report](docs/VERIFICATION.md) for provider coverage.

## Use

Type a task, such as “Find the failing test, fix its cause, and rerun the checks.” The agent streams text, tool calls/results, shell output, diffs, and its plan. Read-only calls can run concurrently; file mutations and commands are queued. Tool errors return to the model for correction. A task is bounded to 80 model steps; subagents to 12 steps and two nesting levels.

Type `/` in an empty composer or press Ctrl+P to open the command palette. Filter by command, alias, category, or description. Use ↑/↓, Page Up/Down, or Home/End to navigate, Enter to run, and Esc to dismiss. Tab completes a slash command or file mention.

Enter sends a prompt. Alt+Enter or Shift+Enter adds a line. While a task runs, the spinner shows **Esc interrupt**. Additional prompts queue in order. Ctrl+Alt+Q clears the queue. Ctrl+C copies selected text, interrupts active work, or exits when idle. Ctrl+L clears the view.

Permission dialogs default to denial. Use Page Up/Down to read long previews before approving. Press 1 for once, 2 for the same action in this session, or 3 to deny. Arrows, Enter, and mouse selection also work.

The conversation header shows open tabs, **+** for a new session, and the current status. Closing a tab keeps its saved history available through `/sessions`. Closing the last tab returns home. After the first successful interactive reply, OpenAgent requests a short title from the selected model using the first prompt. This extra request can incur provider charges. If title generation fails, OpenAgent uses a shortened prompt. Use `/rename` to set a title manually.

User messages have a colored left edge. While a reply is pending, **Thinking…** appears in the conversation and **Esc** interrupts processing. When the provider supplies reasoning text, expand the thought above the reply to read it. Timing appears when available. The reply footer shows the mode, generating model, elapsed time and output tokens per second when available. Local sessions retain these details across resume and fork. Portable exports omit reasoning text.

At 95 columns or wider, the sidebar extends beside the composer. It shows the session title, context, usage, plan and changed files, with the project path and current branch at the bottom. Expand **MCP** to see configured servers and their connection states. Toggle the sidebar in `/settings`.

Mention `@src/main.ts` or `@"path with spaces.ts"` to attach file contents. Repository files, project instructions, and fetched text remain subject to tool policy.

| Command | Action |
| --- | --- |
| `/connect`, `/disconnect [provider]` | Manage saved provider credentials |
| `/plan`, `/build` | Switch mode; Plan denies file mutations, shell and extensions |
| `/models`, `/model provider/model-id` | Switch model without discarding messages |
| `/sessions`, `/resume ID`, `/new` | Browse, search, resume, or start a project session |
| `/rename title`, `/fork [index]`, `/export [json\|markdown]`, `/import file` | Manage session history and portable transcripts |
| `/remember TEXT`, `/memory`, `/forget ID` | Save, list or delete project notes |
| `/report` | Show the last task's check results and file edits |
| `/delete-session [ID]` | Delete saved history after confirmation |
| `/checkpoint [label]`, `/checkpoints`, `/undo`, `/redo` | Create, restore, or reapply file-tool changes |
| `/find text`, `/timeline`, `/copy`, `/clear` | Search, navigate, copy the latest reply, or clear the view |
| `/stash [prompt]`, `/settings` | Temporarily store or restore a prompt and change interface preferences |
| `/map` | Compact source symbol/import map |
| `/impact NAME`, `/code-search QUERY` | Inspect affected files and tests or find relevant source excerpts |
| `/context [QUERY]` | Inspect the last retrieval or preview a query |
| `/memory review`, `/memory approve ID`, `/memory reject ID` | Decide which suggested notes to keep |
| `/debug PROBLEM` | Run project checks, reproduce a failure, repair and verify |
| `/review [--staged or --base REF]` | Request a read-only review of Git changes |
| `/compact` | Summarize older complete exchanges with the selected model |
| `/skills`, `/agents` | List discovered extensions |
| `/usage`, `/status`, `/reload` | Inspect usage and integrations or close integrations and clear grants |
| `/refresh`, `/help`, `/exit` | Refresh the catalogue, show help, or exit |

The sidebar and status bar use the latest step's reported input plus output tokens. Context usage divides that total by the model's context limit. Cache usage divides the step's cached input by its total input. Each percentage appears when its inputs are available. Session totals include earlier steps, with cache reads, cache writes, and reasoning shown separately when reported. When step counts are unavailable, the detailed view labels its text-length estimate. Automatic compaction uses that estimate near 80% of the advertised limit. Dollar estimates use catalogue rates and can differ from provider billing.

### Headless

```sh
openagent -p "Explain the repository" --plan --provider openai --model MODEL_ID
openagent -p "Fix the tests" --allow --sandbox host --provider openai --model MODEL_ID
openagent -p "Review this file" --plan --json --provider ollama --model MODEL_ID
openagent --resume SESSION_ID
openagent --continue
```

Without `--allow`, headless mutations fail closed. `--allow` authorizes tool actions for that invocation. `--json` emits newline-delimited events to stdout; diagnostics go to stderr. Exit status is nonzero on task failure. Do not wrap untrusted external requests in an unrestricted `--allow --sandbox host` service.

### Understand the project

```sh
openagent search "where are failed checks retried"
openagent impact runChecks
openagent impact src/core/verification.ts
openagent context "change the repair limit" --json
```

These commands run locally without model inference. The TypeScript compiler parses JavaScript and TypeScript and resolves symbol references in memory. A graph follows relative imports to downstream files and likely tests. Other supported languages use simpler declaration matching. Dynamic imports with computed paths, custom aliases and external packages can leave gaps. The index reuses unchanged entries within the running process, with limits of 2,500 files, 192 KB per file and 16 million characters overall. Use grep for files outside the index.

Search ranks identifiers, related terms and neighboring modules locally. On each model task, OpenAgent can send the selected provider up to six relevant source excerpts and six approved notes. It skips explicitly attached paths and duplicate excerpts. Automatic retrieval has a separate budget of up to 3,000 estimated tokens or 16% of the context window, reduced as history grows. Use `/context` to see the selected paths, memory IDs and token estimates. Explicit file attachments are separate. Compaction retains recent explicit constraints such as lines starting with “Never” or “Do not”.

### Project memory

```sh
openagent remember "Use the existing database migration helpers."
openagent memory
openagent memory review
openagent memory approve SUGGESTION_ID
openagent memory reject SUGGESTION_ID
openagent memory search migration
openagent memory refresh MEMORY_ID
openagent memory export --json
openagent memory remove MEMORY_ID
openagent forget MEMORY_ID
```

`remember` saves a note directly. OpenAgent can also suggest a preference or a verified repair. Suggestions stay in the originating session until approved or rejected. Review their text before approving. An approved note mentioning `@src/db.ts` or `@"path with spaces.ts"` becomes stale when the file changes or disappears. Stale notes stay out of model context. After checking the updated file and note, use `memory refresh` to accept the current contents.

Up to 32 notes of 500 characters each are kept as plain text per canonical project directory under the session data directory's `projects` folder. Approved notes are shared across sessions and branches in this checkout. Keep secrets out of them. Removing a note prevents future retrieval while existing conversations retain their history. Notes cannot grant tool permissions.

### Debug or review a change

```sh
openagent debug "Empty carts cause an exception" --repro "bun test tests/cart.test.ts" --allow --json
openagent review
openagent review --staged --json
openagent review --base origin/feature-start
```

Debug runs the reproduction command and configured checks first. If they all pass, the agent must introduce a failing regression test before editing production files. The runtime keeps that test fixed during repair and rejects a passing reproduction or a recognized compilation or dependency failure. If a baseline check already fails, repair can begin directly. Reports include baseline exits, stack locations when available, and new or repeated failure signatures. Repeated identical failures stop the loop. Use only trusted commands and configure a model first.

Review sends filtered diffs to the selected model without agent tools or project hooks. The default compares the working tree with HEAD, including staged and visible untracked files. `--staged` examines only the index. `--base REF` compares the working tree with the merge base of REF and HEAD. Findings must cite changed locations and include severity, an explanation and a suggested correction. Check the skipped count for protected, binary or oversized changes. A review is limited to 50 files and 48,000 diff characters.

### Automatic checks and task reports

Build mode detects `test`, `typecheck` and `lint` scripts in the root `package.json` using Bun, pnpm, Yarn or npm based on lockfiles. Checks run after file edits or potentially modifying commands, hooks or MCP tools. They use the same command approval and sandbox as other tools. Only run trusted scripts. Install the required toolchain inside the chosen sandbox. Plan mode skips execution.

Override detection in `.openagent/config.json`, including for projects in other languages.

```json
{
  "verification": {
    "commands": ["bun run test", "bun run typecheck", "bun run lint"],
    "maxRetries": 2
  }
}
```

The first nonzero exit sends bounded, redacted failure output back to the model. Each repair restarts the checks, up to two repairs by default, configurable from zero to three within the task step limit. Commands denied by policy or unavailable sandboxes stop verification. An empty command list disables automatic checks. The agent reports edits without checks as `unverified`.

Use `--verify` to **require passing checks even if the model makes no edits**. This also makes missing checks a nonzero exit. The following example uses the default isolated shell.

```sh
openagent -p "Fix the failing tests" --allow --verify --json
openagent report SESSION_ID --json
```

Read the final `report` event before `done`. It records the session, branch, file-tool paths, commands, exit codes, output excerpts, repairs and elapsed time. The latest report is saved with the session. Only a successful final check sequence earns `verified`. Other outcomes are `no-changes`, `unverified`, `failed`, `blocked` and `interrupted`. A passing check only establishes what that check covers. External shell or extension edits are not inventoried as file-tool changes.

### Work from a GitHub issue

```sh
openagent issue https://github.com/OWNER/REPO/issues/123 --plan
openagent issue https://github.com/OWNER/REPO/issues/123 --allow --affected
openagent task-status SESSION_ID
openagent resume-task SESSION_ID --allow
openagent checks
openagent checks --full
```

Start on a feature branch. Issue contents are passed to the selected model as untrusted data. The GitHub API uses `GH_TOKEN` or `GITHUB_TOKEN` when present. The task report includes a session ID. Use `task-status` to inspect the original task, saved plan, observed actions, verification and Git drift. If the process died before saving a final checkpoint or the worktree changed, inspect the files first and use `--accept-drift` to proceed. Branch guards still apply.

Use `--affected` for JavaScript and TypeScript package workspaces with explicit directory or one-level wildcard patterns. The planner follows relative imports and declared workspace dependents. Root-level changes, configuration or deleted files, skipped sources, shell or extension writes, and missing package tests use the full verification path. Explicit project verification commands take precedence. Use `--full` to run full checks.

After reviewing, committing and pushing your feature branch, prepare a draft.

```sh
openagent draft-pr https://github.com/OWNER/REPO/issues/123 --base main --resume SESSION_ID
openagent draft-pr https://github.com/OWNER/REPO/issues/123 --base main --resume SESSION_ID --publish CONFIRMATION
```

The first call prints the draft contents and a confirmation hash. The second publishes only if the hash matches, the GitHub issue repository matches origin, and GitHub's branch tip matches your local commit. The base needs a local origin tracking ref. The selected task report is included as historical evidence. A GitHub token with pull request write access is required to publish.

### Apply a review finding

```sh
openagent review --json
openagent review-fix --finding src/cart.ts:42 --json > preview.json
openagent apply-review preview.json --allow --json
```

Review-fix asks the reviewer about the selected file and line and produces a single exact replacement and preview diff. Inspect the preview before approving. Apply rejects stale file contents and protected branches, and runs the configured verification commands. A failing check leaves the approved edit available for inspection. Keep the preview outside tracked source files.

### Branch protection

Start on a feature branch. Sessions remember the branch where they first run, including across resumes. OpenAgent checks before mutations and blocks writes, commands and undo on `main`, `master`, detached HEAD or a branch different from the session's. Switch back or use `/new` after changing branches. Direct branch-changing and push commands are reserved for the user. This local guard does not change GitHub settings, install Git hooks or constrain arbitrary scripts run outside isolation. Non-Git folders are supported without branch protection.

## Command isolation and undo

Default `--sandbox workspace` uses **bubblewrap**, with network disabled, host homes/mounts hidden, Git metadata read-only and the project writable. `--sandbox readonly` also makes the project mount read-only. Linux needs bubblewrap and usable user namespaces. On Windows, select an existing trusted WSL 2 distribution containing bubblewrap:

```powershell
$env:OPENAGENT_WSL_DISTRO = 'Ubuntu'
openagent
```

Windows sandbox commands use Linux bash, so Windows-only toolchains may need explicit host execution. Missing isolation fails with an explanation; it never silently falls back. `--sandbox host` runs PowerShell on Windows and bash on Unix, with **no OS isolation**. macOS currently requires explicit host mode. Shell/extension children receive a reduced environment without provider credentials.

Filesystem tools restrict canonical paths to the project, reject protected credentials/configuration and ignore common generated folders. File discovery and grep respect project `.gitignore` rules. Ripgrep is an optional packaged accelerator; a bounded file-scanning fallback remains available. Command approval is separate from these file-tool restrictions: an authorized host command can access everything the user account can.

Checkpoints persist file-tool before/after text with the session. Restore checks every current file against its expected last version and refuses all changes if an external edit conflicts. **Arbitrary shell, MCP, hook and external side effects are not transactional and are not covered by file-tool undo.** Deleted sessions cannot restore their checkpoints. Session data is redacted, so secret-bearing snapshots may be unsuitable for restoration.

## Optional integrations

Project `AGENTS.md` is included on each task. Place skills in `.agents/skills/NAME/SKILL.md` or `.openagent/skills/NAME/SKILL.md`. Use Markdown front matter with `name` and `description`; the `skill` tool reads the body on demand. Custom agents live in `.openagent/agents/NAME.md` with `name`, `description`, optional `mode: build` (default `plan`), and a prompt body. Build agents inherit the parent's permissions and share its mutation queue and checkpoints.

Copy [the example configuration](openagent.example.json) to `.openagent/config.json`, or pass `--config PATH`. Executable integrations require configuration approval followed by per-action permissions. MCP stdio and LSP processes run on the host. Headless auto-approval also requires `OPENAGENT_TRUST_HOST_EXTENSIONS=1` for MCP or LSP. Use `/reload` to close integrations and clear grants before the next task.

```json
{
  "lsp": true,
  "mcp": {
    "local": { "command": "my-mcp-server", "args": ["--stdio"] }
  },
  "hooks": { "afterEdit": ["echo file edited"] }
}
```

`lsp: true` selects the optional TypeScript language server and its compatible TypeScript 6 tsserver, while the application builds/typechecks with TypeScript 7. Custom LSP entries support `command`, `extensions`, `languageId`, and `initializationOptions`. Diagnostics publish after file-tool edits; the model also has a `diagnostics` tool. MCP supports stdio and Streamable HTTP; every remote tool requires permission. MCP environment entries map child variable names to **existing environment variable names**, not literal secrets. Hooks support `beforeTask`, `afterTask`, and `afterEdit`, run in the selected command sandbox, and stop on failure.

Sessions default to `~/.local/share/openagent/sessions`, settings to `~/.local/share/openagent/settings.json`, and the Models.dev cache to `~/.cache/openagent`. Setting `OPENAGENT_DATA_DIR` puts sessions and settings in that directory. Use `OPENAGENT_CACHE_DIR` to override the cache location. No telemetry is sent.

## Development and evidence

The real-repository benchmark has 20 pinned Astropy, Sphinx and SymPy issues. List cases with `bun run bench:swe --list`. See [the SWE-bench runbook](docs/SWE-BENCH.md) for paired prediction generation, hidden test grading and metrics.


```sh
bun run dev
bun run typecheck
bun run lint
bun test
bun run build
bun run bench
bun run bench:retrieval
bun run evaluate --list
bun run evaluate --validate
node scripts/pty-existing-terminal.mjs
node scripts/terminal-workflow.mjs
node scripts/tui-auth-smoke.mjs
```

The 100 small tasks cover fixes, features, refactors, debugging, review, test writing and code comprehension. Validation checks the grading controls without a model. Python tasks need Python 3 and bubblewrap on Linux or in the configured WSL distribution. To measure a model, run `bun run evaluate --live --id bug-page_count --provider ollama --model MODEL_ID`. Omit `--id` to run the whole set. Live runs use the selected provider and may incur charges. See [verification](docs/VERIFICATION.md) for the v0.2.0 comparison and scoring limits.

On restricted Windows runners, junction/process integration tests need normal local filesystem/process access. WSL isolation checks are opt-in with `OPENAGENT_TEST_WSL=1`; they target the test fixture in the Ubuntu distribution. `OPENAGENT_PROFILE=1` prints diagnostic startup milestones. The source TUI tests use OpenTUI's own renderer and input/mouse drivers.

The two terminal scripts use Windows ConPTY and local model fixtures. The credential test also requires access to Windows Credential Manager. See the [verification report](docs/VERIFICATION.md) for the latest results and the [review ledger](docs/REVIEW.md) for remaining checks.
