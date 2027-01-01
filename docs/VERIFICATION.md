# OpenAgent verification

**Development build.** The independent review covered `86ac8d6`. See the [review ledger](REVIEW.md) for fixes and remaining checks. A follow-up independent review is pending.

## January 1, 2027 · `7d24dbd`

The latest checks used Windows, Bun 1.5.0, Node 26.13.0 and Ubuntu WSL 2. The terminal tests launched the built CLI in Windows ConPTY and used local HTTP fixtures for model responses.

| Check | Result |
| --- | --- |
| `bun run typecheck` and `bun run lint` | Passed. Biome checked 56 files. |
| `bun run build` | Passed with 84 build artifacts. |
| `bun test` on Windows | 103 passed, 2 skipped, 0 failed. The run covered 11 files and 450 assertions. |
| Instruction symlink regression | Passed separately in Ubuntu WSL using the Linux Bun runtime. The test skips on Windows. |
| `OPENAGENT_TEST_WSL=1` with `bun test tests/sandbox.test.ts` | Both tests passed, including the opt-in WSL 2 bubblewrap test. |
| `node scripts/tui-auth-smoke.mjs` | Passed. A fresh process authenticated with the saved synthetic key, then removed it. |
| `node scripts/terminal-workflow.mjs` | Passed. Eight model calls, two permission prompts, mouse approval, file mentions, a user question, model switches, compaction, undo, session resume and deletion. |

All 105 distinct tests passed across the Windows and WSL runs. On the restricted Windows runner, the credential store, junctions, symlinks, process trees and language server required normal local OS access.

### Credential restart

The baseline run confirmed that Windows Credential Manager retained the key after exit. A fresh interactive launch selected OpenAI instead of the connected fixture provider. OpenAgent now records provider IDs in settings and looks up saved credentials on launch.

The [restart test](../scripts/tui-auth-smoke.mjs) filters the provider picker, pastes a synthetic key into the masked prompt, and checks the OS store. It exits with `/exit` and starts a second CLI process in the same isolated data directory, without a provider override or `OPENAGENT_API_KEY`. The loopback server accepts the request only when the bearer token matches. The test checks the returned model ID, scans terminal output and saved files for the key, removes the credential in the picker, and verifies deletion in the OS store. Local results are in `.qa/tui-auth-verification.json`.

### Terminal and session coverage

The [renderer tests](../tests/ui.test.tsx) cover resizing from narrow to wide layouts, search and navigation through 130 provider options, session controls, masked input, collapsed reasoning indicators, and Escape interruption. A resumed conversation displays the original model alongside a different current selection. The test uses 1,000 tokens for the latest step against a 4,000-token limit, with larger cumulative session totals and separate cache counts. It also exercises the expandable MCP sidebar with supplied connection states. Separate integration tests run real MCP SDK servers over stdio and Streamable HTTP.

The [terminal workflow](../scripts/terminal-workflow.mjs) records its results in `.qa/terminal-workflow.json`. Both terminal scripts use the built checkout. Live provider inference, account sign-in, a new consumer package audit, and fresh performance measurements remain outside this run.

## December 30, 2026 · earlier verification

The earlier build passed type checking, lint, and 45 tests with 134 assertions across eight files. That run included WSL isolation. Its dependency audit reported zero vulnerabilities across 386 checked packages.

Actual subprocess and terminal coverage:

- A controlled streaming HTTP endpoint drives the installed agent through read, edit, PowerShell, verification, TypeScript error creation/diagnosis/repair, MCP, a child agent, repository mapping, todos and session resume. This verifies the orchestration and tools, not the judgment of a real language model.
- A real Windows ConPTY runs the native OpenTUI app: streaming, tool output, native diffs, multiline/pasted input, keyboard and mouse permissions, questions, file mentions, provider/model selection, compaction, checkpoints/undo, new/resumed/deleted sessions and slash commands. Renderer tests cover narrow layouts and resizing; a separate streaming benchmark checks typing and scrolling.
- The actual TypeScript language server produces diagnostics after edits, including diagnostics returned to the next model request. Real MCP SDK servers exercise stdio and Streamable HTTP. Hooks execute after approval.
- Ubuntu WSL 2 and bubblewrap enforce writable/read-only project mounts, hidden host paths, masked project credentials and disabled network. Linux-native startup, macOS and other Windows/terminal combinations are untested. Host mode explicitly has no OS isolation.
- Windows Credential Manager stores, retrieves and deletes synthetic credentials; a terminal test verifies hidden API-key entry and logout cleanup. No synthetic credential is an actual provider key.
- Tests cover traversal, protected paths/symlink targets, Windows path edge cases, ignored files, terminal control/secret redaction, denial, interrupted commands/prompts/preparation, concurrent reads, serialized mutations, checkpoint conflicts and project-bound sessions.

Evidence is retained locally under ignored `.qa/`: `full-tests.log`, `install-verification.json`, `terminal-workflow.json` and its terminal capture, `auth-verification.json`, `provider-audit.json`, `dependency-audit.log`, and benchmark JSON. Reproduction scripts live in `scripts/` and test cases in `tests/`.

