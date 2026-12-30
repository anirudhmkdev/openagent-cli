import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { streamResponse } from "./fixtures/protocol";

test("agent completes read, edit, command, verify through real HTTP and tool execution", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-e2e-"));
  await writeFile(join(root, "answer.txt"), "41");
  let calls = 0;
  const requests: any[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      requests.push(body);
      calls++;
      const steps = [
        [
          {
            id: "r1",
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: "answer.txt" }) },
          },
        ],
        [
          {
            id: "w1",
            type: "function",
            function: {
              name: "edit",
              arguments: JSON.stringify({ path: "answer.txt", oldText: "41", newText: "42" }),
            },
          },
        ],
        [
          {
            id: "b1",
            type: "function",
            function: {
              name: "bash",
              arguments: JSON.stringify({
                command: process.platform === "win32" ? "Get-Content answer.txt" : "cat answer.txt",
              }),
            },
          },
        ],
        [
          {
            id: "r2",
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: "answer.txt" }) },
          },
        ],
      ];
      const tools = steps[calls - 1];
      const chunk = {
        id: `chat-${calls}`,
        object: "chat.completion.chunk",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            delta: tools
              ? { tool_calls: tools.map((t, index) => ({ ...t, index })) }
              : { content: "Verified answer is 42." },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: tools ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  try {
    const events: any[] = [];
    const model = createOpenAICompatible({ name: "fixture", baseURL: `http://localhost:${server.port}/v1` })(
      "fixture",
    );
    const agent = new Agent({
      root,
      model,
      policy: new Policy("build", "auto"),
      sandbox: "host",
      emit: (e) => events.push(e),
      persist: false,
    });
    await agent.run("Fix answer to 42 and verify it");
    expect(await readFile(join(root, "answer.txt"), "utf8")).toBe("42");
    expect(calls).toBe(5);
    expect(events.filter((e) => e.type === "tool-result").length).toBe(4);
    expect(events.some((e) => e.type === "text" && e.text.includes("Verified"))).toBe(true);
    expect(requests[4].messages.some((m: any) => m.role === "tool")).toBe(true);
    expect(agent.session.usage.inputTokens).toBe(500);
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("subagents use the active model, account for usage and preserve history across model switches", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-subagent-"));
  let calls = 0;
  const bodies: any[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls++;
      const body = await req.json();
      bodies.push(body);
      if (calls === 1) return streamResponse({ name: "subagent", input: { task: "Inspect as child" } });
      if (calls === 2) return streamResponse("Child inspected the project.");
      return streamResponse(calls === 3 ? "Main finished." : "Switched model retained conversation.");
    },
  });
  try {
    const provider = createOpenAICompatible({
      name: "fixture",
      baseURL: `http://localhost:${server.port}/v1`,
    });
    const agent = new Agent({ root, policy: new Policy("build", "auto"), emit: () => {}, persist: false });
    agent.model = provider("active-model");
    await agent.run("Main task");
    expect(calls).toBe(3);
    expect(bodies[1].model).toBe("active-model");
    agent.model = provider("second-model");
    await agent.run("Follow up");
    expect(bodies[3].model).toBe("second-model");
    expect(JSON.stringify(bodies[3].messages)).toContain("Main task");
    expect(agent.session.usage.inputTokens).toBe(400);
  } finally {
    server.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("interrupt stops a task while provider preparation is still pending", async () => {
  let preparing = false;
  const agent = new Agent({
    root: process.cwd(),
    policy: new Policy(),
    emit: () => {},
    persist: false,
    prepareRun: async () => {
      preparing = true;
      await new Promise(() => {});
    },
  });
  const pending = agent.run("Cancel before request").then(
    () => "done",
    () => "interrupted",
  );
  await new Promise((resolve) => setTimeout(resolve, 1));
  expect(preparing).toBe(true);
  agent.abort();
  expect(
    await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("stuck"), 30))]),
  ).toBe("interrupted");
});

test("a configured build subagent shares the parent's edits and rollback history", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-custom-agent-"));
  let calls = 0,
    customPromptSeen = false;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      calls++;
      if (calls === 1)
        return streamResponse({
          name: "subagent",
          input: { task: "Write as a custom builder", agent: "builder" },
        });
      if (calls === 2) {
        customPromptSeen = JSON.stringify(body.messages).includes("Custom builder instructions");
        return streamResponse({ name: "write", input: { path: "child.txt", content: "built by child" } });
      }
      return streamResponse("Custom build completed.");
    },
  });
  const { Runtime } = await import("../src/integrations/runtime");
  const agent = new Agent({
      root,
      model: createOpenAICompatible({ name: "fixture", baseURL: `http://localhost:${server.port}/v1` })(
        "fixture",
      ),
      policy: new Policy("build", "auto"),
      emit: () => {},
      persist: false,
    }),
    runtime = new Runtime(agent, "host");
  try {
    await Bun.write(
      join(root, ".openagent/agents/builder.md"),
      "---\nname: builder\nmode: build\n---\nCustom builder instructions: write the requested file.",
    );
    await runtime.initialize();
    await agent.run("Delegate this build");
    expect(customPromptSeen).toBe(true);
    expect(await Bun.file(join(root, "child.txt")).text()).toBe("built by child");
    expect(agent.workspace.changes[0]?.path).toBe("child.txt");
    await runtime.restore();
    expect(await Bun.file(join(root, "child.txt")).exists()).toBe(false);
  } finally {
    await runtime.close();
    server.stop();
    await rm(root, { recursive: true, force: true });
  }
});
