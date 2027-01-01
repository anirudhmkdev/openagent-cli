# Independent review and remediation

The independent Superpowers reviewer examined `cbba842..86ac8d6` and recommended holding the merge. The findings below record the original review and the remediation verified through `7d24dbd` on January 1, 2027. The [verification report](VERIFICATION.md) lists the checks. The maintainer authorized integration into `main` with a follow-up independent review pending.

Critical findings:

1. **Instruction files.** Root instructions use bounded workspace reads. Extensions check canonical destinations. The Linux symlink test passed for outside and protected instruction targets.
2. **Host MCP and LSP trust.** Headless auto-approval requires `OPENAGENT_TRUST_HOST_EXTENSIONS=1`. Interactive configuration previews identify host execution, sandbox scope and environment mappings. The terminal workflow exercised mouse approval.
3. **Credential routing.** Provider overrides drop inherited endpoints and adapters. A regression test verified that resuming with another provider keeps its key away from the previous endpoint. A separate Windows restart test verified saved-key authentication against a loopback fixture.
4. **Session grants.** New, resumed and deleted sessions clear grants and close integrations. Write grants include full inputs. The terminal workflow exercised those session transitions. A dedicated grant-isolation check across every transition remains pending.
5. **Approval previews.** Long previews support paging, with denial selected by default. Tests reached the full action and verified Enter defaults to denial.
6. **Interrupted mutations.** Tests cover patch cancellation between files, draining pending mutations, recovery records for completed side effects, and closing the language server on diagnostic cancellation.
7. **Rollback continuity.** Tests cover external edits, redacted and malformed saved snapshots, and create/delete pairs. Undo and redo check for conflicts before restoring files.
8. **Sandbox masking.** The opt-in Ubuntu WSL 2 test checked nested protected files, writable and read-only mounts, hidden host paths and disabled network access.

Important findings:

1. **Plan and configuration changes.** Plan skips executable project configuration and hooks and blocks restore. Tests cover closing integrations, detaching hooks and loading trusted configuration when returning to Build.
2. **Incomplete responses.** Controlled tests verified failure reporting for incomplete model and compaction responses with history retained.
3. **Provider metadata.** Tests covered model-specific adapter, endpoint and protocol selection, including advertised credential variables. The earlier factory audit covered provider-level packages.
4. **ChatGPT model selection.** The picker accepts a manual account model ID. Local tests exercised the streaming Responses protocol and compaction. Live account entitlement and sign-in remain unverified.
5. **Stream redaction.** Tests covered split credentials across streamed text and tool completion boundaries.
6. **Text edits.** Tests covered literal replacements, output bounds and refusal of invalid UTF-8. The implementation preserves file modes.
7. **Adapter loading.** Tests covered relative specifiers, untrusted project adapters and installed-adapter errors. Project fallback requires `OPENAGENT_TRUST_PROJECT_ADAPTERS=1`.
8. **Project identity.** Session loading requires a canonical project identity. A retargeted Windows junction failed the resume check as expected.
9. **Validation and finalization.** Tests verified that failures after completed edits surface the completed change and report the failure.
10. **Compaction.** Tests covered repeated compaction of a growing task, bounded summarizer input and complete tool groups.
11. **Consumer package.** The source compiler moved to development dependencies. A fresh consumer install and audit for the January 1 build remain pending.
12. **Benchmark.** The revised Page Up driver checks exact composer contents. The overlapping benchmark recorded 27.2 ms median, 33.7 ms p95 and 81.7 ms maximum. A dedicated viewport assertion and fresh timing run remain pending.
13. **Terminal input and previews.** Tests cover long permission previews, quoted filenames, delayed completions and narrow layouts. Further checks for oversized tool inputs and very short terminals remain pending.

The branch reports stale catalogue refreshes and labels unpriced usage. Windows sandbox commands run in WSL bash. Explicit host mode uses PowerShell on Windows.

Remaining verification includes a second independent review, a fresh package audit, live provider accounts and additional platform coverage. File-tool undo covers recorded text edits. Shell, MCP, hook and external side effects require separate recovery.