## Provider coverage and missing input

Catalogue and adapter counts below come from the December 30 snapshot. The January 1 restart test used a local compatible endpoint.

| Coverage | Observed result |
| --- | --- |
| Real calls to paid/cloud LLM providers | **None**; no usable provider credentials were present |
| Real ChatGPT or GitHub Copilot sign-in | **None**; authorized application registrations and user consent were unavailable |
| Ollama / LM Studio real inference | **None**; neither local server was running |
| Public Models.dev catalogue | Fetched successfully: 330 providers and 10,692 text model entries in the observed snapshot |
| SDK availability | 26 of the catalogue's 27 distinct adapter packages load a factory; constructor loading does not prove provider compatibility |
| Streaming/retry/auth protocols | Local controlled HTTP tests exercise compatible chat completions, HTTP 429 retry, GitHub device authorization and ChatGPT code exchange/refresh storage contracts |
| Local discovery | Fixture responses following the official Ollama and LM Studio APIs verify installed-model discovery and actual advertised context/tool metadata |

Every named cloud provider, including OpenAI, Anthropic API, Google, Azure, Bedrock, Vertex, OpenRouter and GitHub Copilot, remains untested with real inference. Additional provider authentication, billing, entitlement, deployment settings and adapter-specific behavior may need corrections discovered by live validation. Switching models preserves normalized conversation history; cross-provider acceptance of every historical tool payload is not universally certified.

To finish real validation, provide at least one API key through secure `openagent login PROVIDER` or a provider environment variable. ChatGPT needs `OPENAGENT_CHATGPT_CLIENT_ID` for an authorized device-flow registration and an entitled account approving its code; Copilot needs `OPENAGENT_GITHUB_CLIENT_ID` plus an authorized/entitled GitHub application/account (or an authorized `COPILOT_GITHUB_TOKEN`). Merely supplying an arbitrary OAuth app does not guarantee access to those services. Run a tool-capable model locally to validate Ollama/LM Studio. Do not paste secrets into repository files or chat logs.

GitLab's `gitlab-ai-provider` is deliberately omitted from the default optional dependencies: its current version requires a vulnerable Zod 3 release. Installing it separately enables the generic loader but accepts that upstream risk. This is a documented exception to out-of-box catalogue coverage. Patched parse5 8.1.1 is pinned for the source compiler; build and TUI checks pass with it.

## Measured speed · December 30, 2026

Measurements are from this machine, not universal guarantees. No benchmark includes a remote model's latency. Startup measures the built app launched inside an already-running Windows ConPTY shell; it does not include creating a new terminal window. Request overhead uses a preconfigured local compatible endpoint; cold catalogue refresh, vault interaction, OAuth and configured integration startup are separate work.

| Measurement | Observed result |
| --- | --- |
| Ready for typing, five real-terminal launches | 174.4–206.2 ms; median **189.7 ms** |
| Real terminal key to painted character | Median **15.9 ms** |
| Agent's own model-step preparation | Median **1.89 ms** |
| Task start to local HTTP server | Median **3.39 ms**, first call 23.71 ms |
| Cold inventory, 10,000 files | **30.4 ms** |
| Warm filename/glob search, 10,000 files | Median **0.32 ms** |
| Cold content grep, 10,000 files | **2,341.4 ms**; this does not meet an instant content-search interpretation |
| Renderer typing while 100 stream updates and scrolling occur | Median **18.1 ms**, p95 **33.9 ms**, maximum 50.0 ms; input preserved |

Independent read-only tools pass a barrier-based concurrency test. Mutations, commands and build-mode children share one queue. Optional integrations/adapters are imported and started on demand; unconfigured integrations start no servers.

## Deliberate scope and limits

- The feature branch `feat/opencode-parity-gaps` contains the January 1 implementation and verification updates.
- The December build used Solid 1.9.21, TypeScript 6.0.3 for optional server compatibility, and TypeScript 7.1.2 for app checks.
- OAuth client ownership stays explicit; the application does not impersonate another product's registration. Real subscription compatibility remains unproven until authorized account testing.
- Built startup avoids the source JSX compiler preload, and the named launcher disables project `.env` loading so an untrusted working directory cannot supply initial provider configuration. Direct Bun invocation must retain `--no-env-file` as shown in the README.
- File-tool undo is conflict-checked text restoration. Arbitrary shell, MCP, hooks, network and external side effects are not reversible; secrets redacted from saved snapshots cannot be reconstructed. An authorized host command has the user's full OS access.
- macOS has explicit host execution only; Windows isolation requires an explicitly selected WSL 2 distribution with bubblewrap. Missing isolation fails closed.
- The context display uses the latest step's SDK input and output counts when available. It labels the text-length fallback as an estimate. Session totals include previous steps. Dollar estimates use advertised input/output rates and omit provider-specific discounts or billing rules.

## Earlier package verification

The December 30 build produced 72 artifacts. Its 79-file, 1.45 MB tarball installed in an isolated consumer project. The Windows `openagent.exe` launcher ignored a project `.env` and reached only the configured local endpoint. The installed task and ConPTY workflow passed. These package results apply to the earlier build.
