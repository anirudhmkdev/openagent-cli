import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { tool } from "ai";
import { z } from "zod";
import type { Agent } from "../core/agent";
import { abortable } from "../core/async";
import { Checkpoints } from "../core/checkpoints";
import { projectMap } from "../core/context";
import type { Mode } from "../core/events";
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
export async function configuredMcpServers(root: string, configPath?: string) {
  const path = configPath ?? join(root, ".openagent", "config.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  if (!text) return [];
  return Object.keys(configSchema.parse(JSON.parse(text)).mcp);
}
export async function configuredMcpServerCount(root: string, configPath?: string) {
  return (await configuredMcpServers(root, configPath)).length;
}

export class Runtime {
  readonly extensions: Extensions;
  readonly sandbox: CommandSandbox;
  private initialized = false;
  private initializedMode?: Mode;
  private baseSystem?: string;
  private connections?: McpConnections;
  private failedMcp = new Set<string>();
  private servers = new Map<string, LanguageServer>();
  private config: z.infer<typeof configSchema> = configSchema.parse({});
  constructor(
    readonly agent: Agent,
    readonly level: SandboxLevel,
    readonly configPath?: string,
  ) {
    this.extensions = new Extensions(agent.workspace.root);
    this.sandbox = new CommandSandbox(agent.workspace.root, level);
    this.baseSystem = agent.options.system;
  }
  async initialize(signal?: AbortSignal) {
    if (this.initialized && this.initializedMode === this.agent.options.policy.mode) return;
    if (this.initialized) await this.close();
    const agent = this.agent,
      _emit = agent.emit;
    const text =
      agent.options.policy.mode === "plan"
        ? ""
        : await readFile(
            this.configPath ?? join(agent.workspace.root, ".openagent", "config.json"),
            "utf8",
          ).catch((error: any) => {
            if (error.code !== "ENOENT") throw error;
            return "";
          });
    if (text) {
      const config = configSchema.parse(JSON.parse(text));
      if (
        (Object.keys(config.mcp).length || config.lsp) &&
        agent.options.policy.level === "auto" &&
        process.env.OPENAGENT_TRUST_HOST_EXTENSIONS !== "1"
      )
        throw new Error(
          "Project MCP/LSP processes run on the HOST outside the command sandbox. --allow does not trust them. Review the configuration and environment mappings, then explicitly set OPENAGENT_TRUST_HOST_EXTENSIONS=1 to enable host extensions.",
        );
      if (
        Object.keys(config.mcp).length ||
        config.lsp ||
        Object.keys(config.hooks).length ||
        config.verification?.commands.length
      )
        await agent.options.policy.authorize(
          {
            kind: "extension",
            tool: "project-config",
            target: `Executable integration configuration. MCP stdio and LSP run on the HOST outside the ${this.level} command sandbox. MCP env entries map child variable names to the displayed host variable names. Hooks use the ${this.level} command sandbox.\n${text}`,
          },
          signal,
        );
      if (agent.options.policy.mode === "build") this.config = config;
    }
    signal?.throwIfAborted();
    await this.extensions.discover();
    signal?.throwIfAborted();
    agent.options.agents = this.extensions.agents;
    agent.options.verification = this.config.verification;
    agent.options.skills = this.extensions.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
    }));
    if (this.extensions.skills.length || this.extensions.agents.length)
      agent.options.system = `${agent.options.system ?? ""}\nAvailable skills: ${this.extensions.skills.map((s) => `${s.name}: ${s.description}`).join("; ")}\nCustom agents: ${this.extensions.agents.map((a) => `${a.name}: ${a.description}`).join("; ")}`;
    agent.options.command = (command, signal, emit) => this.sandbox.run(command, signal, emit);
    agent.options.commandShell =
      this.level === "host" && process.platform === "win32" ? "PowerShell" : "bash";
    agent.options.beforeRun = (signal) =>
      this.extensions.runHook(
        "beforeTask",
        this.config.hooks.beforeTask ?? [],
        agent.options.policy,
        signal,
        agent.emit,
        this.level,
        agent.options.command,
      );
    agent.options.afterRun = (signal) =>
      this.extensions.runHook(
        "afterTask",
        this.config.hooks.afterTask ?? [],
        agent.options.policy,
        signal,
        agent.emit,
        this.level,
        agent.options.command,
      );
    agent.options.afterEdit = async (workspace, signal) => {
      await this.extensions.runHook(
        "afterEdit",
        this.config.hooks.afterEdit ?? [],
        agent.options.policy,
        signal,
        agent.emit,
        this.level,
        agent.options.command,
      );
      const change = workspace.changes.at(-1);
      if (change?.after === null) return { path: change.path, diagnostics: [], status: "Deleted file." };
      if (change && this.config.lsp) {
        try {
          const diagnostics = await this.diagnose(change.path, signal);
          agent.emit({ type: "output", tool: "diagnostics", text: JSON.stringify(diagnostics) });
          return diagnostics;
        } catch (error) {
          agent.emit({ type: "output", tool: "diagnostics", text: errorMessage(error) });
          return { error: errorMessage(error) };
        }
      }
    };
    const wrap = (
      name: string,
      schema: z.ZodType,
      description: string,
      execute: (input: any, signal?: AbortSignal) => Promise<unknown>,
    ) =>
      tool({
        description,
        inputSchema: schema,
        execute: async (input: any, options: any) => {
          options.abortSignal?.throwIfAborted();
          const id = options.toolCallId ?? crypto.randomUUID(),
            start = performance.now();
          agent.emit(safe({ type: "tool-call", id, tool: name, input }));
          const output = safe(await execute(input, options.abortSignal));
          agent.emit({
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
        (i, signal) => this.diagnose(i.path, signal),
      ),
    };
    if (Object.keys(this.config.mcp).length) {
      const { McpConnections } = await import("./mcp");
      await this.connections?.close();
      this.failedMcp.clear();
      this.connections = new McpConnections();
      for (const [name, config] of Object.entries(this.config.mcp)) {
        try {
          Object.assign(
            agent.options.extraTools,
            await this.connections.connect(
              name,
              { ...config, cwd: agent.workspace.root } as McpConfig,
              agent.options.policy,
              (e) => agent.emit(e),
              { signal, mutations: agent.options.mutations },
            ),
          );
        } catch (error) {
          if (!signal?.aborted) this.failedMcp.add(name);
          throw error;
        }
      }
    }
    this.initialized = true;
    this.initializedMode = agent.options.policy.mode;
  }
  async diagnose(path: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.agent.options.policy.mode === "plan")
      throw new Error("Plan mode blocks executable diagnostics.");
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
      await this.agent.options.policy.authorize(
        {
          kind: "extension",
          tool: "lsp:start",
          target: `HOST execution outside the command sandbox: ${JSON.stringify(config.command)}`,
        },
        signal,
      );
      signal?.throwIfAborted();
      const { LanguageServer } = await import("./lsp");
      server = new LanguageServer(config.command, this.agent.workspace.root, config.initializationOptions);
      this.servers.set(key, server);
    }
    try {
      return {
        path,
        diagnostics: await abortable(server.diagnostics(full, text, config.languageId), signal),
      };
    } catch (error) {
      if (signal?.aborted) {
        await server.close();
        this.servers.delete(key);
      }
      throw error;
    }
  }
  status() {
    return {
      mode: this.agent.options.policy.mode,
      sandbox: this.level,
      initialized: this.initialized,
      configPath: this.configPath ?? join(this.agent.workspace.root, ".openagent", "config.json"),
      skills: this.extensions.skills.length,
      agents: this.extensions.agents.length,
      hooks: Object.entries(this.config.hooks)
        .filter(([, commands]) => commands?.length)
        .map(([name, commands]) => `${name}:${commands!.length}`),
      lspConfigured: Boolean(this.config.lsp),
      lspRunning: this.servers.size,
      mcp: this.connections?.connectedNames() ?? [],
      mcpFailed: [...this.failedMcp],
      mcpConfigured: Object.keys(this.config.mcp),
    };
  }
  checkpoint(label: string) {
    this.agent.session.checkpoints ??= [];
    return new Checkpoints(this.agent.workspace, this.agent.session.checkpoints).create(label);
  }
  async restore(id?: string, redo = false) {
    if (this.agent.options.policy.mode === "plan")
      throw new Error("Plan mode blocks checkpoint restoration.");
    await (await this.agent.branchGuard()).check();
    const checkpoints = this.agent.session.checkpoints ?? [],
      point = id
        ? checkpoints.find((c) => c.id === id)
        : [...checkpoints].reverse().find((c) => c.index < this.agent.workspace.changes.length);
    if (!point && !redo) throw new Error("No checkpoint with changes is available.");
    try {
      const manager = new Checkpoints(this.agent.workspace, checkpoints),
        result = redo ? await manager.redo() : await manager.restore(point!);
      this.agent.session.messages.push({
        role: "user",
        content: `${redo ? "Redid file edits from" : "Restored checkpoint"} ${result.checkpoint}. Files: ${result.files.join(", ")}. Re-read current files before further edits.`,
      });
      return result;
    } catch (error) {
      this.agent.session.messages.push({
        role: "user",
        content: `Checkpoint ${redo ? "redo" : "restore"} failed: ${errorMessage(error)}. Inspect current files and retained change history before continuing.`,
      });
      throw error;
    } finally {
      await this.agent.save();
    }
  }
  async close() {
    await this.connections?.close();
    await Promise.all([...this.servers.values()].map((s) => s.close()));
    this.servers.clear();
    this.connections = undefined;
    this.failedMcp.clear();
    this.initialized = false;
    this.initializedMode = undefined;
    this.config = configSchema.parse({});
    this.agent.options.beforeRun = undefined;
    this.agent.options.afterRun = undefined;
    this.agent.options.afterEdit = undefined;
    this.agent.options.extraTools = undefined;
    this.agent.options.agents = undefined;
    this.agent.options.system = this.baseSystem;
  }
}
