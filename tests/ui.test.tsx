import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { testRender } from "@opentui/solid";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { newSession } from "../src/core/session";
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
    expect(ui.captureCharFrame()).toContain("█▀█");
    expect(ui.captureCharFrame()).toContain("Ask anything…  / commands  @ files");
    expect(ui.captureCharFrame()).toContain("No model · /connect");
    expect(ui.captureCharFrame()).not.toContain("MCP");
    expect(ui.captureCharFrame()).not.toContain("effort");
    expect(ui.captureCharFrame()).not.toContain("% context");
    expect(ui.captureCharFrame()).not.toContain("OPENAGENT");
    expect(ui.captureCharFrame()).toContain("BUILD");
    expect(ui.captureCharFrame()).not.toContain("CHANGED FILES");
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

test("home, chat, and sidebar fit 80x24, 120x30, and full-screen layouts", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.run = async () => {
    agent.options.emit({ type: "text", text: "Answer from the fixture." });
    return "Answer from the fixture.";
  };
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="openai/test-model"
        providerConnected={false}
        mcpServerCount={2}
        version="0.1.0"
        branch="feat/openagent"
      />
    ),
    { width: 80, height: 24 },
  );
  try {
    await ui.flush();
    const home = ui.captureCharFrame();
    expect(home).toContain("Ask anything…  / commands  @ files");
    expect(home).toContain("No model · /connect");
    expect(home).toContain("MCP 2 servers");
    expect(home).toContain("OpenAgent v0.1.0");
    expect(home).toContain("feat/openagent");
    expect(home).toContain("Tab files");
    expect(home).not.toContain("No model selected");
    expect(home).not.toContain("OPENAGENT");
    expect(home).not.toContain("effort");
    expect(home).not.toContain("% context");

    await ui.mockInput.typeText("hello");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Answer from the fixture."), { maxPasses: 100 });
    expect(ui.captureCharFrame()).not.toContain("CONTEXT");
    expect(ui.captureCharFrame()).not.toContain("CHANGED FILES");
    expect(ui.captureCharFrame()).not.toContain("tokens");
    expect(ui.captureCharFrame()).not.toContain("% context");
    expect(ui.captureCharFrame()).toContain("ctrl+p commands");
    expect(ui.captureCharFrame()).toContain("feat/openagent");

    for (let index = 0; index < 60; index++)
      agent.options.emit({ type: "text", text: `scroll line ${index}\n` });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("scroll line 59");
    expect(ui.captureCharFrame()).not.toMatch(/^[█━]{20,}$/m);
    await ui.mockInput.pressKey("\u001b[5~");
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("scroll line 59");

    agent.session.todos = [{ text: "Fix the parser", status: "in_progress" }];
    ui.resize(120, 30);
    agent.options.emit({ type: "status", text: "Plan updated" });
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("PLAN");
    expect(ui.captureCharFrame()).toContain("Fix the parser");

    ui.resize(180, 55);
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Fix the parser");
    expect(ui.captureCharFrame()).toContain("ctrl+p commands");
  } finally {
    await ui.dispose();
  }
});

test("session tabs close independently and closing the last tab returns home", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const first = agent.session;
  first.title = "Parser review";
  first.messages = [{ role: "user", content: "Current session" }];
  const saved = new Map([[first.id, first]]);
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="openai/test-model"
        providerConnected
        loadSessions={async () => [...saved.values()]}
        onCommand={async (command, arg, actions) => {
          if (command === "new") agent.session = newSession(process.cwd());
          else if (command === "sessions") agent.session = saved.get(arg)!;
          else return;
          actions.refresh();
        }}
      />
    ),
    { width: 110, height: 32 },
  );
  const header = () => ui.captureCharFrame().split("\n")[0]!;
  const click = async (label: string) => {
    expect(header()).toContain(label);
    await ui.mockMouse.click(header().indexOf(label), 0);
    await ui.flush();
  };
  try {
    await ui.flush();
    await click("+");
    expect(header()).toContain("New session × Parser review × +");
    const second = agent.session;
    second.title = "Check tests";
    agent.run = async (task) => {
      second.messages = [{ role: "user", content: task }];
      return "";
    };
    await ui.mockInput.typeText("Run tests");
    await ui.mockInput.pressEnter();
    await ui.flush();
    saved.set(second.id, second);
    await click("Parser review");
    expect(agent.session.id).toBe(first.id);
    await click("×");
    expect(header()).toContain("Parser review × +");
    expect(header()).not.toContain("Check tests");
    await ui.mockInput.typeText(`/sessions ${second.id}`);
    await ui.mockInput.pressEnter();
    await ui.flush();
    expect(header()).toContain("Check tests");
    await click("×");
    expect(agent.session.id).toBe(first.id);
    expect(header()).not.toContain("Check tests");
    await click("×");
    expect(header()).not.toContain("New session");
    expect(header()).not.toContain("×");
    expect(ui.captureCharFrame()).toContain("Ask anything");
    expect(saved.size).toBe(2);
  } finally {
    await ui.dispose();
  }
});

