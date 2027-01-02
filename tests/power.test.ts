import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints } from "../src/core/checkpoints";
import { compactMessages, expandMentions, projectMap } from "../src/core/context";
import { Policy } from "../src/core/policy";
import { newSession, SessionStore } from "../src/core/session";
import { Workspace } from "../src/core/workspace";
import { Extensions } from "../src/integrations/extensions";
import { LanguageServer } from "../src/integrations/lsp";
import { McpConnections } from "../src/integrations/mcp";

test("checkpoint rollback restores files and refuses external changes atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-undo-"));
  try {
    await writeFile(join(root, "a.txt"), "before");
    const ws = new Workspace(root),
      checkpoints = new Checkpoints(ws);
    const checkpoint = checkpoints.create("before edits");
    await ws.write("a.txt", "after");
    await ws.write("new.txt", "new");
    await writeFile(join(root, "a.txt"), "external");
    await expect(checkpoints.restore(checkpoint)).rejects.toThrow("changed outside");
    expect(await Bun.file(join(root, "new.txt")).exists()).toBe(true);
    await writeFile(join(root, "a.txt"), "after");
    await checkpoints.restore(checkpoint);
    expect(await readFile(join(root, "a.txt"), "utf8")).toBe("before");
    expect(await Bun.file(join(root, "new.txt")).exists()).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("session persistence is project-bound and deletion requires the owning project", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-session-"));
  try {
    await Bun.write(join(root, "project", ".keep"), "");
    const store = new SessionStore(join(root, "sessions")),
      session = newSession(join(root, "project"));
    session.title = "Keep me";
    await store.save(session);
    expect((await store.list(session.root))[0]?.title).toBe("Keep me");
    await expect(store.load(session.id, root)).rejects.toThrow("another project");
    await expect(store.delete(session.id, root)).rejects.toThrow("another project");
    await store.delete(session.id, session.root);
    expect(await store.list(session.root)).toHaveLength(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project map and file mentions use real project sources without secret access", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-map-"));
  try {
    await writeFile(join(root, "math.ts"), "export function add(a: number, b: number) { return a+b; }\n");
    await writeFile(join(root, ".env"), "KEY=hidden");
    const ws = new Workspace(root);
    expect(await projectMap(ws)).toContain("add");
    expect(await expandMentions("Review @math.ts", ws)).toContain("return a+b");
    await expect(expandMentions("Read @.env", ws)).rejects.toThrow("protected");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("compaction keeps the latest exchange and replaces older complete tool groups", async () => {
  const messages: any[] = [
    { role: "user", content: "old task" },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "1", toolName: "read", input: { path: "a" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "1",
          toolName: "read",
          output: { type: "text", value: "old result" },
        },
      ],
    },
    { role: "assistant", content: "done" },
    { role: "user", content: "new task" },
    { role: "assistant", content: "latest answer" },
  ];
  const compacted = await compactMessages(messages, async (text) => {
    expect(text).toContain("old task");
    return "Old task completed.";
  });
  expect(compacted).toHaveLength(4);
  expect(compacted[2]).toEqual({ role: "user", content: "new task" });
  expect(JSON.stringify(compacted)).not.toContain('"tool-call"');
});
test("a long single-task conversation can be compacted without orphaning tool results", async () => {
  const messages: any[] = [{ role: "user", content: "Original task" }];
  for (let i = 0; i < 8; i++)
    messages.push({ role: "assistant", content: `Progress ${i}${" Details about the task.".repeat(10)}` });
  const result = await compactMessages(messages, async () => "All progress and original task.");
  expect(result.length).toBeLessThan(messages.length);
  expect(JSON.stringify(result)).toContain("Progress 7");
  expect(JSON.stringify(result)).toContain("original task");
});

test("repeated compaction reduces a growing active task and bounds summarizer input", async () => {
  const messages: any[] = [
    { role: "user", content: "Original requirement: finish the parser" },
    { role: "assistant", content: "I will inspect it." },
    { role: "user", content: "Continue the active task" },
  ];
  for (let n = 0; n < 18; n++)
    messages.push(
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: `r${n}`, toolName: "read", input: { path: `source${n}.ts` } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: `r${n}`,
            toolName: "read",
            output: { type: "text", value: "source-data ".repeat(5000) },
          },
        ],
      },
    );
  let largest = 0;
  const summarize = async (text: string) => {
    largest = Math.max(largest, text.length);
    return "Parser work is in progress; source files were inspected. Re-read before editing.";
  };
  const first = await compactMessages(messages, summarize, 8000);
  expect(JSON.stringify(first).length).toBeLessThan(20000);
  expect(largest).toBeLessThanOrEqual(8000);
  const continued: any[] = [...first];
  for (let n = 0; n < 12; n++)
    continued.push(
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: `next${n}`, toolName: "read", input: { path: "next.ts" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: `next${n}`,
            toolName: "read",
            output: { type: "text", value: "new data ".repeat(4000) },
          },
        ],
      },
    );
  const second = await compactMessages(continued, summarize, 8000);
  expect(JSON.stringify(second).length).toBeLessThan(20000);
  expect(largest).toBeLessThanOrEqual(8000);
  const calls = new Set(
    second.flatMap((m) =>
      Array.isArray(m.content)
        ? m.content.filter((p: any) => p.type === "tool-call").map((p: any) => p.toolCallId)
        : [],
    ),
  );
  for (const m of second)
    if (Array.isArray(m.content))
      for (const p of m.content) if (p.type === "tool-result") expect(calls.has(p.toolCallId)).toBe(true);
});

