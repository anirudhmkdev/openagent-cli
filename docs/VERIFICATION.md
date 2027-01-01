# OpenAgent verification

## Version 0.3.0

### Local release checks

All 71 tests across 12 files passed with 292 assertions on Windows using Bun 1.5.0, Node 26.15.0 and Ubuntu WSL 2 with bubblewrap. Biome, type checking and the 90-artifact build passed. The suite exercises compiler-backed references and re-exports, index invalidation, context limits, memory approval and staleness, debugging through a failing regression test, repeated failures, change selection and review location validation. The controlled HTTP fixtures make the orchestration reproducible.

The ConPTY script drives a real Windows terminal including `/context` and `/impact`. A run under CPU load timed out after session deletion. The script now claims each asynchronous stage before reading files so duplicate terminal frames cannot replay commands. Three consecutive reruns passed.

Run `bun run lint`, `bun run typecheck`, `bun run build`, `bun test` and `node scripts/terminal-workflow.mjs`. Set `OPENAGENT_TEST_WSL=1` for the Windows sandbox test and `OPENAGENT_WSL_DISTRO=Ubuntu` for the benchmark sandbox. Only use a trusted distribution.

### Retrieval and task evaluation

On this source tree, `bun run bench:retrieval` found the labeled implementation in first place on 7 of 10 queries and within the first two on all 10. The label script is excluded from results. The local ranking uses identifiers, vocabulary groups, document frequency and import relationships. These are development queries used during tuning. They do not measure performance on unseen repositories.

`bun run evaluate --validate` accepted the reference and rejected the negative control on each of 100 small exercises. The suite has 25 fixes, 20 features, 15 refactors, 15 debugging tasks, 10 reviews, 10 test-writing tasks and 5 comprehension questions. Some categories reuse behavior contracts with different deliverables. This validates the grading harness. A complete live model run was not performed.

Python behavior tests execute in a separate read-only sandbox with expected values in the parent process. The live agent gets one example for fixes, features and debugging, with additional checks withheld. Refactors must share the same implementation across two callers. Tests must pass on the original and fail on a mutation. Review scoring checks changed-line localization and a task-specific keyword pattern, which can miss valid explanations or accept shallow ones. Comprehension requires an exact relative path. The runner records wall time, reported tokens, estimated cost when priced, requests for human input, denied actions and repairs. It never supplies a human answer.

For a paired comparison, extract the historical sources without switching branches. The benchmark loads the historical agent with the current harness, dependencies and provider adapter. These commands use PowerShell in a clean checkout with a running local compatible server.

```powershell
New-Item -ItemType Directory -Force .qa
git archive --format=zip --output=.qa/baseline.zip 6a9d29ddf23b779c6beaf2f3818e97a1b39061e5 src
Expand-Archive .qa/baseline.zip .qa/baseline-0.2.0
$env:OPENAGENT_WSL_DISTRO = 'Ubuntu'
$modelArgs = @('--provider', 'compatible', '--model', 'qwen3', '--base-url', 'http://127.0.0.1:8080/v1')
bun run evaluate --live --id bug-page_count --baseline @modelArgs
bun run evaluate --live --id bug-page_count @modelArgs
```

Replace the ID with `understanding-revenue` for the second sample. Use `--category` or `--limit` to select other cases. A nonzero exit indicates a failure. Model weights and a server are separate prerequisites.

### Live evidence

The local Qwen3-0.6B Q8_0 model ran through llama.cpp b13880 with reasoning disabled and temperature zero. In the paired sample, both versions failed the pagination example after one repair. For revenue lookup v0.2.0 invented a C# filename. The initial v0.3.0 run found `services/revenue.ts` but returned JSON, failing the exact-format rule.

| Paired sample | v0.2.0 elapsed / tokens | Initial v0.3.0 elapsed / tokens |
| --- | --- | --- |
| Pagination | 94.0 s / 7,165 | 117.6 s / 5,692 |
| Revenue lookup | 27.2 s / 1,520 | 29.2 s / 1,833 |

After separating source excerpts from response instructions, the final v0.3.0 rerun again scored 0/2. Pagination failed verification (127.6 s, 5,730 tokens). The correct revenue path appeared in a sentence instead of the required path-only reply (37.7 s, 1,875 tokens). Other local tests ran concurrently during the rerun, so the timings are indicative only.

Neither sample needed human input. Local inference was unpriced. A separate live `debug` smoke test began with an actual failing WSL check, asked the model to write the specified value to a disposable file and passed the same check after the edit. This verifies the tool loop for a simple instructed repair. These runs cannot establish general coding accuracy or a release-wide improvement. No cloud account or paid provider was used.

## Version 0.2.0

The Windows release checks use Bun 1.5.0, Node 26.15.0 and Ubuntu WSL 2. Live inference was exercised locally with Qwen3-0.6B Q8_0 and llama.cpp b13880 through the OpenAI-compatible adapter. The provider probe required a structured tool call with a validated argument and a streamed reply containing a fresh random code. A separate strict task in a disposable sample project initially returned without creating the requested file. The shell check failed, the model used the write tool after receiving that error, and the repeated WSL check passed. This is one small end-to-end example. It does not establish performance on general coding tasks or compatibility with cloud accounts.

