import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent, type AgentOptions } from "../src/core/agent";
import { BranchGuard, currentBranch } from "../src/core/branch";
import type { AgentEvent } from "../src/core/events";
import { Policy } from "../src/core/policy";
import { Project } from "../src/core/project";
import { SessionStore } from "../src/core/session";
import { discoverChecks } from "../src/core/verification";
import { Workspace } from "../src/core/workspace";
import { Runtime } from "../src/integrations/runtime";
import { probeModel } from "../src/providers/probe";
import { streamResponse } from "./fixtures/protocol";

const roots: string[] = [];
const stops: (() => void)[] = [];
async function temp() {
  const root = await mkdtemp(join(tmpdir(), "oa-release-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function endpoint(reply: (body: any, index: number) => Response) {
  const requests: any[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = await req.json();
      requests.push(body);
      return reply(body, requests.length - 1);
    },
  });
  stops.push(() => server.stop(true));
  const baseURL = `http://127.0.0.1:${server.port}/v1`;
  const model = createOpenAICompatible({ name: "fixture", baseURL })("fixture");
  return { model, requests, baseURL };
}
async function fixture(steps: Parameters<typeof streamResponse>[0][], options: Partial<AgentOptions> = {}) {
  const root = options.root ?? (await temp());
  const events: AgentEvent[] = [];
  const { model, requests } = endpoint((_, index) => streamResponse(steps[index] ?? "finished"));
  const agent = new Agent({
    root,
    model,
    emit: (e) => events.push(e),
    policy: new Policy("build", "auto"),
    store: new SessionStore(await temp()),
    ...options,
  });
  return { root, agent, requests, events };
}
const write = (content: string) => ({ name: "write", input: { path: "answer.txt", content } });
function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, windowsHide: true });
  if (result.exitCode !== 0) throw Error(result.stderr.toString());
}

test("live probe requires a streamed tool round trip and unpredictable answer", async () => {
  const { model, requests } = endpoint((body, i) =>
    i === 0
      ? streamResponse({ name: "lookup_code", input: { location: "Paris" } })
      : streamResponse(body.messages.at(-1).content),
  );
  expect((await probeModel(model)).streamedAnswer).toBe(true);
  expect(requests).toHaveLength(2);
  expect(requests[0].tools.map((t: any) => t.function.name)).toEqual(["lookup_code"]);
  expect(requests[1].messages.at(-1).role).toBe("tool");
  const noCall = endpoint(() => streamResponse("I support tools!"));
  await expect(probeModel(noCall.model)).rejects.toThrow("one tool call");
  const wrong = endpoint((_, i) =>
    i === 0
      ? streamResponse({ name: "lookup_code", input: { location: "Paris" } })
      : streamResponse("guessed"),
  );
  await expect(probeModel(wrong.model)).rejects.toThrow("tool's code");
});

test("memory survives a new session, is isolated, can be forgotten and never stores obvious secrets", async () => {
  const root = await temp(),
    store = new SessionStore(await temp());
  const project = new Project(root, store.directory);
  await project.memoryCommand("remember", "Use green widgets.");
  await project.memoryCommand("remember", "Use green widgets.");
  const notes = await project.notes();
  expect(notes).toHaveLength(1);
  expect(await new Project(await temp(), store.directory).notes()).toEqual([]);
  await expect(project.memoryCommand("remember", "API_KEY=secret123")).rejects.toThrow("credentials");
  const first = await fixture(["ok"], { root, store });
  await first.agent.run("what color?");
  expect(first.requests[0].messages[0].content).toContain("Use green widgets.");
  expect(JSON.stringify(first.agent.session.messages)).not.toContain("green widgets");
  await project.memoryCommand("forget", notes[0]!.id);
  await first.agent.run("what color?");
  expect(first.requests[1].messages[0].content).not.toContain("green widgets");
  await expect(project.memoryCommand("forget", notes[0]!.id)).rejects.toThrow("memory ID");
});

test("detect test, typecheck and lint scripts without executing package contents", async () => {
  const root = await temp();
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      scripts: { test: "test-project", typecheck: "tsc", lint: "biome check", deploy: "never" },
    }),
  );
  await writeFile(join(root, "bun.lock"), "");
  expect((await discoverChecks(new Workspace(root))).commands).toEqual([
    "bun run test",
    "bun run typecheck",
    "bun run lint",
  ]);
});

test("check failure reaches the model, checks restart, report survives session reload", async () => {
  const commands: string[] = [];
  const { root, agent, requests, events } = await fixture([write("41"), "done", write("42"), "repaired"], {
    verification: { commands: ["types", "test"], maxRetries: 1 },
    command: async (cmd) => {
      commands.push(cmd);
      return cmd === "test" && commands.length === 2
        ? { exitCode: 1, output: "41 !== 42" }
        : { exitCode: 0, output: "ok" };
    },
  });
  expect(await agent.run("fix")).toBe("repaired");
  expect(await readFile(join(root, "answer.txt"), "utf8")).toBe("42");
  expect(requests[2].messages.at(-1).content).toContain("41 !== 42");
  expect(commands).toEqual(["types", "test", "types", "test"]);
  expect(events.at(-2)?.type).toBe("report");
  const saved = (await agent.store.load(agent.session.id, root)).lastReport!;
  expect(saved.status).toBe("verified");
  expect(saved.files).toEqual(["answer.txt"]);
  expect(saved.checks.map((c) => c.exitCode)).toEqual([0, 1, 0, 0]);
  expect(saved.repairs).toBe(1);
  await agent.run("explain");
  expect(agent.session.lastReport?.status).toBe("no-changes");
  expect(agent.session.lastReport?.files).toEqual([]);
});