test("skills and custom agents load from disk; configured hooks require authorization", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-extensions-"));
  try {
    await mkdir(join(root, ".agents", "skills", "review"), { recursive: true });
    await writeFile(
      join(root, ".agents", "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: Review carefully\n---\nCheck error paths.",
    );
    await mkdir(join(root, ".openagent", "agents"), { recursive: true });
    await writeFile(
      join(root, ".openagent", "agents", "reviewer.md"),
      "---\nname: reviewer\n---\nFind bugs.",
    );
    const ext = new Extensions(root);
    await ext.discover();
    expect(ext.skills[0]?.name).toBe("review");
    expect(await ext.readSkill("review")).toContain("Check error paths");
    expect(ext.agents[0]?.prompt).toContain("Find bugs");
    await expect(
      ext.runHook(
        "beforeTask",
        ["echo hook"],
        new Policy("build", "deny"),
        new AbortController().signal,
        () => {},
        "host",
      ),
    ).rejects.toThrow("denied");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("TypeScript language server publishes real diagnostics after an edit", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-lsp-"));
  const cli = join(process.cwd(), "node_modules/typescript-language-server/lib/cli.mjs");
  const lsp = new LanguageServer(["node", cli, "--stdio"], root, {
    tsserver: { path: join(process.cwd(), "node_modules/typescript-tsserver/lib/tsserver.js") },
  });
  try {
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["*.ts"] }),
    );
    const path = join(root, "bad.ts");
    await writeFile(path, "const value: string = 123;\n");
    await lsp.start();
    const diagnostics = await lsp.diagnostics(path, "const value: string = 123;\n", "typescript");
    expect(diagnostics.some((d) => String(d.message).includes("not assignable"))).toBe(true);
  } finally {
    await lsp.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 30000);

test("diagnostics wait for semantic updates after an initial empty syntax report", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-staged-lsp-")),
    server = new LanguageServer(
      [process.execPath, join(process.cwd(), "tests/fixtures/lsp-staged.ts")],
      root,
    );
  try {
    const diagnostics = await server.diagnostics(join(root, "test.ts"), "const value=1;", "typescript");
    expect(diagnostics.map((d) => d.message)).toContain("semantic diagnostic after syntax phase");
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 10000);

test("MCP stdio connects, exposes a tool, invokes it and closes the server", async () => {
  const mcp = new McpConnections();
  try {
    const tools = await mcp.connect(
      "fixture",
      { command: process.execPath, args: [join(process.cwd(), "tests/fixtures/mcp-server.ts")] },
      new Policy("build", "auto"),
      () => {},
    );
    expect(mcp.connectedNames()).toEqual(["fixture"]);
    const result = await tools.mcp_fixture_echo?.execute?.({ text: "hello MCP" }, {} as any);
    expect(JSON.stringify(result)).toContain("hello MCP");
  } finally {
    await mcp.close();
  }
  expect(mcp.connectedNames()).toEqual([]);
}, 10000);

test("MCP Streamable HTTP connects and calls a real remote protocol endpoint", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js"),
    { WebStandardStreamableHTTPServerTransport } = await import(
      "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
    ),
    { z } = await import("zod");
  const service = new McpServer({ name: "remote-fixture", version: "1" }),
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
    });
  service.registerTool("echo", { inputSchema: { text: z.string() } }, async ({ text }) => ({
    content: [{ type: "text", text }],
  }));
  await service.connect(transport);
  const server = Bun.serve({ port: 0, fetch: (req) => transport.handleRequest(req) }),
    client = new McpConnections();
  try {
    const tools = await client.connect(
      "remote",
      { url: `http://localhost:${server.port}/mcp` },
      new Policy("build", "auto"),
      () => {},
    );
    const result = await tools.mcp_remote_echo!.execute!({ text: "remote protocol verified" }, {} as any);
    expect(JSON.stringify(result)).toContain("remote protocol verified");
  } finally {
    await client.close();
    await transport.close();
    await service.close();
    server.stop(true);
  }
}, 10000);
