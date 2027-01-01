# OpenCode audit and OpenAgent parity work

The user expanded the mission to inspect the installed OpenCode CLI with REA and add missing coding-agent features while retaining OpenAgent's new interface and finishing security remediation.

## Evidence boundaries

The installed 2.7.0 executable and its complete stored-module inventory were identified by REA. Focused inert analyses and bounded shipped-code excerpts cover the principal UI/CLI paths. The separate reports are `.qa/opencode-ui-audit.md` (26 comparisons) and `.qa/opencode-core-audit.md` (29 comparisons), with original evidence under `.qa/rea-ui-audit/` and `.qa/rea-core-audit/`. They distinguish observed registrations/handlers from runtime availability. Embedded Claude SDK code was excluded from native OpenCode feature claims.

Installed `--help` now succeeds using a fresh QA-only profile; `.qa/opencode-runtime/help.json` records the actual command inventory. REA's process capture explicitly does not support native Windows descendant cleanup; the existing ConPTY harness is the runtime fallback. No model task or sign-in is submitted to OpenCode during UI observation. Static audit is not exhaustive runtime certification.

## Implementation order

1. Finish all security/recovery findings and their failure-sequence regressions. Preserve strict Plan, project identity, secret handling and independent host-extension trust.
2. Add safe local session workflows: latest continuation, rename, fork without inherited grants/checkpoints, redacted versioned export, strict bounded local import without restore authority, conflict-safe redo and local history search.
3. Add local UI controls: transcript search/navigation/copy, bounded collapsible tool output, prompt history/stash/queue, richer completion, context/cache usage, model recents/favorites and supported generation settings. Keep the dark/purple welcome/composer direction.
4. Add bounded instruction hierarchy, explicit trusted global skills, local prompt templates, integration status and explicit reload. Executable extensions remain opt-in and reviewed.
5. Verify the expanded application through source tests, clean install, real terminal scenarios, actual TypeScript/MCP/WSL processes and measured speed. Record provider/account/platform requirements precisely.

Cloud services, remote pairing/machines, scheduling, plugin installation ecosystems, browser/media generation, and generic code-evaluation environments require their own trust, credential and lifecycle boundaries; a static command registration does not make them safe to copy automatically. No hidden-reasoning display, credential export, Claude subscription login, client impersonation or bypass of another product's free-tier/account restrictions will be added. Any remaining product-scope gaps will remain explicit in the final comparison rather than being represented by stub commands.

## Current UI parity status

The retained REA comparison in `.qa/opencode-ui-audit.md` covers 26 features of the installed OpenCode 2.7.0 Windows executable. It records the evidence IDs, analysis coverage and runtime limits. The January 1 changes used the earlier audit and the demonstrated terminal interactions.

Since that comparison, OpenAgent has local session search/fork/rename/export/import, transcript find/timeline/copy, prompt history and large-paste placeholders, a bounded in-memory FIFO prompt queue with cancellation and an ephemeral prompt stash/restore, grouped tool output and compaction folding, persisted themes/settings, model favorites/recents, and context/cache usage. This pass also made Ctrl+C copy an active TUI selection before interrupting, and aligned tool-group instructions with the actual click/Ctrl+E controls.

The January 1 update adds session tabs with resume, close and new-session controls, searchable command and provider pickers, saved credential management, and an expandable MCP section. Reply metadata persists with the generating model. The footer and sidebar distinguish last-step context from cumulative session usage. See the [verification report](VERIFICATION.md) for restart and layout coverage.

Remaining interaction gaps include unread indicators, persistent prompt stashes, queue editing, external-editor composition, media attachments, richer mentions and range references, configurable key bindings, model variants and background-task controls. Cloud and remote workflows, scheduling and the plugin ecosystem remain outside this comparison.

## Recorded UI walkthrough findings before the January 1 update

The 11-second OpenAgent recording shows the user sending `hi` with the model label at `openai/select a model`. The resulting `No API key for openai` error was expected because the test omitted key entry. The initial connect hint disappeared when the conversation started.

The 24.8-second OpenCode recording shows session tabs, model and provider details near the composer, and MCP status. The earlier OpenAgent recording lacked the session tab strip and gave integration health less prominence.

The missing-key message now opens `/connect` when clicked. The separate restart test used a synthetic key and a local provider fixture.
