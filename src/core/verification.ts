import { join } from "node:path";
import { type Emit, errorMessage, redact } from "./events";
import type { Policy } from "./policy";
import type { Workspace } from "./workspace";

export type Verification = { commands: string[]; maxRetries: number };
export type Check = {
  command: string;
  attempt: number;
  exitCode: number | null;
  output: string;
  durationMs: number;
};
export type TaskReport = {
  sessionId: string;
  status: "verified" | "unverified" | "no-changes" | "failed" | "interrupted" | "blocked";
  reason: string;
  branch: string | null;
  files: string[];
  checks: Check[];
  durationMs: number;
  repairs: number;
  debug?: import("../debugging/diagnosis").DebugRun;
  suggestionId?: string;
  verificationScope?: { scope: "affected" | "full"; packages: string[]; reason: string };
};

export async function discoverChecks(workspace: Workspace): Promise<Verification> {
  const checks: Verification = { commands: [], maxRetries: 2 };
  const has = (file: string) => Bun.file(join(workspace.root, file)).exists();
  if (!(await has("package.json"))) return checks;
  let scripts: Record<string, unknown> | undefined;
  try {
    scripts = JSON.parse(await workspace.read("package.json")).scripts;
  } catch {
    return checks;
  }
  const runner =
    (await has("bun.lock")) || (await has("bun.lockb"))
      ? "bun"
      : (await has("pnpm-lock.yaml"))
        ? "pnpm"
        : (await has("yarn.lock"))
          ? "yarn"
          : "npm";
  for (const key of ["test", "typecheck", "lint"]) {
    if (
      typeof scripts?.[key] === "string" &&
      scripts[key].trim() &&
      !scripts[key].includes("no test specified")
    )
      checks.commands.push(`${runner} run ${key}`);
  }
  return checks;
}

export function hostVerificationCommand(command: string) {
  return process.platform === "win32" ? command.replace(/^(npm|pnpm|yarn)(?= )/, "$1.cmd") : command;
}

export type Runner = (command: string, signal: AbortSignal, emit: Emit) => Promise<unknown>;
export async function runChecks(
  report: TaskReport,
  commands: string[],
  policy: Policy,
  runner: Runner | undefined,
  signal: AbortSignal,
  emit: Emit,
  baseline = false,
) {
  for (const command of commands) {
    signal.throwIfAborted();
    const start = performance.now();
    const check: Check = {
      command,
      attempt: baseline ? 0 : report.repairs + 1,
      exitCode: null,
      output: "",
      durationMs: 0,
    };
    if (baseline && report.debug) report.debug.baseline.push(check);
    else report.checks.push(check);
    emit({ type: "status", text: `Checking ${command} (attempt ${check.attempt})` });
    try {
      await policy.authorize({ kind: "command", tool: "verify", target: command }, signal);
      if (!runner) throw new Error("No command sandbox configured.");
      const result = (await runner(command, signal, emit)) as { exitCode?: number | null; output?: string };
      signal.throwIfAborted();
      check.output = redact(result.output ?? "").slice(-4000);
      if (typeof result.exitCode !== "number") throw new Error("Check returned no exit code.");
      check.exitCode = result.exitCode;
    } catch (error) {
      check.output = errorMessage(error).slice(0, 1000);
      throw error;
    } finally {
      check.durationMs = Math.round(performance.now() - start);
    }
    if (check.exitCode !== 0) return check;
  }
}

export function formatReport(report: TaskReport) {
  return [
    `Task ${report.status} · ${report.branch ?? "no Git branch"} · ${report.durationMs} ms · ${report.repairs} repair(s)`,
    report.reason,
    ...(report.verificationScope
      ? [
          `Verification ${report.verificationScope.scope} · ${report.verificationScope.packages.join(", ") || "root"} · ${report.verificationScope.reason}`,
        ]
      : []),
    ...(report.suggestionId ? ["Memory suggestion available. Use /memory review."] : []),
    ...(report.debug
      ? [
          ...report.debug.baseline.map((c) => `  baseline · ${c.command} · exit ${c.exitCode ?? "unknown"}`),
          ...report.debug.diagnoses.map((d) => `  ${d.origin} ${d.category} · ${d.message}`),
          ...report.debug.regressionFiles.map((f) => `  regression · ${f}`),
        ]
      : []),
    ...(report.files.length ? [`File tools changed ${report.files.join(", ")}`] : []),
    ...report.checks.map((check) => {
      const exit = check.exitCode === null ? "not completed" : `exit ${check.exitCode}`;
      return `  #${check.attempt} ${check.command} · ${exit} · ${check.durationMs} ms`;
    }),
  ]
    .filter(Boolean)
    .join("\n");
}