test("resuming an empty session returns to the home screen without a system row", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = [{ role: "user", content: "previous session" }];
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="fixture"
        onCommand={async (command, _arg, actions) => {
          if (command !== "resume") return;
          agent.session.messages = [];
          actions.refresh();
          return undefined;
        }}
      />
    ),
    { width: 80, height: 24 },
  );
  try {
    await ui.mockInput.typeText("/resume session-id");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Ask anything…  / commands  @ files"), {
      maxPasses: 100,
    });
    expect(ui.captureCharFrame()).not.toContain("SYSTEM");
  } finally {
    await ui.dispose();
  }
});

test("permission preview reaches the full action and Enter defaults to denial", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 85, height: 22 });
  try {
    const pending = agent.options.policy.prompt!({
      kind: "command",
      tool: "bash",
      target:
        Array.from({ length: 60 }, (_, i) => `line ${i} ${"detail ".repeat(10)}`).join("\n") +
        "\nFINAL CONSEQUENTIAL ACTION",
    });
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("FINAL CONSEQUENTIAL ACTION");
    for (let i = 0; i < 25; i++) {
      await ui.mockInput.pressKey("\u001b[6~");
      await ui.flush();
    }
    expect(ui.captureCharFrame()).toContain("FINAL CONSEQUENTIAL ACTION");
    await ui.mockInput.pressEnter();
    expect(await pending).toBe("deny");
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

test("file completion quotes whitespace", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-completion-"));
  await writeFile(join(root, "my file.ts"), "export const x=1;");
  const agent = new Agent({ root, policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    await ui.mockInput.typeText("Review @my");
    await ui.mockInput.pressTab();
    await ui.waitForFrame((f) => f.includes('@"my file.ts"'), { maxPasses: 100 });
  } finally {
    await ui.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("asynchronous file completion never replaces newer typing", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-completion-race-"));
  await writeFile(join(root, "my-file.ts"), "export const x=1;");
  const agent = new Agent({ root, policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    const inventory = agent.workspace.files(true);
    await ui.mockInput.typeText("Review @my");
    ui.mockInput.pressTab();
    await ui.mockInput.typeText("Z");
    await inventory;
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Review @myZ");
  } finally {
    await ui.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("typing slash opens the full navigable command menu", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 30 });
  try {
    await ui.mockInput.typeText("/");
    await ui.flush();
    const menu = ui.captureCharFrame();
    expect(menu).toContain("Commands");
    expect(menu).toContain("Model");
    expect(menu).toContain("Mode");
    expect(menu).toContain("/connect");
    expect(menu).not.toContain("/disconnect");
    expect(menu).toContain("↑↓");
    await ui.mockInput.typeText("con");
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("/connect");
    await ui.mockInput.pressEscape();
    await Bun.sleep(50);
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("Commands ·");
  } finally {
    await ui.dispose();
  }
});

test("unknown slash commands suggest a match and never reach the model", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  let runs = 0;
  agent.run = async () => {
    runs++;
    return "unexpected";
  };
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 24 });
  try {
    await ui.mockInput.typeText("/modles");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Did you mean /models?"), { maxPasses: 100 });
    expect(runs).toBe(0);
  } finally {
    await ui.dispose();
  }
});

test("API key input is masked and never enters the transcript or composer", async () => {
  let received = "";
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="fixture"
        onCommand={async (command, _arg, actions) => {
          if (command === "connect") {
            received = (await actions.secret("API key", "Enter your provider key")) ?? "";
            return "Credential saved securely.";
          }
          return undefined;
        }}
      />
    ),
    { width: 100, height: 30 },
  );
  try {
    await ui.mockInput.typeText("/connect");
    await ui.mockInput.pressEnter();
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("API key");
    await ui.mockInput.pasteBracketedText("synthetic-private-key-773355");
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("synthetic-private-key");
    expect(ui.captureCharFrame()).toContain("•");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Credential saved securely."), { maxPasses: 100 });
    expect(received).toBe("synthetic-private-key-773355");
    expect(JSON.stringify(agent.session)).not.toContain("synthetic-private-key");
    expect(ui.captureCharFrame()).not.toContain("synthetic-private-key");
  } finally {
    await ui.dispose();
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
    await ui.mockInput.typeText("plan");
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

test("command registry powers help, transcript find navigation and persisted settings", async () => {
  const { SettingsStore } = await import("../src/core/settings");
  const root = await mkdtemp(join(tmpdir(), "oa-ui-settings-"));
  const store = new SettingsStore(join(root, "settings.json"));
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = [
    { role: "user", content: "needle first" },
    { role: "assistant", content: "middle answer" },
    { role: "user", content: "needle second" },
    { role: "assistant", content: "tail answer" },
  ];
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" settingsStore={store} />, {
    width: 112,
    height: 34,
  });
  try {
    await ui.flush();
    expect(ui.captureCharFrame()).not.toContain("PLAN");
    expect(ui.captureCharFrame()).not.toContain("No edits yet");
    await ui.mockInput.typeText("/help");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Ctrl+G"), { maxPasses: 100 });
    await ui.mockInput.typeText("/find needle");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Find 1/2"), { maxPasses: 100 });
    await ui.mockInput.pressKey("g", { ctrl: true });
    await ui.waitForFrame((frame) => frame.includes("Find 2/2"), { maxPasses: 100 });
    await ui.mockInput.typeText("/settings");
    await ui.mockInput.pressEnter();
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("Settings");
    await ui.mockInput.pressKey("4");
    await ui.waitForFrame((frame) => frame.includes("verbosity"), { maxPasses: 100 });
    expect((await store.load()).verbosity).toBe("verbose");
    await ui.mockInput.typeText("/settings");
    await ui.mockInput.pressEnter();
    await ui.flush();
    await ui.mockInput.pressKey("2");
    await ui.waitForFrame((frame) => frame.includes("sidebar = hidden"), { maxPasses: 100 });
    expect(ui.captureCharFrame()).not.toContain("CHANGED FILES");
    expect((await store.load()).sidebar).toBe(false);
  } finally {
    await ui.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("large pastes collapse to exact-payload placeholders and history recalls prompts", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const payload = "z".repeat(1500);
  let received = "";
  agent.run = async (input: string) => {
    received = input;
    return "";
  };
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 28 });
  try {
    await ui.mockInput.pasteBracketedText(payload);
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("[Pasted text #1: 1 lines, 1500 chars]");
    expect(ui.captureCharFrame()).not.toContain("zzzzzzzzzzzzzzzz");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("zzzz"), { maxPasses: 100 });
    expect(received).toBe(payload);
    await ui.mockInput.typeText("/help");
    await ui.mockInput.pressEnter();
    await ui.flush();
    await ui.mockInput.pressKey("up");
    await ui.waitForFrame((frame) => frame.includes("/help"), { maxPasses: 100 });
  } finally {
    await ui.dispose();
  }
});

