import { BranchGuard, currentBranch } from "../core/branch";
import type { Emit } from "../core/events";
import { Policy } from "../core/policy";
import { hostCommand } from "../core/tools";
import { discoverChecks, hostVerificationCommand, runChecks, type TaskReport } from "../core/verification";
import type { Workspace } from "../core/workspace";
import { readConfig } from "../integrations/runtime";
import { CommandSandbox, type SandboxLevel } from "../integrations/sandbox";
import { applyFix } from "../review/fix";

export async function applyReviewedPatch(
  workspace: Workspace,
  payload: unknown,
  level: SandboxLevel,
  configPath?: string,
  emit: Emit = () => {},
) {
  const branch = await currentBranch(workspace.root);
  const guard = new BranchGuard(workspace.root, branch);
  await guard.check();
  const config = (await readConfig(workspace.root, configPath)).config;
  const verification = config.verification ?? (await discoverChecks(workspace));
  if (!verification.commands.length)
    throw new Error("Configure verification commands before applying a review patch.");
  const policy = new Policy("build", "auto");
  policy.beforeAction = (action) => guard.check(action);
  workspace.beforeWrite = () => guard.check();
  const start = performance.now();
  const change = await applyFix(workspace, payload);
  const report: TaskReport = {
    sessionId: crypto.randomUUID(),
    status: "failed",
    reason: "",
    branch,
    files: [change.path],
    checks: [],
    repairs: 0,
    durationMs: 0,
  };
  const signal = AbortSignal.timeout(180000);
  try {
    const shell = new CommandSandbox(workspace.root, level);
    const failure = await runChecks(
      report,
      verification.commands,
      policy,
      (cmd, sig, send) =>
        level === "host"
          ? hostCommand(workspace.root, hostVerificationCommand(cmd), sig, send)
          : shell.run(cmd, sig, send),
      signal,
      emit,
    );
    await guard.check();
    report.status = failure ? "failed" : "verified";
    report.reason = failure
      ? "Verification failed. The approved edit remains for inspection."
      : "All configured checks passed.";
  } catch (error) {
    report.reason = error instanceof Error ? error.message : "Verification failed.";
  }
  report.durationMs = Math.round(performance.now() - start);
  return report;
}
