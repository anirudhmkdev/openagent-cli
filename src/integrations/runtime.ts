import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { tool } from "ai";
import { z } from "zod";
import type { Agent } from "../core/agent";
import { Checkpoints } from "../core/checkpoints";
import { projectMap } from "../core/context";
import { errorMessage, safe } from "../core/events";
import { Extensions } from "./extensions";
import type { LanguageServer } from "./lsp";
import type { McpConfig, McpConnections } from "./mcp";
import { CommandSandbox, type SandboxLevel } from "./sandbox";

const configSchema = z
  .object({
    mcp: z
      .record(
        z.string(),
        z.object({
          command: z.string().optional(),
          args: z.array(z.string()).optional(),
          url: z.string().url().optional(),
          env: z.record(z.string(), z.string()).optional(),
        }),
      )
      .default({}),
    hooks: z
      .object({
        beforeTask: z.array(z.string()).optional(),
        afterTask: z.array(z.string()).optional(),
        afterEdit: z.array(z.string()).optional(),
      })
      .default({}),
    verification: z
      .object({
        commands: z.array(z.string().trim().min(1).max(4096)).max(12),
        maxRetries: z.number().int().min(0).max(3).default(2),
      })
      .strict()
      .optional(),
    lsp: z
      .union([
        z.boolean(),
        z.array(
          z.object({
            command: z.array(z.string()).min(1),
            extensions: z.array(z.string()),
            languageId: z.string(),
            initializationOptions: z.record(z.string(), z.unknown()).optional(),
          }),
        ),
      ])
      .default(false),
  })
  .strict();

