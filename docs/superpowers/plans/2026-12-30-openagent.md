# OpenAgent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the OpenAgent CLI and OpenTUI coding agent specified in the mission.

**Architecture:** Event-driven core shared by TUI/headless; lazy provider and optional integration modules. Canonical filesystem boundary, explicit approvals and persistent project-bound sessions.

**Tech Stack:** TypeScript, Bun, OpenTUI Solid, AI SDK, Zod, Models.dev.

**Spec:** docs/superpowers/specs/2026-12-30-openagent-design.md

## Global Constraints
- Follow mission priority gates; latest stable registry versions and current official documentation.
- Never persist or log credentials; use Bun.secrets or ephemeral environment values.
- Plan mode denies mutations and shell execution; headless permissions fail closed.
- Do not describe a shell as sandboxed without an enforcing OS backend.
- Never label simulated provider tests as real model calls.

## Review Focus
- Traversal, symlinks, secret files and malicious instruction text must not escape tool policy.
- Abort and denied permissions must stop tools without corrupting conversation history.
- Resume/rollback must respect project identity and external file changes.
- Provider/network failures must surface clearly without replaying completed mutations.
- Narrow terminals, large output, streaming and pasted text must keep controls usable.

### Task 1: Core agent and tools
Files: package.json, tsconfig.json, bunfig.toml, src/core/{events,policy,workspace,tools,agent,session}.ts, src/cli.ts, src/ui/app.tsx, tests/core.test.ts, tests/agent.test.ts.
Interfaces: Agent.run(task), Agent.abort(), event subscription; Workspace root-bound I/O; Policy.authorize(action); Session messages and usage.
- [ ] Write tests for read/edit/verify loop, denied/always permission, plan mode, traversal/symlink/secret exclusion, cancellation and parallel reads.
- [ ] Run tests and observe missing implementation failures.
- [ ] Implement tools and AI SDK stream loop, basic headless and Solid terminal, preserving live call/results.
- [ ] Run core tests, typecheck and actual protocol end-to-end fixture before next task.

### Task 2: Providers and credentials
Files: src/providers/{catalogue,registry,credentials,auth}.ts, tests/providers.test.ts.
Interfaces: resolveModel(selection), Catalogue.refresh/list, Credentials.get/set/delete.
- [ ] Test metadata parsing/cache/offline state, compatible endpoint calls, retries, credential redaction, model switching and auth token lifecycle.
- [ ] Observe failures; implement lazy native SDK factories and compatible routing, OS credential store, documented sign-in flows.
- [ ] Run real calls only when a configured credential or local server is available; record exact coverage.

### Task 3: Power features
Files: src/integrations/{mcp,lsp,extensions,sandbox}.ts, src/core/{checkpoints,context}.ts, tests/power.test.ts.
Interfaces: lazy integration lifecycle, checkpoint restore with conflict detection, project map, compaction, session CRUD.
- [ ] Test rollback conflicts, project isolation, instructions, trusted hook execution, diagnostics and MCP lifecycle.
- [ ] Observe failures; implement optional integrations, sandbox levels, child agents, sessions and context accounting.
- [ ] Verify enabled integrations with local protocol processes and real subprocesses; report missing platform backends.

### Task 4: Polished UI, installation and final verification
Files: src/ui/app.tsx, scripts/{build,benchmark}.ts, tests/ui.test.tsx, README.md, docs/VERIFICATION.md.
- [ ] Test palette, models/sessions, multiline input, authorization, mentions, resize and scrolling.
- [ ] Observe failures, implement finished interaction and responsive layout.
- [ ] Build, typecheck, lint, full tests, clean artifact install and PTY run.
- [ ] Benchmark readiness <300ms, own overhead <50ms, 10,000-file searches, streaming render responsiveness; retain measured results.
- [ ] Request independent whole-project review, fix important findings, rerun affected checks and record gaps.