test("grouped tool events expand, compaction folds and cache-aware usage is shown", async () => {
  const toolMessages: any[] = [
    { role: "user", content: "Conversation summary:\nOlder work should stay folded." },
    { role: "user", content: "Run tools" },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "a", toolName: "read", input: { path: "a.ts" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "a",
          toolName: "read",
          output: { type: "text", value: "alpha evidence" },
        },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "b", toolName: "read", input: { path: "b.ts" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "b",
          toolName: "read",
          output: { type: "text", value: "beta evidence" },
        },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "c", toolName: "read", input: { path: "c.ts" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c",
          toolName: "read",
          output: { type: "text", value: "gamma evidence" },
        },
      ],
    },
    { role: "assistant", content: "All done." },
  ];
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = toolMessages;
  agent.session.usage = {
    inputTokens: 1200,
    outputTokens: 80,
    cost: 0.012,
    cacheReadTokens: 700,
    cacheWriteTokens: 50,
  };
  const ui = await testRender(() => <App agent={agent} modelLabel="openai/test-model" providerConnected />, {
    width: 112,
    height: 36,
  });
  try {
    await ui.flush();
    const frame = ui.captureCharFrame();
    expect(frame).toContain("tool events");
    expect(frame).not.toContain("Older work should stay folded");
    expect(frame).toContain("Cache read 700");
    expect(frame).toContain("Cache write 50");
    await ui.mockInput.pressKey("e", { ctrl: true });
    await ui.waitForFrame((f) => f.includes("gamma evidence") && !f.includes("tool events"), {
      maxPasses: 120,
    });
  } finally {
    await ui.dispose();
  }
});

