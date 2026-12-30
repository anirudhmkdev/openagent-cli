# Execution ledger — plan: docs/superpowers/plans/2026-12-30-openagent.md

- Initial state: empty directory, no Git repository, Bun 1.4.4 installed.
- Ruling: native execution with independent final reviewer — tightly coupled core contracts — costs delayed external review.
- Ruling: user preapproved design/plan and routine implementation decisions — explicit mission instruction — no signoff pause.
- Ruling: preserve this workspace and create project here — user named project root, no existing source — no worktree relocation.
- Task 1 implemented; HTTP fixture read/edit/command/verify and native terminal /plan exercised; 8/8 initial tests passed. Commit 5c85968.
- Task 2 implemented; catalogue fetched (330 providers), provider metadata/retry/device exchange protocol tests passed. Native Windows Credential Manager synthetic write/read/delete passed. No provider credentials present; Ollama and LM Studio unavailable. Live model calls and account sign-in remain blocked by user credentials/authorization.
- Ruling: Solid 1.9.21 is used as the latest version within OpenTUI's declared ^1.9.12 peer range — latest Solid 2 is incompatible — upgrading bindings later requires a coordinated change.
- Ruling: OAuth flows require an explicitly authorized client ID rather than silently reusing another app's identity — keeps client ownership explicit — user must provide authorized registration and consent.
- Pre-flight: task 2 consumes task 1 Agent.model/session; task 3 consumes Workspace.changes/Policy/SessionStore; task 4 consumes Agent events and UI callbacks. Signatures agree.
- Task 3 implemented and committed as 3951286: checkpoint/session/context/integration/sandbox checks passed before task 4.
- Task 4 implementation complete: typecheck, lint, build and 45 tests / 134 assertions passed, including real WSL isolation. Installed task, named command dotenv-isolation regression and real ConPTY workflow passed. Final independent review is pending; evidence is in docs/VERIFICATION.md.
- Ruling: keep the final reviewer outside the task-4 implementation completion gate — the executing-plans workflow requires a committed whole-branch package — findings still gate the final delivery.
- Ruling: omit GitLab's optional adapter from the default install — its required legacy Zod version has a high advisory — out-of-box catalogue coverage has this explicit exception until upstream fixes it.
- Ruling: pin patched parse5 8.1.1 and use TypeScript 6 only for optional tsserver compatibility — tested with the current OpenTUI compiler and TypeScript language server — upstream API changes could require coordinated updates.
- Ruling: load the Solid source compiler only for source development/tests and disable project dotenv in the named launcher — measured startup and trusted initial configuration — direct Bun invocation must use the documented --no-env-file flag.
- Ruling: command isolation requires Linux bubblewrap or explicit Windows WSL 2; macOS uses explicit host mode — no silent fallback — users without that backend cannot use isolated commands yet.
- Ruling: checkpoint undo covers file-tool edits, with conflict checks — arbitrary shell/MCP/hook side effects cannot be made transactional by text snapshots — those side effects require external recovery.
- Ruling: retain this local branch at finish rather than merge/push/publish — the mission authorizes implementation and preapproves routine decisions, not an external release — integration remains with the user.
