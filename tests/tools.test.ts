import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { createTools } from "../src/core/tools";
import { Workspace } from "../src/core/workspace";
import { Runtime } from "../src/integrations/runtime";

test("patch, list, glob, grep, todo, ask and fetch execute against real resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-tools-"));
  const events: any[] = [];
  const server = Bun.serve({ port: 0, fetch: () => new Response("fixture page") });
  try {
    const tools = createTools({
      workspace: new Workspace(root),
      policy: new Policy("build", "auto"),
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      ask: async (question) => (question === "Continue?" ? "Yes" : "No"),
    });
    const run = (name: string, input: any) => tools[name]?.execute?.(input, {} as any);
    await run("write", { path: "a.txt", content: "one\n" });
    await run("patch", { diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n" });
    expect(await Bun.file(join(root, "a.txt")).text()).toBe("two\n");
    expect(JSON.stringify(await run("list", { path: "." }))).toContain("a.txt");
    expect(JSON.stringify(await run("glob", { pattern: "*.txt" }))).toContain("a.txt");
    expect(JSON.stringify(await run("grep", { query: "two", glob: "*.txt" }))).toContain("two");
    await run("todo", { items: [{ text: "Check result", status: "done" }] });
    expect(events.some((e) => e.type === "todo")).toBe(true);
    expect(await run("ask_user", { question: "Continue?" })).toEqual({ answer: "Yes" });
    expect(JSON.stringify(await run("web_fetch", { url: `http://localhost:${server.port}` }))).toContain(
      "fixture page",
    );
  } finally {
    server.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("unified patch deletes a file and its checkpoint restores it", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-patch-delete-"));
  try {
    await Bun.write(join(root, "old.txt"), "obsolete\n");
    const ws = new Workspace(root),
      { Checkpoints } = await import("../src/core/checkpoints"),
      points = new Checkpoints(ws),
      point = points.create("before delete");
    const tools = createTools({
      workspace: ws,
      policy: new Policy("build", "auto"),
      emit: () => {},
      signal: new AbortController().signal,
      ask: async () => "",
    });
    await tools.patch!.execute!(
      { diff: "--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-obsolete\n" },
      {} as any,
    );
    expect(await Bun.file(join(root, "old.txt")).exists()).toBe(false);
    await points.restore(point);
    expect(await Bun.file(join(root, "old.txt")).text()).toBe("obsolete\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("independent read-only tool calls start in parallel and return actual file data", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-parallel-"));
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await Bun.write(join(root, "a.txt"), "alpha");
    await Bun.write(join(root, "b.txt"), "beta");
    const ws = new Workspace(root),
      original = ws.read.bind(ws);
    let started = 0;
    ws.read = async (path) => {
      const text = await original(path);
      started++;
      await barrier;
      return text;
    };
    const tools = createTools({
      workspace: ws,
      policy: new Policy(),
      emit: () => {},
      signal: new AbortController().signal,
      ask: async () => "",
    });
    const pending = Promise.all([
      tools.read!.execute!({ path: "a.txt" }, {} as any),
      tools.read!.execute!({ path: "b.txt" }, {} as any),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toBe(2);
    release();
    expect(JSON.stringify(await pending)).toContain("alpha");
    expect(JSON.stringify(await pending)).toContain("beta");
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
});

test("configured after-edit hook runs only after explicit permission and sees actual files", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-hook-"));
  const events: any[] = [];
  try {
    await Bun.write(
      join(root, ".openagent/config.json"),
      JSON.stringify({
        hooks: { afterEdit: [process.platform === "win32" ? "Get-Content a.txt" : "cat a.txt"] },
      }),
    );
    const agent = new Agent({
      root,
      policy: new Policy("build", "auto"),
      emit: (e) => events.push(e),
      persist: false,
    });
    const runtime = new Runtime(agent, "host");
    await runtime.initialize();
    try {
      await agent.workspace.write("a.txt", "real hook content");
      await agent.options.afterEdit?.(agent.workspace, new AbortController().signal);
      expect(events.some((e) => e.type === "output" && e.text.includes("real hook content"))).toBe(true);
    } finally {
      await runtime.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("file edit tool returns real language-server diagnostics to the model", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-diagnostic-tool-"));
  const agent = new Agent({
    root,
    policy: new Policy("build", "prompt", async () => "once"),
    emit: () => {},
    persist: false,
  });
  const runtime = new Runtime(agent, "host"),
    signal = new AbortController().signal;
  try {
    await Bun.write(join(root, ".openagent/config.json"), JSON.stringify({ lsp: true }));
    await Bun.write(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
    );
    await runtime.initialize();
    const tools = createTools({
      workspace: agent.workspace,
      policy: agent.options.policy,
      emit: () => {},
      signal,
      ask: async () => "",
      onChange: () => agent.options.afterEdit!(agent.workspace, signal),
    });
    const result = (await tools.write!.execute!(
      { path: "bad.ts", content: "const value: string = 123;\n" },
      {} as any,
    )) as any;
    expect(result.validation.diagnostics.some((d: any) => d.code === 2322)).toBe(true);
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 30000);

test("patch cancellation stops between files without touching later targets", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-patch-cancel-"));
  try {
    await Bun.write(join(root, "first.txt"), "old\n");
    await Bun.write(join(root, "second.txt"), "old\n");
    const controller = new AbortController();
    let validations = 0;
    const tools = createTools({
      workspace: new Workspace(root),
      policy: new Policy("build", "auto"),
      emit: () => {},
      signal: controller.signal,
      ask: async () => "",
      onChange: async () => {
        validations++;
        if (validations === 1) controller.abort();
      },
    });
    await expect(
      tools.patch!.execute!(
        {
          diff: [
            "--- a/first.txt",
            "+++ b/first.txt",
            "@@ -1 +1 @@",
            "-old",
            "+changed",
            "--- a/second.txt",
            "+++ b/second.txt",
            "@@ -1 +1 @@",
            "-old",
            "+changed",
          ].join("\n"),
        },
        {} as any,
      ),
    ).rejects.toThrow();
    expect(await Bun.file(join(root, "first.txt")).text()).toBe("changed\n");
    expect(await Bun.file(join(root, "second.txt")).text()).toBe("old\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a validation failure reports the completed edit instead of a failed mutation", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-validation-"));
  try {
    const workspace = new Workspace(root),
      tools = createTools({
        workspace,
        policy: new Policy("build", "auto"),
        emit: () => {},
        signal: new AbortController().signal,
        ask: async () => "",
        onChange: async () => {
          throw new Error("validator unavailable");
        },
      });
    const result: any = await tools.write!.execute!({ path: "done.txt", content: "changed" }, {} as any);
    expect(await workspace.read("done.txt")).toBe("changed");
    expect(result.diff).toContain("+changed");
    expect(result.validation.error).toContain("validator unavailable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
