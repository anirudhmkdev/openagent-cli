import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSecret, safe } from "../src/core/events";
import { Policy } from "../src/core/policy";
import { createTools } from "../src/core/tools";
import { Workspace } from "../src/core/workspace";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openagent-test-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("workspace refuses traversal, secret files and symlink escapes", async () => {
  const ws = new Workspace(root);
  await writeFile(join(root, "hello.txt"), "safe");
  expect(await ws.read("hello.txt")).toBe("safe");
  await expect(ws.read("../outside.txt")).rejects.toThrow("outside");
  await expect(ws.read(".env")).rejects.toThrow("protected");
  await expect(ws.write(".git/config", "bad")).rejects.toThrow("protected");
  await symlink(tmpdir(), join(root, "escape"), "junction");
  await expect(ws.write("escape/escaped.txt", "bad")).rejects.toThrow("outside");
});

test("plan mode denies mutation and shell even when always allowed", async () => {
  const policy = new Policy("plan", "auto", async () => "always");
  await expect(policy.authorize({ tool: "write", target: "a", kind: "write" })).rejects.toThrow("Plan mode");
  await expect(policy.authorize({ tool: "bash", target: "echo hi", kind: "command" })).rejects.toThrow(
    "Plan mode",
  );
  await policy.authorize({ tool: "read", target: "a", kind: "read" });
  await policy.authorize({ tool: "web_fetch", target: "https://example.com", kind: "network" });
});

test("permissions distinguish allow once, always and deny; headless fails closed", async () => {
  let prompts = 0;
  const policy = new Policy("build", "prompt", async () => {
    prompts++;
    return prompts === 1 ? "once" : "always";
  });
  const action = { tool: "write", target: "a.txt", kind: "write" as const };
  await policy.authorize(action);
  await policy.authorize(action);
  await policy.authorize(action);
  expect(prompts).toBe(2);
  await expect(new Policy("build", "prompt").authorize(action)).rejects.toThrow("Permission required");
  await expect(new Policy("build", "prompt", async () => "deny").authorize(action)).rejects.toThrow("denied");
});

test("interrupt cancels a pending permission prompt without waiting for an answer", async () => {
  const controller = new AbortController();
  let prompted = false;
  const policy = new Policy("build", "prompt", () => {
    prompted = true;
    return new Promise(() => {});
  });
  const pending = policy.authorize({ tool: "write", target: "a", kind: "write" }, controller.signal).then(
    () => "allowed",
    () => "cancelled",
  );
  await new Promise((resolve) => setTimeout(resolve, 1));
  expect(prompted).toBe(true);
  controller.abort();
  expect(
    await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("stuck"), 30))]),
  ).toBe("cancelled");
});

test("real tool edit produces a diff and preserves exact-match safety", async () => {
  const ws = new Workspace(root);
  const events: any[] = [];
  const tools = createTools({
    workspace: ws,
    policy: new Policy("build", "auto"),
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    ask: async () => "yes",
  });
  await tools.write?.execute?.({ path: "sum.ts", content: "export const sum = (a,b) => a-b;\n" }, {} as any);
  const result = (await tools.edit?.execute?.(
    { path: "sum.ts", oldText: "a-b", newText: "a+b" },
    {} as any,
  )) as any;
  expect(await readFile(join(root, "sum.ts"), "utf8")).toContain("a+b");
  expect(result.diff).toContain("+export const sum");
  await expect(
    tools.edit?.execute?.({ path: "sum.ts", oldText: "missing", newText: "x" }, {} as any),
  ).rejects.toThrow("exactly once");
  expect(events.filter((e) => e.type === "tool-result").length).toBe(2);
});

test("glob/grep ignore secrets and output stays bounded", async () => {
  const ws = new Workspace(root);
  await writeFile(join(root, "a.ts"), "export const value = 42;\n");
  await writeFile(join(root, ".env"), "SECRET=42");
  expect(await ws.files()).toEqual(["a.ts"]);
  expect((await ws.grep("42")).map((x) => x.path)).toEqual(["a.ts"]);
});

test("inventory and content search respect project gitignore patterns", async () => {
  const ws = new Workspace(root);
  await writeFile(join(root, ".gitignore"), "ignored.txt\n");
  await writeFile(join(root, "ignored.txt"), "needle");
  await writeFile(join(root, "included.txt"), "needle");
  expect(await ws.files()).not.toContain("ignored.txt");
  expect((await ws.grep("needle")).map((m) => m.path)).toEqual(["included.txt"]);
});

test("aborted tools do not mutate files", async () => {
  const controller = new AbortController();
  controller.abort();
  const tools = createTools({
    workspace: new Workspace(root),
    policy: new Policy("build", "auto"),
    emit: () => {},
    signal: controller.signal,
    ask: async () => "",
  });
  await expect(tools.write?.execute?.({ path: "bad", content: "no" }, {} as any)).rejects.toThrow();
  expect(await Bun.file(join(root, "bad")).exists()).toBe(false);
});

test("a safe-looking symlink cannot expose a protected file", async () => {
  await mkdir(join(root, ".aws"));
  await writeFile(join(root, ".aws", "data.txt"), "KEY=private");
  await symlink(join(root, ".aws"), join(root, "notes"), "junction");
  await expect(new Workspace(root).read("notes/data.txt")).rejects.toThrow("protected");
});
test("event sanitization removes nested terminal control sequences and credentials", () => {
  registerSecret("fixture-secret-54321");
  const event = safe({ output: { text: "\u001b]52;c;PAYLOAD\u0007hello \u001b[31mfixture-secret-54321" } });
  expect(event.output.text).toBe("hello [REDACTED]");
});