test("Ctrl+C copies an active transcript selection instead of interrupting", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = [{ role: "assistant", content: "select this answer" }];
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 80, height: 20 });
  let copied = "";
  ui.renderer.copyToClipboardOSC52 = (text) => {
    copied = text;
    return true;
  };
  try {
    await ui.flush();
    const lines = ui.captureCharFrame().split("\n");
    const row = lines.findIndex((line) => line.includes("select this answer"));
    expect(row).toBeGreaterThanOrEqual(0);
    const column = lines[row]!.indexOf("select this answer");
    await ui.mockMouse.drag(column, row, column + "select this answer".length - 1, row);
    await ui.flush();
    expect(ui.renderer.getSelection()?.getSelectedText()).toContain("select this answer");
    await ui.mockInput.pressKey("c", { ctrl: true });
    expect(copied).toContain("select this answer");
    expect(ui.renderer.hasSelection).toBe(false);
  } finally {
    await ui.dispose();
  }
});

test("prompts submitted while busy run FIFO and can be cleared before execution", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const calls: string[] = [];
  const completions: Array<() => void> = [];
  agent.run = async (input: string) => {
    calls.push(input);
    await new Promise<void>((resolve) => completions.push(resolve));
    return "";
  };
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 24 });
  try {
    await ui.mockInput.typeText("first prompt");
    await ui.mockInput.pressEnter();
    await ui.waitFor(() => calls.length === 1);
    await ui.mockInput.typeText("second prompt");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Queued prompts: 1"), { maxPasses: 100 });
    completions[0]!();
    await ui.waitFor(() => calls.length === 2);
    expect(calls).toEqual(["first prompt", "second prompt"]);

    await ui.mockInput.typeText("third prompt");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Queued prompts: 1"), { maxPasses: 100 });
    await ui.mockInput.pressKey("q", { ctrl: true, meta: true });
    await ui.waitForFrame((frame) => frame.includes("Queued prompts cleared"), { maxPasses: 100 });
    completions[1]!();
    await ui.waitForFrame((frame) => frame.includes("Ready"), { maxPasses: 100 });
    expect(calls).toEqual(["first prompt", "second prompt"]);
  } finally {
    for (const complete of completions) complete();
    await ui.dispose();
  }
});

test("stashed prompts stay temporary and pop back into the composer", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 100, height: 24 });
  try {
    await ui.mockInput.typeText("/stash inspect the parser");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Stashed prompt 1"), { maxPasses: 100 });
    await ui.mockInput.typeText("/stashes");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("1. inspect the parser"), { maxPasses: 100 });
    await ui.mockInput.typeText("/pop");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("inspect the parser"), { maxPasses: 100 });
    expect(agent.session.messages).toHaveLength(0);
  } finally {
    await ui.dispose();
  }
});

test("missing API key errors offer a clickable provider connection action", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  let command = "";
  agent.run = async () => {
    agent.options.emit({ type: "error", error: "No API key for openai. Run openagent login openai." });
    agent.options.emit({ type: "done", interrupted: false });
    return "";
  };
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="openai/select a model"
        onCommand={async (name) => {
          command = name;
          return undefined;
        }}
      />
    ),
    { width: 100, height: 24 },
  );
  try {
    await ui.mockInput.typeText("hi");
    await ui.mockInput.pressEnter();
    const frame = await ui.waitForFrame(
      (value) => value.includes("No API key for openai. Type /connect to add one."),
      { maxPasses: 100 },
    );
    const lines = frame.split("\n");
    const row = lines.findIndex((line) => line.includes("No API key for openai."));
    const column = lines[row]!.indexOf("No API key for openai.");
    await ui.mockMouse.click(column, row);
    await ui.mockInput.pressKey("1");
    await ui.waitFor(() => command === "connect", { maxPasses: 100 });
  } finally {
    await ui.dispose();
  }
});

