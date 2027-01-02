import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "../src/core/agent";
import { Checkpoints } from "../src/core/checkpoints";
import { type AgentEvent, registerSecret, streamingEmitter } from "../src/core/events";
import { Policy } from "../src/core/policy";
import { newSession, SessionStore } from "../src/core/session";
import { Workspace } from "../src/core/workspace";
import { Extensions } from "../src/integrations/extensions";
import { streamResponse } from "./fixtures/protocol";

test.skipIf(process.platform === "win32")(
  "instruction symlinks cannot forward outside or protected file contents",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "oa-instructions-"));
    const project = join(root, "project");
    await mkdir(project);
    const leaked = "synthetic-private-instruction-content";
    let sent = "";
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        sent = JSON.stringify(await req.json());
        return streamResponse("Read safely.");
      },
    });
    try {
      await writeFile(join(root, "private.txt"), leaked);
      await symlink(join(root, "private.txt"), join(project, "AGENTS.md"), "file");
      const agent = new Agent({
        root: project,
        policy: new Policy("plan", "deny"),
        persist: false,
        emit: () => {},
        model: createOpenAICompatible({ name: "fixture", baseURL: `http://localhost:${server.port}/v1` })(
          "fixture",
        ),
      });
      await agent.run("Read project instructions");
      expect(sent).not.toContain(leaked);
      await mkdir(join(project, ".agents/skills/bad"), { recursive: true });
      await writeFile(join(project, ".env"), leaked);
      await symlink(join(project, ".env"), join(project, ".agents/skills/bad/SKILL.md"), "file");
      const extensions = new Extensions(project);
      await extensions.discover();
      expect(extensions.skills).toHaveLength(0);
    } finally {
      server.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("retargeting a project junction cannot resume another project's session", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-identity-"));
  const a = join(root, "a"),
    b = join(root, "b"),
    alias = join(root, "alias");
  await mkdir(a);
  await mkdir(b);
  try {
    await symlink(a, alias, process.platform === "win32" ? "junction" : "dir");
    const session = newSession(alias),
      store = new SessionStore(join(root, "sessions"));
    await store.save(session);
    if (process.platform === "win32") await rmdir(alias);
    else await rm(alias);
    await symlink(b, alias, process.platform === "win32" ? "junction" : "dir");
    await expect(store.load(session.id, alias)).rejects.toThrow("another project");
    await expect(store.delete(session.id, alias)).rejects.toThrow("another project");
    expect((await store.load(session.id, a)).id).toBe(session.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("malformed saved snapshots are rejected before resume", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-session-schema-"));
  try {
    const store = new SessionStore(join(root, "sessions")),
      session = newSession(root);
    await store.save(session);
    await Bun.write(
      join(root, "sessions", `${session.id}.json`),
      JSON.stringify({
        ...session,
        changes: [{ path: "file", before: 42, after: "value", diff: "" }],
        checkpoints: [{ id: "bad", index: -1 }],
      }),
    );
    await expect(store.load(session.id, root)).rejects.toThrow("Invalid session");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("saved sanitized snapshots cannot restore modified source text", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-snapshot-"));
  try {
    await writeFile(join(root, "text.txt"), "before\u001b[31m literal source");
    const workspace = new Workspace(root),
      session = newSession(root),
      store = new SessionStore(join(root, "sessions"));
    workspace.changes = session.changes;
    const checkpoints = new Checkpoints(workspace);
    session.checkpoints = checkpoints.entries;
    const p = checkpoints.create("raw");
    await workspace.write("text.txt", "after");
    await store.save(session);
    const loaded = await store.load(session.id, root);
    workspace.changes = loaded.changes;
    await expect(new Checkpoints(workspace, loaded.checkpoints).restore(p)).rejects.toThrow("sanitized");
    expect(await workspace.read("text.txt")).toBe("after");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid UTF-8 is refused before text editing can corrupt bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-encoding-"));
  try {
    await writeFile(join(root, "legacy.txt"), Buffer.from([0x61, 0xff, 0x62]));
    const w = new Workspace(root);
    await expect(w.edit("legacy.txt", "a", "z")).rejects.toThrow("UTF-8");
    expect([...(await Bun.file(join(root, "legacy.txt")).bytes())]).toEqual([0x61, 0xff, 0x62]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { Runtime } from "../src/integrations/runtime";

test("literal replacements, output bounds and external-edit checkpoint continuity", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-review-"));
  try {
    const w = new Workspace(root);
    await writeFile(join(root, "file"), "old");
    await w.edit("file", "old", "$&");
    expect(await w.read("file")).toBe("$&");
    await expect(w.write("large", "x".repeat(512001))).rejects.toThrow("bytes");
    const c = new Checkpoints(w);
    const point = c.create("before");
    await w.write("file", "B");
    await writeFile(join(root, "file"), "C");
    await w.write("file", "D");
    await expect(c.restore(point)).rejects.toThrow("outside");
    expect(await w.read("file")).toBe("D");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("streamed credentials cannot be reconstructed across tool completion events", () => {
  const secret = "synthetic-stream-credential-ABCDEF987654";
  registerSecret(secret);
  const events: AgentEvent[] = [];
  const emit = streamingEmitter((e) => events.push(e));
  emit({ type: "text", text: `value ${secret.slice(0, 19)}` });
  emit({ type: "tool-result", id: "one", tool: "read", output: "ok", durationMs: 1 });
  emit({ type: "text", text: secret.slice(19) });
  emit({ type: "done", interrupted: false });
  const visible = events
    .filter((e) => e.type === "text")
    .map((e) => e.text)
    .join("");
  expect(visible).not.toContain(secret);
  expect(visible).toContain("[REDACTED]");
});
test("streamed credentials are redacted across arbitrarily split text chunks", () => {
  const secret = "synthetic-chunk-credential-ZYXWVU654321";
  registerSecret(secret);
  const events: AgentEvent[] = [];
  const emit = streamingEmitter((e) => events.push(e));
  const prefix = "p".repeat(400);
  emit({ type: "text", text: `before ${prefix} ${secret.slice(0, 1)}` });
  emit({ type: "text", text: secret.slice(1, 9) });
  emit({ type: "text", text: secret.slice(9, 23) });
  emit({ type: "text", text: `${secret.slice(23)} after` });
  emit({ type: "done", interrupted: false });
  const visible = events
    .filter((e) => e.type === "text")
    .map((e) => e.text)
    .join("");
  expect(visible).not.toContain(secret);
  expect(visible).toContain("before ");
  expect(visible).toContain(prefix);
  expect(visible).toContain("[REDACTED]");
  expect(visible.endsWith(" after")).toBe(true);
});

test("aborting a diagnostic request closes its language server", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-diagnostic-cancel-"));
  const trustedHostExtensions = process.env.OPENAGENT_TRUST_HOST_EXTENSIONS;
  const agent = new Agent({
    root,
    policy: new Policy("build", "auto"),
    emit: () => {},
    persist: false,
  });
  const runtime = new Runtime(agent, "host");
  try {
    await mkdir(join(root, ".openagent"), { recursive: true });
    await writeFile(
      join(root, ".openagent/config.json"),
      JSON.stringify({
        lsp: [
          {
            command: [process.execPath, join(process.cwd(), "tests/fixtures/lsp-silent.ts")],
            extensions: [".ts"],
            languageId: "typescript",
          },
        ],
      }),
    );
    await writeFile(join(root, "slow.ts"), "export const value = 1;\n");
    process.env.OPENAGENT_TRUST_HOST_EXTENSIONS = "1";
    await runtime.initialize();
    if (trustedHostExtensions === undefined) delete process.env.OPENAGENT_TRUST_HOST_EXTENSIONS;
    else process.env.OPENAGENT_TRUST_HOST_EXTENSIONS = trustedHostExtensions;
    const controller = new AbortController();
    const pending = runtime.diagnose("slow.ts", controller.signal);
    const deadline = performance.now() + 5000;
    while (runtime.status().lspRunning === 0 && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runtime.status().lspRunning).toBe(1);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(runtime.status().lspRunning).toBe(0);
  } finally {
    if (trustedHostExtensions === undefined) delete process.env.OPENAGENT_TRUST_HOST_EXTENSIONS;
    else process.env.OPENAGENT_TRUST_HOST_EXTENSIONS = trustedHostExtensions;
    await runtime.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 15000);

test("create then delete rollback is a no-op", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-review-"));
  try {
    const w = new Workspace(root),
      c = new Checkpoints(w),
      p = c.create("empty");
    await w.write("new", "text");
    await w.remove("new");
    await c.restore(p);
    expect(await Bun.file(join(root, "new")).exists()).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("closing integrations detaches hooks and Plan to Build reloads trusted configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-lifecycle-"));
  const prompts: string[] = [];
  const agent = new Agent({
    root,
    policy: new Policy("build", "prompt", async (a) => {
      prompts.push(a.target);
      return "once";
    }),
    emit: () => {},
    persist: false,
  });
  const runtime = new Runtime(agent, "host");
  try {
    await Bun.write(
      join(root, ".openagent/config.json"),
      JSON.stringify({
        hooks: {
          beforeTask: [
            process.platform === "win32" ? "Set-Content marker.txt hook" : "printf hook > marker.txt",
          ],
        },
      }),
    );
    await runtime.initialize();
    await runtime.close();
    await agent.options.beforeRun?.(new AbortController().signal);
    expect(await Bun.file(join(root, "marker.txt")).exists()).toBe(false);
    agent.options.policy.mode = "plan";
    await runtime.initialize();
    await expect(runtime.restore()).rejects.toThrow("Plan mode");
    agent.options.policy.mode = "build";
    await runtime.initialize();
    await agent.options.beforeRun?.(new AbortController().signal);
    expect((await Bun.file(join(root, "marker.txt")).text()).trim()).toBe("hook");
    expect(prompts.filter((p) => p.includes("beforeTask")).length).toBe(2);
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
