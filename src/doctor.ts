import { branchProblem, currentBranch } from "./core/branch";
import { errorMessage, safe } from "./core/events";
import type { Project } from "./core/project";
import { discoverChecks } from "./core/verification";
import { Workspace } from "./core/workspace";
import { readConfig } from "./integrations/runtime";
import { CommandSandbox, type SandboxLevel } from "./integrations/sandbox";
import { validateBaseURL } from "./providers/endpoints";
import { probeModel } from "./providers/probe";
import type { ResolvedModel, Selection } from "./providers/registry";

export async function doctor(options: {
  project: Project;
  selection: Selection;
  resolve: () => Promise<ResolvedModel>;
  level: SandboxLevel;
  config?: string;
  live: boolean;
  setup: boolean;
  plan: boolean;
}) {
  const { project, selection, level, plan, setup, live } = options;
  const checks: { name: string; status: "pass" | "warn" | "fail"; detail: string }[] = [];
  async function check(name: string, fn: () => Promise<string>, optional = false) {
    try {
      const detail = await fn();
      checks.push({ name, status: "pass", detail });
    } catch (error) {
      checks.push({ name, status: optional ? "warn" : "fail", detail: errorMessage(error).slice(0, 800) });
    }
  }
  await check("runtime", async () => {
    if (!Bun.semver.satisfies(Bun.version, ">=1.5.0")) throw new Error("Install Bun >=1.5.0.");
    return `Bun ${Bun.version} · ${process.platform}/${process.arch}`;
  });
  await check(
    "branch",
    async () => {
      const branch = await currentBranch(project.root);
      const issue = branchProblem(branch, branch);
      if (issue) throw new Error(issue);
      return branch ?? "No Git repository. Branch protection inactive.";
    },
    true,
  );
  await check("project memory", async () => `${(await project.notes()).length} saved note(s)`);
  await check("verification", async () => {
    const { config } = await readConfig(project.root, options.config);
    const verification = config.verification ?? (await discoverChecks(new Workspace(project.root)));
    return (
      verification.commands.length +
      " check(s) configured, " +
      verification.maxRetries +
      " repair(s) allowed."
    );
  });
  if (!plan)
    await check("shell", async () => {
      const shell = new CommandSandbox(project.root, level);
      const result = await shell.run("echo openagent-ready", AbortSignal.timeout(15_000), () => {});
      if (result.exitCode !== 0 || !result.output.includes("openagent-ready"))
        throw new Error("Shell probe failed. Check sandbox configuration.");
      return result.sandbox;
    });
  await check("provider", async () => {
    if (setup && (selection.options || selection.adapter || selection.factory))
      throw new Error(
        "Setup saves only provider, model and base URL. Use doctor --live for custom adapters.",
      );
    if (selection.baseURL) {
      const url = validateBaseURL(selection.baseURL);
      if (setup && (url.search || url.hash))
        throw new Error("Setup requires a base URL without query or fragment.");
    }
    const resolved = await options.resolve();
    const label = `${selection.provider}/${selection.model}`;
    if (live) {
      const probe = await probeModel(resolved.model);
      return `${label} · live tool call and streamed reply passed in ${probe.durationMs} ms`;
    }
    return `${label} · adapter loaded. Use --live to test inference.`;
  });
  if (setup && !checks.some((c) => c.status === "fail"))
    await check("setup", async () => {
      const { provider, model, baseURL } = selection;
      await project.configure({ provider, model, baseURL });
      return "Saved provider defaults for this project. Shell mode is never persisted.";
    });
  return safe({ ok: !checks.some((c) => c.status === "fail"), checks });
}