export async function readConfig(root: string, configPath?: string) {
  const text = await readFile(configPath ?? join(root, ".openagent", "config.json"), "utf8").catch(
    (error: any) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    },
  );
  return { text, config: configSchema.parse(text ? JSON.parse(text) : {}) };
}
export class Runtime {
  readonly extensions: Extensions;
  readonly sandbox: CommandSandbox;
  private initialized?: "plan" | "build";
  private connections?: McpConnections;
  private servers = new Map<string, LanguageServer>();
  private config: z.infer<typeof configSchema> = configSchema.parse({});
  constructor(
    readonly agent: Agent,
    readonly level: SandboxLevel,
    readonly configPath?: string,
  ) {
    this.extensions = new Extensions(agent.workspace.root);
    this.sandbox = new CommandSandbox(agent.workspace.root, level);
  }
  async initialize(signal?: AbortSignal) {
    const agent = this.agent;
    if (this.initialized === "build" || this.initialized === agent.options.policy.mode) return;
    const { text, config } = await readConfig(agent.workspace.root, this.configPath);
    if (text) {
      if (
        agent.options.policy.mode === "build" &&
        (Object.keys(config.mcp).length ||
          config.lsp ||
          Object.keys(config.hooks).length ||
          config.verification?.commands.length)
      )
        await agent.options.policy.authorize(
          { kind: "extension", tool: "project-config", target: text },
          signal,
        );
      if (agent.options.policy.mode === "build") this.config = config;
    }
    signal?.throwIfAborted();
    await this.extensions.discover();
    signal?.throwIfAborted();
    agent.options.agents = this.extensions.agents;
    agent.options.verification = this.config.verification;
    if (!this.initialized && (this.extensions.skills.length || this.extensions.agents.length))
      agent.options.system = `${agent.options.system ?? ""}\nAvailable skills: ${this.extensions.skills.map((s) => `${s.name}: ${s.description}`).join("; ")}\nCustom agents: ${this.extensions.agents.map((a) => `${a.name}: ${a.description}`).join("; ")}`;
    agent.options.command = (command, signal, emit) => this.sandbox.run(command, signal, emit);
    agent.options.beforeRun = (signal) =>
      this.extensions.runHook(
        "beforeTask",
        this.config.hooks.beforeTask ?? [],
        agent.options.policy,
        signal,
        agent.options.emit,
        this.level,
        agent.options.command,
      );
    agent.options.afterRun = (signal) =>
      this.extensions.runHook(
        "afterTask",
        this.config.hooks.afterTask ?? [],
        agent.options.policy,
        signal,
        agent.options.emit,
        this.level,
        agent.options.command,
      );
    agent.options.afterEdit = async (workspace, signal) => {
      await this.extensions.runHook(
        "afterEdit",
        this.config.hooks.afterEdit ?? [],
        agent.options.policy,
        signal,
        agent.options.emit,
        this.level,
        agent.options.command,
      );
      const change = workspace.changes.at(-1);
      if (change?.after === null) return { path: change.path, diagnostics: [], status: "Deleted file." };
      if (change && this.config.lsp) {
        try {
          const diagnostics = await this.diagnose(change.path);
          agent.options.emit({ type: "output", tool: "diagnostics", text: JSON.stringify(diagnostics) });
          return diagnostics;
        } catch (error) {
          agent.options.emit({ type: "output", tool: "diagnostics", text: errorMessage(error) });
          return { error: errorMessage(error) };
        }
      }
    };
    const wrap = (
      name: string,
      schema: z.ZodType,
      description: string,
      execute: (input: any) => Promise<unknown>,
    ) =>
      tool({
        description,
        inputSchema: schema,
        execute: async (input: any, options: any) => {
          const id = options.toolCallId ?? crypto.randomUUID(),
            start = performance.now();
          agent.options.emit(safe({ type: "tool-call", id, tool: name, input }));
          const output = safe(await execute(input));
          agent.options.emit({
            type: "tool-result",
            id,
            tool: name,
            output,
            durationMs: performance.now() - start,
          });
          return output;
        },
      });
    agent.options.extraTools = {
      codebase_map: wrap(
        "codebase_map",
        z.object({}),
        "Build a compact source symbol and import map of this project.",
        () => projectMap(agent.workspace),
      ),
      skill: wrap(
        "skill",
        z.object({ name: z.string() }),
        "Read the full instructions for an available project skill.",
        (i) => this.extensions.readSkill(i.name),
      ),
      diagnostics: wrap(
        "diagnostics",
        z.object({ path: z.string() }),
        "Get language-server diagnostics for a project source file. Requires configured LSP.",
        (i) => this.diagnose(i.path),
      ),
    };
    if (Object.keys(this.config.mcp).length) {
      const { McpConnections } = await import("./mcp");
      this.connections = new McpConnections();
      for (const [name, config] of Object.entries(this.config.mcp))
        Object.assign(
          agent.options.extraTools,
          await this.connections.connect(
            name,
            { ...config, cwd: agent.workspace.root } as McpConfig,
            agent.options.policy,
            (e) => agent.options.emit(e),
            { signal, mutations: agent.options.mutations },
          ),
        );
    }
    this.initialized = agent.options.policy.mode;
  }
  async diagnose(path: string) {
    if (!this.config.lsp)
      throw new Error("Configure lsp in .openagent/config.json (or set lsp: true for TypeScript).");
    const full = await this.agent.workspace.path(path),
      text = await this.agent.workspace.read(path);
    let configs = this.config.lsp;
    if (configs === true) {
      const require = createRequire(import.meta.url);
      configs = [
        {
          command: ["node", require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
          extensions: [".ts", ".tsx", ".js", ".jsx"],
          languageId: extname(path).includes("j") ? "javascript" : "typescript",
          initializationOptions: {
            tsserver: { path: require.resolve("typescript-tsserver/lib/tsserver.js") },
            disableAutomaticTypingAcquisition: true,
          },
        },
      ];
    }
    const config = configs.find((c) => c.extensions.includes(extname(path)));
    if (!config) return { path, diagnostics: [], status: "No configured server for this extension." };
    const key = JSON.stringify(config);
    let server = this.servers.get(key);
    if (!server) {
      await this.agent.options.policy.authorize({
        kind: "extension",
        tool: "lsp:start",
        target: config.command.join(" "),
      });
      const { LanguageServer } = await import("./lsp");
      server = new LanguageServer(config.command, this.agent.workspace.root, config.initializationOptions);
      this.servers.set(key, server);
    }
    return { path, diagnostics: await server.diagnostics(full, text, config.languageId) };
  }
  checkpoint(label: string) {
    this.agent.session.checkpoints ??= [];
    return new Checkpoints(this.agent.workspace, this.agent.session.checkpoints).create(label);
  }
  async restore(id?: string) {
    if (this.agent.options.policy.mode === "plan")
      throw new Error("Plan mode blocks checkpoint restoration.");
    await (await this.agent.branchGuard()).check();
    const checkpoints = this.agent.session.checkpoints ?? [],
      point = id
        ? checkpoints.find((c) => c.id === id)
        : [...checkpoints].reverse().find((c) => c.index < this.agent.workspace.changes.length);
    if (!point) throw new Error("No checkpoint with changes is available.");
    const result = await new Checkpoints(this.agent.workspace, checkpoints).restore(point);
    await this.agent.save();
    return result;
  }
  async close() {
    await this.connections?.close();
    await Promise.all([...this.servers.values()].map((s) => s.close()));
    this.servers.clear();
  }
}
