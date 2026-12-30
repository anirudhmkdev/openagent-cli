import { readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Emit } from "../core/events";
import type { Policy } from "../core/policy";
import { hostCommand } from "../core/tools";

export type Skill = { name: string; description: string; path: string };
export type CustomAgent = { name: string; description: string; prompt: string; mode: "plan" | "build" };
function frontMatter(text: string) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/),
    values: Record<string, string> = {};
  if (match)
    for (const line of (match[1] ?? "").split(/\r?\n/)) {
      const index = line.indexOf(":");
      if (index > 0)
        values[line.slice(0, index).trim()] = line
          .slice(index + 1)
          .trim()
          .replace(/^["']|["']$/g, "");
    }
  return { values, body: match ? text.slice(match[0].length) : text };
}
export class Extensions {
  skills: Skill[] = [];
  agents: CustomAgent[] = [];
  constructor(readonly root: string) {}
  private async safeRead(path: string) {
    const [actual, root] = await Promise.all([realpath(path), realpath(this.root)]),
      rel = relative(root, actual);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      throw new Error("Extension path outside project.");
    const text = await readFile(actual, "utf8");
    if (text.length > 128_000) throw new Error("Extension exceeds 128 KB.");
    return text;
  }
  async discover() {
    this.skills = [];
    this.agents = [];
    for (const base of [join(this.root, ".agents", "skills"), join(this.root, ".openagent", "skills")]) {
      for (const dir of await readdir(base, { withFileTypes: true }).catch(() => []))
        if (dir.isDirectory()) {
          const path = join(base, dir.name, "SKILL.md");
          try {
            const { values } = frontMatter(await this.safeRead(path));
            this.skills.push({ name: values.name ?? dir.name, description: values.description ?? "", path });
          } catch {
            /* Missing skills are not registered. */
          }
        }
    }
    const base = join(this.root, ".openagent", "agents");
    for (const file of await readdir(base).catch(() => []))
      if (file.endsWith(".md")) {
        const { values, body } = frontMatter(await this.safeRead(join(base, file)));
        this.agents.push({
          name: values.name ?? file.slice(0, -3),
          description: values.description ?? "",
          prompt: body,
          mode: values.mode === "build" ? "build" : "plan",
        });
      }
  }
  async readSkill(name: string) {
    const skill = this.skills.find((s) => s.name === name);
    if (!skill) throw new Error(`Unknown skill ${name}.`);
    return this.safeRead(skill.path);
  }
  async runHook(
    event: string,
    commands: string[],
    policy: Policy,
    signal: AbortSignal,
    emit: Emit,
    sandbox: string,
    runner?: (command: string, signal: AbortSignal, emit: Emit) => Promise<any>,
  ) {
    for (const command of commands) {
      await policy.authorize({ kind: "extension", tool: `hook:${event}`, target: command }, signal);
      if (!runner && sandbox !== "host")
        throw new Error("Hooks require an enforcing sandbox backend or explicit --sandbox host.");
      const result = await (runner
        ? runner(command, signal, emit)
        : hostCommand(this.root, command, signal, emit));
      if (result.exitCode !== 0) throw new Error(`Hook ${event} failed with exit code ${result.exitCode}.`);
    }
  }
}