test("no false success when checks fail repeatedly or permissions are refused", async () => {
  const verification = { commands: ["test"], maxRetries: 1 };
  const { agent, requests } = await fixture([write("bad"), "done", "pretend done"], {
    verification,
    command: async () => ({ exitCode: 2, output: "error" }),
  });
  await expect(agent.run("fix")).rejects.toThrow("Verification failed");
  expect(requests.length).toBe(3);
  expect(agent.session.lastReport?.status).toBe("failed");
  const denied = await fixture([write("bad"), "done"], {
    verification,
    policy: new Policy("build", "prompt", async (action) => (action.tool === "verify" ? "deny" : "once")),
  });
  await expect(denied.agent.run("fix")).rejects.toThrow("denied");
  expect(denied.agent.session.lastReport?.checks[0]?.exitCode).toBeNull();
  expect(denied.agent.session.lastReport?.repairs).toBe(0);
});

test("shell activity also triggers verification and no checks means unverified", async () => {
  const { agent } = await fixture([{ name: "bash", input: { command: "echo hi" } }, "ok"], {
    command: async () => ({ exitCode: 0, output: "ok" }),
    verification: { commands: ["test"], maxRetries: 0 },
  });
  await agent.run("shell");
  expect(agent.session.lastReport?.status).toBe("verified");
  const missing = await fixture([write("42"), "done"]);
  await missing.agent.run("fix");
  expect(missing.agent.session.lastReport?.status).toBe("unverified");
  missing.agent.options.requireVerification = true;
  await expect(missing.agent.run("check")).rejects.toThrow("No verification commands");
});

test("protected branches and branch drift block edits, undo and Git commands even with auto approval", async () => {
  const root = await temp();
  expect(await currentBranch(root)).toBeNull();
  git(root, "init", "-b", "main");
  const blocked = await fixture([write("bad")], { root });
  await expect(blocked.agent.run("edit")).rejects.toThrow("blocked on main");
  expect(blocked.agent.session.lastReport?.status).toBe("blocked");
  expect(await Bun.file(join(root, "answer.txt")).exists()).toBe(false);
  git(root, "symbolic-ref", "HEAD", "refs/heads/feature");
  const { agent } = await fixture([write("42"), "finished", write("bad")], { root });
  await agent.run("edit");
  const runtime = new Runtime(agent, "host");
  const guard = await agent.branchGuard();
  await expect(guard.check({ kind: "command", tool: "bash", target: "git switch main" })).rejects.toThrow(
    "outside OpenAgent",
  );
  await expect(
    guard.check({ kind: "command", tool: "bash", target: "git push origin HEAD:main" }),
  ).rejects.toThrow("outside OpenAgent");
  git(root, "symbolic-ref", "HEAD", "refs/heads/another");
  await expect(agent.run("edit again")).rejects.toThrow("Branch changed");
  await expect(runtime.restore()).rejects.toThrow("Branch changed");
  expect(await readFile(join(root, "answer.txt"), "utf8")).toBe("42");
  git(root, "symbolic-ref", "HEAD", "refs/heads/master");
  await expect(new BranchGuard(root, "master").check()).rejects.toThrow("blocked on master");
}, 20000);

test("plan mode with project checks executes neither verification nor configured hooks", async () => {
  const { agent, root } = await fixture(["read only"], { policy: new Policy("plan", "auto") });
  await Bun.write(
    join(root, ".openagent/config.json"),
    JSON.stringify({
      hooks: { beforeTask: ["exit 1"], afterTask: ["exit 1"] },
      verification: { commands: ["exit 1"] },
    }),
  );
  const runtime = new Runtime(agent, "host");
  await runtime.initialize();
  expect(await agent.run("explain")).toBe("read only");
  expect(agent.session.lastReport?.checks).toEqual([]);
  await expect(runtime.restore()).rejects.toThrow("Plan mode blocks");
  agent.options.policy.mode = "build";
  await runtime.initialize();
  expect(agent.options.verification?.commands).toEqual(["exit 1"]);
  await runtime.close();
});

test("cancellation during verification stops the repair loop and preserves an interrupted report", async () => {
  const { agent, requests } = await fixture([write("first"), "done"], {
    verification: { commands: ["test"], maxRetries: 2 },
    command: async () => {
      agent.abort();
      return { exitCode: 0, output: "must not count as passing" };
    },
  });
  await expect(agent.run("fix")).rejects.toThrow("Interrupted");
  expect(requests).toHaveLength(2);
  expect(agent.session.lastReport?.status).toBe("interrupted");
  expect(agent.session.lastReport?.checks[0]?.exitCode).toBeNull();
});

test("a branch change during the check prevents a verified report", async () => {
  const root = await temp();
  git(root, "init", "-b", "feature");
  const { agent } = await fixture([write("ok"), "done"], {
    root,
    verification: { commands: ["test"], maxRetries: 1 },
    command: async () => {
      git(root, "symbolic-ref", "HEAD", "refs/heads/other");
      return { exitCode: 0, output: "passed" };
    },
  });
  await expect(agent.run("fix")).rejects.toThrow("Branch changed");
  expect(agent.session.lastReport?.status).not.toBe("verified");
}, 15000);

test("an untrusted config cannot increase the bounded repair budget", async () => {
  const { agent, root } = await fixture([]);
  await Bun.write(
    join(root, ".openagent/config.json"),
    JSON.stringify({ verification: { commands: ["test"], maxRetries: 4 } }),
  );
  await expect(new Runtime(agent, "host").initialize()).rejects.toThrow("maxRetries");
});