All 57 tests across 10 files passed with 210 assertions, including the optional WSL isolation test. Type checking, Biome and the 76-artifact build passed. Automated tests use controlled HTTP responses for repeatable failures, permission denials, cancellation, repair limits and report assertions. The CLI integration test executes actual shell commands and verifies persisted settings, memory and report retrieval. Branch tests use disposable repositories. The Windows ConPTY workflow also exercises the memory and report commands.

To reproduce, run `bun run typecheck`, `bun run lint`, `bun run build` and `bun test`. On Windows set `OPENAGENT_TEST_WSL=1` for the Ubuntu bubblewrap test. Run `node scripts/terminal-workflow.mjs` after building. To check a running model separately use `openagent doctor --live --provider compatible --base-url http://127.0.0.1:8080/v1 --model MODEL_ID`. No cloud API key or live OAuth sign-in was used for this release.

## Historical 0.1.0 evidence

The remainder records the earlier baseline. Its provider coverage, counts, branch references and performance measurements apply to that version only.

Verified locally on Windows with Bun 1.5.0, Node 26.13.0 and Ubuntu WSL 2 on 2026-12-30. This report distinguishes actual processes and terminal interactions from controlled model-protocol fixtures. No real LLM provider call or account sign-in has been completed.

## Checks

The current source passes TypeScript 7.1.2 type checking, Biome 2.6.12 lint, and 45 tests / 134 assertions across eight files. The full run includes `OPENAGENT_TEST_WSL=1`. Dependency audit reports no vulnerabilities in 386 checked packages. Build, packaged installation and final-review status are updated below as those gates finish.

Actual subprocess and terminal coverage:

- A controlled streaming HTTP endpoint drives the installed agent through read, edit, PowerShell, verification, TypeScript error creation/diagnosis/repair, MCP, a child agent, repository mapping, todos and session resume. This verifies the orchestration and tools, not the judgment of a real language model.
- A real Windows ConPTY runs the native OpenTUI app: streaming, tool output, native diffs, multiline/pasted input, keyboard and mouse permissions, questions, file mentions, provider/model selection, compaction, checkpoints/undo, new/resumed/deleted sessions and slash commands. Renderer tests cover narrow layouts and resizing; a separate streaming benchmark checks typing and scrolling.
- The actual TypeScript language server produces diagnostics after edits, including diagnostics returned to the next model request. Real MCP SDK servers exercise stdio and Streamable HTTP. Hooks execute after approval.
- Ubuntu WSL 2 and bubblewrap enforce writable/read-only project mounts, hidden host paths, masked project credentials and disabled network. Linux-native startup, macOS and other Windows/terminal combinations are untested. Host mode explicitly has no OS isolation.
- Windows Credential Manager stores, retrieves and deletes synthetic credentials; a terminal test verifies hidden API-key entry and logout cleanup. No synthetic credential is an actual provider key.
- Tests cover traversal, protected paths/symlink targets, Windows path edge cases, ignored files, terminal control/secret redaction, denial, interrupted commands/prompts/preparation, concurrent reads, serialized mutations, checkpoint conflicts and project-bound sessions.

Evidence is retained locally under ignored `.qa/`: `full-tests.log`, `install-verification.json`, `terminal-workflow.json` and its terminal capture, `auth-verification.json`, `provider-audit.json`, `dependency-audit.log`, and benchmark JSON. Reproduction scripts live in `scripts/` and test cases in `tests/`.

## Provider coverage and missing input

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

## Measured speed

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

- A normal local `feat/openagent` branch in the user-selected empty workspace is used. Nothing has been published, pushed, globally installed or merged elsewhere.
- User preapproval replaces design/plan sign-off pauses. Implementation uses the Superpowers inline workflow and one independent final reviewer.
- Solid 1.9.21 is the newest compatible OpenTUI peer, instead of incompatible Solid 2. TypeScript 6.0.3 is an optional server compatibility dependency; the app checker is TypeScript 7.1.2.
- OAuth client ownership stays explicit; the application does not impersonate another product's registration. Real subscription compatibility remains unproven until authorized account testing.
- Built startup avoids the source JSX compiler preload, and the named launcher disables project `.env` loading so an untrusted working directory cannot supply initial provider configuration. Direct Bun invocation must retain `--no-env-file` as shown in the README.
- File-tool undo is conflict-checked text restoration. Arbitrary shell, MCP, hooks, network and external side effects are not reversible; secrets redacted from saved snapshots cannot be reconstructed. An authorized host command has the user's full OS access.
- macOS has explicit host execution only; Windows isolation requires an explicitly selected WSL 2 distribution with bubblewrap. Missing isolation fails closed.
- Context use is a text-length estimate; usage comes from SDK responses. Dollar totals use advertised input/output rates and omit provider-specific discounts or billing rules. Unknown rates remain unpriced.

## Final gates

Source checks and full 45-test suite passed. Build produced 72 artifacts. The 79-file, 1.45 MB tarball installed in an isolated consumer project. Its actual Windows `openagent.exe` command successfully ignored an adversarial project `.env` and reached only the configured local endpoint. The refreshed installed full task and real ConPTY workflow passed. The independent whole-project review is pending. Production certification and real provider/account coverage are not claimed.
