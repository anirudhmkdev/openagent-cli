import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import xterm from "@xterm/headless";
import pty from "node-pty";

const { Terminal } = xterm,
  project = process.cwd(),
  root = join(project, ".qa", `terminal-${randomUUID()}`),
  runtime = join(project, "node_modules/bun/bin/bun.exe"),
  cache = join(root, ".openagent", "cache"),
  sessions = join(root, ".openagent", "sessions");
await mkdir(cache, { recursive: true });
await writeFile(join(root, "answer.txt"), "41");
await writeFile(join(root, "math.ts"), "export function add(a,b) { return a+b; }\n");
await writeFile(
  join(root, "AGENTS.md"),
  "Project fixture instructions: verify files before claiming success.",
);
let step = 0,
  calls = 0,
  instructionsSeen = false,
  mentionsSeen = false,
  questionAnswered = false,
  summaryCalled = false;
const tools = [
  { name: "read", input: { path: "answer.txt" } },
  { name: "edit", input: { path: "answer.txt", oldText: "41", newText: "42" } },
  {
    name: "bash",
    input: {
      command:
        process.platform === "win32"
          ? "Get-Content answer.txt; if ($env:OPENAGENT_API_KEY) { throw 'credential leaked to command' }"
          : 'cat answer.txt; test -z "$OPENAGENT_API_KEY"',
    },
  },
  { name: "read", input: { path: "answer.txt" } },
  { name: "ask_user", input: { question: "Is the terminal fixture ready?" } },
];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  calls++;
  const history = JSON.stringify(body.messages);
  instructionsSeen ||= history.includes("Project fixture instructions");
  mentionsSeen ||= history.includes("export function add");
  questionAnswered ||= history.includes("Yes");
  const summarizing = history.includes("Summarize this coding conversation for continuation");
  if (!body.stream && history.includes("Write a short, specific session title")) {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "title",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Fix answer and verify @math.ts" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 45, completion_tokens: 8, total_tokens: 53 },
      }),
    );
    return;
  }
  if (!body.stream) {
    summaryCalled = true;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "summary",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "The fixture task edited answer.txt to 42 and verified it. The user answered Yes.",
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }),
    );
    return;
  }
  const followup = body.messages.at(-1)?.content?.includes?.("Continue with the selected model");
  if (summarizing) summaryCalled = true;
  const next = !followup && !summarizing ? tools[step++] : undefined;
  const delta = next
    ? {
        tool_calls: [
          {
            index: 0,
            id: randomUUID(),
            type: "function",
            function: { name: next.name, arguments: JSON.stringify(next.input) },
          },
        ],
      }
    : {
        content: summarizing
          ? "The task edited answer.txt to 42 and verified it. The user answered Yes."
          : followup
            ? "Followup verified."
            : "Terminal workflow verified.",
        ...(!summarizing && !followup
          ? { reasoning_content: "Compare the file with the requested value." }
          : {}),
      };
  const base = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "fixture" };
  res.setHeader("Content-Type", "text/event-stream");
  res.end(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: next ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 40 }, completion_tokens_details: { reasoning_tokens: 3 } } })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
await writeFile(
  join(cache, "models.json"),
  JSON.stringify({
    updatedAt: Date.now(),
    data: {
      fixture: {
        id: "fixture",
        name: "Fixture Provider",
        npm: "@ai-sdk/openai-compatible",
        api: baseURL,
        env: [],
        models: {
          fixture: {
            id: "fixture",
            name: "Fixture Coder",
            tool_call: true,
            limit: { context: 32000, output: 4096 },
            cost: { input: 1, output: 2 },
            modalities: { output: ["text"] },
          },
        },
      },
    },
  }),
);
const screen = new Terminal({ cols: 110, rows: 32, allowProposedApi: true });
const terminal = pty.spawn(
  runtime,
  [
    join(project, "bin/openagent.mjs"),
    "--cwd",
    root,
    "--provider",
    "fixture",
    "--model",
    "fixture",
    "--sandbox",
    "host",
  ],
  {
    cols: 110,
    rows: 32,
    cwd: project,
    env: {
      ...process.env,
      OPENAGENT_DATA_DIR: sessions,
      OPENAGENT_CACHE_DIR: cache,
      OPENAGENT_API_KEY: "synthetic-terminal-key-492718",
    },
  },
);
let questionSent = false,
  deletedId;
let stage = "boot",
  all = "",
  lastPermission = "",
  mouseUsed = false,
  permissionCount = 0,
  exitRequested = false;
