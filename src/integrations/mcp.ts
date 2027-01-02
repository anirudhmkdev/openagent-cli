import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { jsonSchema, type ToolSet, tool } from "ai";
import { abortable } from "../core/async";
import { type Emit, registerSecret, safe } from "../core/events";
import type { Policy } from "../core/policy";

export type McpConfig = {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  cwd?: string;
};
export class McpConnections {
  private clients: Client[] = [];
  private names = new Set<string>();
  private mutations = { tail: Promise.resolve() };
  async connect(
    name: string,
    config: McpConfig,
    policy: Policy,
    emit: Emit,
    context: { signal?: AbortSignal; mutations?: { tail: Promise<void> } } = {},
  ): Promise<ToolSet> {
    await policy.authorize(
      {
        kind: "extension",
        tool: "mcp:connect",
        target: `${name}: ${config.command ? "HOST execution outside the command sandbox" : "remote MCP"}\n${JSON.stringify(config, null, 2)}`,
      },
      context.signal,
    );
    context.signal?.throwIfAborted();
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new Client({ name: "OpenAgent", version: "0.4.0" });
    client.onclose = () => {
      if (this.names.delete(name)) emit({ type: "mcp-status" });
    };
    let transport: Transport;
    if (config.command) {
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      const env: Record<string, string> = {};
      for (const key of ["PATH", "Path", "SystemRoot", "HOME", "USERPROFILE", "TEMP", "TMP"])
        if (process.env[key]) env[key] = process.env[key]!;
      for (const [key, variable] of Object.entries(config.env ?? {})) {
        if (!process.env[variable]) throw new Error(`MCP environment reference ${variable} is unset.`);
        env[key] = process.env[variable]!;
        registerSecret(env[key]!);
      }
      context.signal?.throwIfAborted();
      transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env,
        cwd: config.cwd,
        stderr: "ignore",
      });
    } else if (config.url) {
      const { StreamableHTTPClientTransport } = await import(
        "@modelcontextprotocol/sdk/client/streamableHttp.js"
      );
      transport = new StreamableHTTPClientTransport(new URL(config.url));
    } else throw new Error(`MCP ${name} needs command or url.`);
    try {
      await abortable(client.connect(transport), context.signal);
      const definitions = await client.listTools(undefined, { signal: context.signal });
      this.clients.push(client);
      this.names.add(name);
      emit({ type: "mcp-status" });
      const queue = context.mutations ?? this.mutations;
      const result: ToolSet = {};
      for (const definition of definitions.tools) {
        const key = `mcp_${name}_${definition.name}`.replace(/[^a-zA-Z0-9_]/g, "_");
        result[key] = tool({
          description: definition.description ?? definition.name,
          inputSchema: jsonSchema(definition.inputSchema as any),
          execute: async (input: any, options: any) => {
            const run = async () => {
              const action = { kind: "extension" as const, tool: key, target: JSON.stringify(input) };
              await policy.authorize(action, options.abortSignal);
              const id = options.toolCallId ?? crypto.randomUUID(),
                start = performance.now();
              emit(safe({ type: "tool-call", id, tool: key, input }));
              try {
                const output = safe(
                  await client.callTool({ name: definition.name, arguments: input }, undefined, {
                    signal: options.abortSignal,
                    timeout: 60_000,
                  }),
                );
                emit({ type: "tool-result", id, tool: key, output, durationMs: performance.now() - start });
                return output;
              } catch (error) {
                emit({ type: "tool-error", id, tool: key, error: String(error) });
                throw error;
              }
            };
            const pending = queue.tail.then(run);
            queue.tail = pending.then(
              () => {},
              () => {},
            );
            return pending;
          },
        });
      }
      return result;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  connectedNames() {
    return [...this.names];
  }
  async close() {
    await Promise.all(this.clients.map((client) => client.close()));
    this.clients = [];
    this.names.clear();
  }
}
