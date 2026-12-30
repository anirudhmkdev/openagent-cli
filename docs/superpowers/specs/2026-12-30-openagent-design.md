# OpenAgent design

The user approved autonomous design and execution on 2026-12-30. This is a new project in an empty workspace, separate from any older OpenAgent checkout.

## Intent
Build a Bun/TypeScript terminal coding agent using OpenTUI Solid and Vercel AI SDK. Deliver the user's complete mission in priority order, and report evidence honestly. No public release or paid calls without supplied credentials. Never label simulated provider tests as real model calls.

## Approaches
1. Adapt an existing CLI: faster initial surface, but inherits its architecture and dependency constraints.
2. Fresh small core and optional adapters (selected): explicit control of permissions, streaming, persistence and startup cost.
3. Monolithic TUI agent: simple first demo, difficult to test and reuse headlessly.

## Architecture
An event-driven agent loop owns serial conversation steps and parallel independent read tools. Both TUI and headless interfaces consume identical events and authorization. Project-bound sessions store normalized AI SDK messages and checkpoints. Tool access uses canonical paths, secret exclusions, explicit write authorization, and command sandbox enforcement. Plan mode denies mutations and shell execution. Headless permissions fail closed unless explicitly granted.

Native provider factories load lazily from Models.dev npm metadata; unsupported SDK protocols produce actionable errors. OpenAI-compatible endpoints, Ollama and LM Studio share a configurable adapter. API keys and OAuth tokens use Bun.secrets; environment keys remain ephemeral. Model metadata is cached with refresh and stale status. Authentication uses documented device/browser flows only; no Claude subscription login.

The Solid TUI has a project/branch header, scrollable transcript, plan/files/context sidebar, multiline composer, and mode/model/key status. Modal overlays handle authorization, questions, palette, models and sessions. Narrow layouts hide the sidebar. Escape aborts work; Ctrl+C exits or interrupts. Stream updates are batched to avoid excessive redraw.

## Priority gates
1. Agent loop, built-in tools, modes, permissions, cancellation, terminal and headless entrypoints, protocol end-to-end test.
2. Provider catalogue, secure credentials, switching, retries, auth, metadata and pricing tests.
3. Sandboxes, reversible edits, project map, diagnostics, MCP, skills, agents, hooks, instructions, sessions, compaction, usage.
4. UI interaction, installation, performance measurements, regression tests and final report.

## Verification
Use Bun tests against real temporary files and subprocesses, local HTTP protocol fixtures where credentials are absent, and OpenTUI's test renderer for interaction/resize. Run the actual TUI in a PTY. Exercise installed artifacts from an independent fixture. Record startup, pre-request overhead, 10,000-file search, render latency and live provider coverage. Report any unavailable OS sandbox, credentials, OAuth entitlement or terminal interaction plainly.

## Constraints and decisions
- Latest stable packages come from current registry metadata; official docs and installed declarations govern APIs.
- Optional integrations must load only when configured.
- Mutations are sequential; independent read-only tools may run concurrently.
- Checkpoints refuse rollback over later external changes.
- A shell is never described as sandboxed unless an OS isolation backend actually enforces the boundary.
- No fake or disabled controls masquerading as features.
- Native execution selected because core interfaces and UI are tightly coupled. Fresh independent review at the end.