const commands = [];
const send = (text) => {
  commands.push(text);
  terminal.write(`${text}\r`);
};
const frame = () =>
  Array.from(
    { length: screen.rows },
    (_, i) => screen.buffer.active.getLine(i)?.translateToString(true) ?? "",
  ).join("\n");
const timer = setTimeout(
  () => finish(new Error(`Terminal workflow timed out at ${stage}\n${frame()}`)),
  45000,
);
async function inspect() {
  const view = frame(),
    lines = view.split("\n");
  if (!view.includes("Permission required")) lastPermission = "";
  if (stage === "boot" && view.includes("Ask anything")) {
    stage = "remember";
    send("/remember Use small, focused tests.");
    return;
  }
  if (stage === "remember" && view.includes("Remembered in this project")) {
    stage = "memory";
    send("/memory");
    return;
  }
  if (stage === "memory" && view.includes("Use small, focused tests.")) {
    const note = lines.find((line) => line.includes("Use small, focused tests."))?.match(/[0-9a-f-]{36}/i);
    if (!note) return;
    stage = "forget";
    send(`/forget ${note[0]}`);
    return;
  }
  if (stage === "forget" && view.includes("Forgot project memory")) {
    stage = "mention";
    terminal.write("Fix answer and verify @ma\t");
    return;
  }
  if (stage === "mention" && view.includes("Fix answer and verify @math.ts")) {
    stage = "run";
    terminal.write("\r");
    return;
  }
  if (stage === "run" && view.includes("Permission required")) {
    const row = lines.findIndex((line) => line.includes("Permission required")),
      signature = lines.slice(row + 1, row + 3).join("|");
    if (signature !== lastPermission) {
      lastPermission = signature;
      permissionCount++;
      if (!mouseUsed) {
        const target = lines.findIndex((line) => line.includes("Allow once")),
          column = lines[target].indexOf("Allow once") + 2;
        mouseUsed = true;
        terminal.write(`\u001b[<0;${column};${target + 1}M\u001b[<0;${column};${target + 1}m`);
      } else terminal.write("2");
    }
    return;
  }
  if (stage === "run" && view.includes("Your input")) {
    if (!questionSent) {
      questionSent = true;
      terminal.write("Yes\r");
    }
    return;
  }
  if (stage === "run" && view.includes("Terminal workflow verified.") && view.includes("○ Ready")) {
    if (
      !view.includes("+ 1 thought") ||
      !view.includes("tok/s") ||
      !view.includes("40% cached") ||
      !view.includes("0.3% context")
    )
      return;
    if (
      view.indexOf("+ 1 thought") > view.indexOf("Terminal workflow verified.") ||
      view.indexOf("Terminal workflow verified.") > view.indexOf("tok/s")
    )
      throw new Error("Unexpected thought, reply and metadata order.");
    stage = "saving-reply";
    await writeFile(join(project, ".qa/terminal-reply.txt"), view);
    stage = "thought";
    const row = lines.findIndex((line) => line.includes("+ 1 thought"));
    const col = lines[row].indexOf("+ 1 thought") + 1;
    terminal.write(`\u001b[<0;${col};${row + 1}M\u001b[<0;${col};${row + 1}m`);
    return;
  }
  if (stage === "thought" && view.includes("Compare the file with the requested value.")) {
    stage = "usage";
    setTimeout(() => send("/usage"), 100);
    return;
  }
  if (stage === "usage" && view.includes("USAGE") && view.includes("○ Ready")) {
    stage = "map";
    send("/map");
    return;
  }
  if (stage === "map" && view.includes("Project map")) {
    stage = "context";
    send("/context");
    return;
  }
  if (stage === "context" && view.includes("Context estimate")) {
    stage = "impact";
    send("/impact add");
    return;
  }
  if (stage === "impact" && view.includes("math.ts") && view.includes("references")) {
    stage = "provider";
    send("/models");
    return;
  }
  if (stage === "provider" && view.includes("Choose provider")) {
    stage = "model";
    terminal.write("\r");
    return;
  }
  if (stage === "model" && view.includes("Choose model")) {
    stage = "selected";
    terminal.write("\r");
    return;
  }
  if (stage === "selected" && view.includes("Selected fixture/fixture")) {
    stage = "followup";
    send("Continue with the selected model.");
    return;
  }
  if (stage === "followup" && view.includes("Followup verified.") && view.includes("○ Ready")) {
    stage = "account-provider";
    send("/models");
    return;
  }
  if (stage === "account-provider" && view.includes("Choose provider")) {
    stage = "account-model";
    terminal.write("4");
    return;
  }
  if (stage === "account-model" && view.includes("Your input")) {
    stage = "account-selected";
    terminal.write("fixture-subscription\r");
    return;
  }
  if (stage === "account-selected" && view.includes("Selected chatgpt/fixture-subscription")) {
    stage = "account-back";
    send("/model fixture/fixture");
    return;
  }
  if (
    stage === "account-back" &&
    view.lastIndexOf("Selected fixture/fixture") > view.lastIndexOf("Selected chatgpt/fixture-subscription")
  ) {
    stage = "compact";
    send("/compact");
    return;
  }
  if (stage === "compact" && view.includes("Conversation compacted")) {
    stage = "checkpoint";
    send("/checkpoint terminal checkpoint");
    return;
  }
  if (stage === "checkpoint" && view.includes("Checkpoint") && view.includes("created.")) {
    stage = "undo";
    send("/undo");
    return;
  }
  if (stage === "undo" && view.includes("Restore checkpoint?")) {
    stage = "undo-confirmed";
    terminal.write("1");
    return;
  }
  if (stage === "undo-confirmed" && view.includes("Restored")) {
    stage = "checking-undo";
    if ((await readFile(join(root, "answer.txt"), "utf8")) !== "41")
      throw new Error("Terminal undo did not restore the file.");
    stage = "new";
    send("/new");
    return;
  }
  if (stage === "new" && view.includes("New session ×") && view.includes("Ask anything")) {
    stage = "closed";
    const col = lines[0].indexOf("×") + 1;
    terminal.write(`\u001b[<0;${col};1M\u001b[<0;${col};1m`);
    return;
  }
  if (
    stage === "closed" &&
    lines[0].includes("Fix answer") &&
    !lines[0].includes("New session") &&
    lines[0].includes("Ready")
  ) {
    stage = "sessions";
    send("/sessions");
    return;
  }
  if (stage === "sessions" && view.includes("List and resume")) {
    stage = "resume-picker";
    terminal.write("1");
    return;
  }
  if (stage === "resume-picker" && view.includes("Resume session")) {
    if (!view.includes("Fix answer and verify @math.ts")) return;
    stage = "resumed";
    terminal.write(view.includes("› 1 Fix answer") ? "1" : "2");
    return;
  }
  if (stage === "resumed" && view.includes("Resumed")) {
    stage = "reading-sessions";
    stage = "reading-sessions";
    for (const file of await readdir(sessions)) {
      if (file.endsWith(".json")) {
        const session = JSON.parse(await readFile(join(sessions, file), "utf8"));
        if (session.id && session.messages?.length) deletedId = session.id;
      }
    }
    stage = "delete";
    send("/delete-session");
    return;
  }
  if (stage === "delete" && view.includes("Delete session?")) {
    stage = "deleted";
    terminal.write("1");
    return;
  }
  if (stage === "deleted" && view.includes("Session deleted.")) {
    stage = "checking-deletion";
    stage = "checking-deletion";
    if (!deletedId || (await readdir(sessions)).includes(`${deletedId}.json`))
      throw new Error("Session deletion did not remove saved history.");
    stage = "exit";
    exitRequested = true;
    terminal.write("\u0003");
  }
}
terminal.onData((data) => {
  all += data;
  screen.write(data, () => {
    void inspect().catch(finish);
  });
});
terminal.onExit(() => {
  if (exitRequested) void finish();
  else void finish(new Error(`Terminal exited at ${stage}`));
});
let finishing = false;
async function finish(error) {
  if (finishing) return;
  finishing = true;
  clearTimeout(timer);
  try {
    await writeFile(join(project, ".qa/terminal-workflow.ansi"), all);
    await writeFile(join(project, ".qa/terminal-workflow-frame.txt"), frame());
    if (error) throw error;
    if (!instructionsSeen || !mentionsSeen || !questionAnswered || !summaryCalled || !mouseUsed)
      throw new Error("A required terminal interaction was not observed.");
    const report = {
      realTerminal: true,
      calls,
      instructionsSeen,
      mentionsSeen,
      questionAnswered,
      summaryCalled,
      mousePermissionVerified: mouseUsed,
      permissionPrompts: permissionCount,
      commands,
      undoVerified: true,
      sessionDeleteVerified: true,
      thoughtExpanded: true,
      newTabClosed: true,
    };
    await writeFile(join(project, ".qa/terminal-workflow.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    if (error) terminal.kill();
    screen.dispose();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    process.exit(process.exitCode ?? 0);
  }
}