test("assistant replies show compact metadata and keep thought details collapsed", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.run = async () => {
    agent.options.emit({ type: "thought", text: "Check the inputs before calculating.", durationMs: 1250 });
    agent.options.emit({ type: "text", text: "A measured answer." });
    agent.options.emit({
      type: "reply",
      reply: {
        messageIndex: 1,
        model: "openai/test-model",
        mode: "build",
        durationMs: 2000,
        outputTokens: 72,
        reasoningTokens: 14,
      },
    });
    return "A measured answer.";
  };
  const ui = await testRender(() => <App agent={agent} modelLabel="openai/test-model" providerConnected />, {
    width: 100,
    height: 28,
  });
  try {
    await ui.mockInput.typeText("Explain");
    await ui.mockInput.pressEnter();
    const frame = await ui.waitForFrame((value) => value.includes("tok/s"), { maxPasses: 100 });
    expect(frame).toContain("BUILD · openai/test-model");
    expect(frame).toContain("+ 1 thought");
    expect(frame).toContain("+ 1 thought · 1.25s");
    expect(frame.indexOf("+ 1 thought")).toBeLessThan(frame.indexOf("A measured answer."));
    expect(frame.indexOf("A measured answer.")).toBeLessThan(frame.indexOf("BUILD · openai/test-model"));
    expect(frame).not.toContain("Check the inputs");
    expect(frame).toContain("36.0 tok/s");
    const lines = frame.split("\n");
    const row = lines.findIndex((line) => line.includes("+ 1 thought"));
    await ui.mockMouse.click(lines[row]!.indexOf("+ 1 thought"), row);
    await ui.waitForFrame((value) => value.includes("Check the inputs before calculating."), {
      maxPasses: 100,
    });
    await ui.mockInput.typeText("/usage");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((value) => value.includes("USAGE"), { maxPasses: 100 });
  } finally {
    await ui.dispose();
  }
});

test("MCP authentication errors surface a temporary top-right notice", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.messages = [{ role: "user", content: "Check integration" }];
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, {
    width: 100,
    height: 24,
  });
  try {
    agent.options.emit({
      type: "error",
      error: "MCP server docs returned unauthorized; sign-in required.",
    });
    await ui.waitForFrame((frame) => frame.includes("MCP authentication required"), { maxPasses: 100 });
  } finally {
    await ui.dispose();
  }
});

