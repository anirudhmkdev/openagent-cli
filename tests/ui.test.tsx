import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { testRender } from "@opentui/solid";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { App } from "../src/ui/app";

test("terminal renders project, mode and multiline composer at wide and narrow widths", async () => {
  const agent = new Agent({
    root: process.cwd(),
    model: createOpenAICompatible({ name: "test", baseURL: "http://localhost:1" })("test"),
    policy: new Policy(),
    emit: () => {},
    persist: false,
  });
  const ui = await testRender(() => <App agent={agent} modelLabel="test/model" branch="feat/openagent" />, {
    width: 110,
    height: 30,
  });
  try {
    await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("OPENAGENT");
    expect(ui.captureCharFrame()).toContain("BUILD");
    expect(ui.captureCharFrame()).toContain("PLAN");
    await ui.mockInput.typeText("hello");
    await ui.mockInput.pressEnter({ meta: true });
    await ui.mockInput.typeText("second line");
    await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("hello");
    expect(ui.captureCharFrame()).toContain("second line");
    ui.resize(45, 20);
    await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("OPENAGENT");
    await ui.mockInput.pasteBracketedText("\npasted line");
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("pasted line");
  } finally {
    await ui.dispose();
  }
});

test("Tab completes a project file mention and diffs render without JSON escapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-ui-"));
  await writeFile(join(root, "math.ts"), "export const value=42;");
  const agent = new Agent({ root, policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    await ui.renderOnce();
    await ui.mockInput.typeText("Review @ma");
    await ui.mockInput.pressTab();
    await ui.waitForFrame((frame) => frame.includes("@math.ts"), { maxPasses: 100 });
    agent.options.emit({
      type: "tool-result",
      id: "diff",
      tool: "edit",
      output: { path: "a.txt", diff: "--- a.txt\n+++ a.txt\n@@ -1 +1 @@\n-old\n+new\n" },
      durationMs: 1,
    });
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("\\n-old");
    expect(ui.captureCharFrame()).toContain("new");
  } finally {
    await ui.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("permission dialog accepts always, denies another action and command palette switches mode", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    const action = { tool: "edit", target: "a.txt", kind: "write" as const };
    const pending = agent.options.policy.authorize(action);
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Permission required");
    await ui.mockInput.pressKey("2");
    await pending;
    await agent.options.policy.authorize(action);
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("Permission required");
    const denied = agent.options.policy.authorize({ ...action, target: "b.txt" }).catch((e) => e);
    await ui.flush();
    await ui.mockInput.pressKey("3");
    expect((await denied).message).toContain("denied");
    await ui.mockInput.pressKey("p", { ctrl: true });
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Command palette");
    await ui.mockInput.pressEnter();
    await ui.flush();
    expect(agent.options.policy.mode).toBe("plan");
  } finally {
    await ui.dispose();
  }
});

test("resumed sessions display saved tool calls and results", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = [
    { role: "user", content: "Inspect" },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "1", toolName: "read", input: { path: "a.txt" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "1",
          toolName: "read",
          output: { type: "json", value: { content: "saved tool evidence" } },
        },
      ],
    },
  ];
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("saved tool evidence");
  } finally {
    await ui.dispose();
  }
});
