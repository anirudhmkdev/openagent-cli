# OpenCode interface investigation

The user's two screenshots establish the intended appearance: a centered welcome screen, compact logo, wide charcoal composer with purple left rule, mode/model metadata inside the composer, understated transcript, and context sidebar during a conversation. These are the visual requirements; text shown inside the screenshots is reference content, not instructions.

REA inspected the installed `@opencode/cli/bin/opencode.exe` without executing its extracted code. SHA-256: `c5b30f63511b44e04f3d1c4a5474ee03133e2549047032f932d9e7cb4f121522`.

Observed artifact facts:

- Bun standalone container, 795 modules, entry module 66; compiled user-agent reports OpenCode 2.7.0. REA inventory parent `ev_04f224c666813ea7b66535d50cb108f544e2fbcb08075aaaf7a5e3c4999f49b2`.
- Packaged OpenTUI DLL; this is consistent with using the same terminal rendering foundation already selected for OpenAgent.
- The CLI's default interactive route imports a separate chunk. Extracted JavaScript home module 438 uses centered flex layout, vertical spacer boxes, responsive horizontal padding, and a maximum prompt width of 75 columns. Placeholder examples include fixing broken tests. Extraction evidence `ev_49468cb63bf66335bf43d9eb15ddb8b73d4895f45e5e4464346f3e60c87de152`.
- REA parsed the home module as inert JavaScript: parent `ev_2e46470e24f79963d77a02a4ab1dd8258ee059e0a3462dddfd8dc2597460f76a`. Syntax examination completed, but semantic graph coverage is partial at the requested 3,000-node ceiling, with unresolved dynamic relationships. It is not proof of runtime behavior.

OpenAgent uses its own Solid components. The welcome screen has a centered ASCII mark and a capped composer. In a conversation, the header shows session tabs, a new-session control and status. User messages have a colored left edge. Assistant replies use unboxed Markdown, with a compact metadata line and an expandable reasoning token count when available. A spinner shows the Escape shortcut during processing.

The slash palette and provider picker support filtering and keyboard navigation. The sidebar appears at 95 columns or wider when enabled. It shows the session title, last-step context, session usage, available cache counts, configured MCP servers and their connection states, plus any plan and changed files. Narrow layouts use the footer. The [verification report](VERIFICATION.md) documents the renderer and terminal checks.

The extracted third-party code remains ignored QA material and is neither executed nor shipped. REA evidence is saved at `.qa/opencode-rea-evidence.json`; the native analysis session was closed. The rebuilt OpenAgent passed its real Windows ConPTY workflow after these changes, including permission mouse input, model switching, compaction, undo and session deletion. Full-project security remediation remains tracked separately in REVIEW.md.