test("resumed replies use their own model and last-step context across layout changes", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  agent.session.title = "Parser review";
  agent.session.messages = [
    { role: "user", content: "First question" },
    { role: "assistant", content: "Legacy answer" },
    { role: "user", content: "Second question" },
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "Compare the two cases." },
        { type: "text", text: "New answer" },
      ],
    },
  ];
  agent.session.selection = { provider: "current", model: "next" };
  agent.session.replies = [
    {
      messageIndex: 3,
      mode: "plan",
      model: "original/actual",
      durationMs: 2500,
      inputTokens: 900,
      outputTokens: 100,
      contextLimit: 4000,
      reasoningTokens: 8,
      cacheReadTokens: 360,
      thoughtDurationsMs: [500],
    },
  ];
  agent.session.usage = {
    inputTokens: 5000,
    outputTokens: 350,
    cacheReadTokens: 360,
    cacheWriteTokens: 20,
    cost: 0,
  };
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="current/next"
        branch="main"
        providerConnected
        mcpStatus={() => [
          { name: "docs", status: "connected" },
          { name: "files", status: "disconnected" },
        ]}
      />
    ),
    { width: 80, height: 28 },
  );
  try {
    await ui.flush();
    const narrow = ui.captureCharFrame();
    expect(narrow).toContain("PLAN · original/actual · 2.50s · 40.0 tok/s");
    expect(narrow).toContain("current/next");
    expect(narrow).toContain("1,000 tokens · 25.0% context · 40% cached");
    expect(narrow).toContain("+ 1 thought · 0.50s");
    expect(narrow.split("+ 1 thought")).toHaveLength(2);
    expect(narrow.indexOf("+ 1 thought")).toBeLessThan(narrow.indexOf("New answer"));
    expect(narrow).not.toContain("CONTEXT");
    expect(narrow).not.toContain("AGENT");
    expect(narrow).not.toContain("OPENAGENT");
    expect(narrow.split("tok/s")).toHaveLength(2);
    expect(narrow.split("\n")[0]).toContain("Parser review × +");
    expect(narrow.split("\n")[0]).toContain("Ready");
    ui.resize(110, 32);
    await ui.flush();
    const wide = ui.captureCharFrame();
    expect(wide).toContain("CONTEXT");
    expect(wide).toMatch(/│ +Second question/);
    expect(wide).not.toMatch(/│ +New answer/);
    expect(wide).toContain("5,000 input");
    expect(wide).toContain("350 output");
    const rendered = wide.trimEnd().split("\n");
    const sidebar = rendered.map((line) => line.slice(80).trim());
    expect(sidebar).toContain("1,000 tokens");
    expect(sidebar).toContain("25.0% context");
    expect(sidebar).toContain("40% cached");
    expect(sidebar.slice(-5).join("")).toContain(process.cwd());
    expect(sidebar.at(-2)).toContain("main");
    expect(rendered.at(-1)).toContain("1,000 tokens · 25.0% context · 40% cached");
    expect(wide).toContain("Cache read 360");
    expect(wide).toContain("Cache write 20");
    expect(wide).toContain("MCP · 1/2 connected");
    expect(wide).not.toContain("docs · connected");
    const rows = wide.split("\n");
    const row = rows.findIndex((line) => line.includes("MCP ·"));
    await ui.mockMouse.click(rows[row]!.indexOf("MCP ·"), row);
    await ui.waitForFrame(
      (frame) => frame.includes("docs · connected") && frame.includes("files · disconnected"),
      { maxPasses: 100 },
    );
  } finally {
    await ui.dispose();
  }
});

test("slash and provider pickers navigate beyond the first page and filter by ID", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  let selected = "";
  const ui = await testRender(
    () => (
      <App
        agent={agent}
        modelLabel="fixture"
        onCommand={async (command, _arg, ui) => {
          if (command === "connect")
            selected = await ui.choose(
              "Connect provider",
              "Search by name or ID",
              Array.from({ length: 130 }, (_, i) => ({
                name: `Provider ${i}`,
                value: `id-${i}`,
                description: `id-${i}`,
              })),
            );
          return undefined;
        }}
      />
    ),
    { width: 72, height: 22 },
  );
  try {
    await ui.mockInput.typeText("/");
    await ui.mockInput.pressKey("END");
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("› /exit");
    await ui.mockInput.pressKey("HOME");
    await ui.mockInput.pressEnter();
    await ui.waitForFrame((frame) => frame.includes("Connect provider"), { maxPasses: 100 });
    await ui.mockInput.pressKey("END");
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("› Provider 129");
    await ui.mockInput.typeText("id-127");
    await ui.flush();
    expect(ui.captureCharFrame()).toContain("1/1");
    await ui.mockInput.pressEnter();
    await ui.waitFor(() => selected === "id-127", { maxPasses: 100 });
  } finally {
    await ui.dispose();
  }
});

test("processing shows an interrupt hint and Escape cancels the active task", async () => {
  const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
  let release!: () => void;
  agent.run = () =>
    new Promise<string>((resolve) => {
      release = () => resolve("");
    });
  agent.abort = () => release?.();
  const ui = await testRender(() => <App agent={agent} modelLabel="fixture" />, { width: 65, height: 22 });
  try {
    await ui.mockInput.typeText("Work");
    await ui.mockInput.pressEnter();
    const frame = await ui.waitForFrame((value) => value.includes("Processing · Esc interrupt"), {
      maxPasses: 100,
    });
    expect(frame).toContain("Thinking…");
    expect(frame).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Processing/);
    await ui.mockInput.pressEscape();
    await Bun.sleep(50);
    await ui.waitForFrame((value) => value.includes("Ready") && !value.includes("Processing"), {
      maxPasses: 100,
    });
  } finally {
    release?.();
    await ui.dispose();
  }
});
