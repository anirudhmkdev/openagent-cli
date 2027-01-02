import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import xterm from "@xterm/headless";
import pty from "node-pty";

const project = process.cwd(),
  root = join(project, ".qa", `tui-auth-${randomUUID()}`),
  runtime = join(project, "node_modules/bun/bin/bun.exe"),
  cli = join(project, "bin/openagent.mjs"),
  provider = `qa-tui-${randomUUID()}`,
  secret = `synthetic-tui-key-${randomUUID()}`;
await mkdir(root, { recursive: true });
const screen = new xterm.Terminal({ cols: 110, rows: 32, allowProposedApi: true });
const env = {
  ...process.env,
  OPENAGENT_DATA_DIR: join(root, "sessions"),
  OPENAGENT_CACHE_DIR: join(root, "cache"),
};
delete env.OPENAGENT_API_KEY;
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${secret}`) {
    res.writeHead(401).end();
    return;
  }
  const body = await new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(JSON.parse(data)));
  });
  if (!body.stream) {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "title",
        object: "chat.completion",
        created: 1,
        model: "verified-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Credential restart check" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 45, completion_tokens: 8, total_tokens: 53 },
      }),
    );
    return;
  }
  const chunk = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "verified-model" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { content: "Restart verified." }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 45, completion_tokens: 8, total_tokens: 53 } })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
await mkdir(env.OPENAGENT_CACHE_DIR);
await writeFile(
  join(env.OPENAGENT_CACHE_DIR, "models.json"),
  JSON.stringify({
    updatedAt: Date.now(),
    data: {
      [provider]: {
        name: "Restart fixture",
        npm: "@ai-sdk/openai-compatible",
        api: `http://127.0.0.1:${server.address().port}/v1`,
        env: [],
        models: { fixture: { tool_call: true, limit: { context: 4096 } } },
      },
    },
  }),
);
let terminal;
let raw = "",
  stage = "boot",
  finished = false;
const frame = () =>
  Array.from(
    { length: screen.rows },
    (_, i) => screen.buffer.active.getLine(i)?.translateToString(true) ?? "",
  ).join("\n");
const credential = async (expected) => {
  const child = spawn(
    runtime,
    [
      "--no-env-file",
      "-e",
      'const text=await Bun.secrets.get({service:"OpenAgent",name:process.env.OPENAGENT_QA_PROVIDER});console.log(process.env.OPENAGENT_QA_EXPECTED ? !!text && JSON.parse(text).key===process.env.OPENAGENT_QA_EXPECTED : text===null)',
    ],
    {
      cwd: project,
      env: { ...env, OPENAGENT_QA_PROVIDER: provider, OPENAGENT_QA_EXPECTED: expected ?? "" },
      windowsHide: true,
    },
  );
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  await new Promise((resolve) => child.on("exit", resolve));
  if (!output.includes("true")) throw new Error("OS credential store verification failed.");
};
async function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (error) {
    try {
      terminal.kill();
    } catch {}
  }
  try {
    const cleanup = spawn(runtime, ["--no-env-file", cli, "logout", provider], {
      cwd: project,
      env,
      windowsHide: true,
      stdio: "ignore",
    });
    await new Promise((resolve) => cleanup.on("exit", resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (cleanupError) {
    error ??= cleanupError;
  }
  server.close();
  screen.dispose();
  if (error) console.error(error);
  process.exit(error ? 1 : 0);
}
const timer = setTimeout(() => finish(new Error(`TUI auth timed out at ${stage}\n${frame()}`)), 35000);
function launch() {
  terminal = pty.spawn(runtime, ["--no-env-file", cli, "--cwd", root], {
    cwd: project,
    env,
    cols: 110,
    rows: 32,
  });
  terminal.onData((data) => {
    raw += data;
    screen.write(data, () => {
      void inspect().catch(finish);
    });
  });
  terminal.onExit(() => {
    if (stage === "exit") {
      stage = "restart";
      screen.reset();
      launch();
    } else if (stage === "complete") void finish();
    else if (!finished) void finish(new Error(`TUI exited at ${stage}`));
  });
}
launch();
async function inspect() {
  const view = frame();
  if (stage === "boot" && view.includes("Ask anything")) {
    stage = "picker";
    terminal.write("/connect\r");
    return;
  }
  if (stage === "picker" && view.includes("Connect provider") && view.includes("Restart fixture")) {
    stage = "filter";
    terminal.write(provider);
    return;
  }
  if (stage === "filter" && view.includes("1/1 ·") && view.includes("Restart fixture")) {
    stage = "secret";
    terminal.write("\r");
    return;
  }
  if (stage === "secret" && view.includes("Type or paste your key")) {
    stage = "masked";
    terminal.write(`\u001b[200~${secret}\u001b[201~`);
    return;
  }
  if (stage === "masked" && view.includes("••")) {
    if (raw.includes(secret)) throw new Error("Key appeared in terminal output.");
    stage = "save";
    terminal.write("\r");
    return;
  }
  if (stage === "save" && view.includes("Credential saved securely")) {
    stage = "verify";
    await credential(secret);
    const files = await readdir(join(root, "sessions"));
    for (const name of files) {
      const value = await readFile(join(root, "sessions", name), "utf8");
      if (value.includes(secret)) throw new Error("Key appeared in session history.");
    }
    stage = "exit";
    terminal.write("/exit\r");
    return;
  }
  if (stage === "restart" && view.includes("Ask anything") && view.includes(`${provider} · saved`)) {
    stage = "request";
    terminal.write("Verify saved key\r");
    return;
  }
  if (
    stage === "request" &&
    view.includes("Restart verified.") &&
    view.includes("verified-model") &&
    view.includes("Ready")
  ) {
    if (raw.includes(secret)) throw new Error("Key leaked after restart.");
    stage = "manage";
    terminal.write("/connect\r");
    return;
  }
  if (stage === "manage" && view.includes("Restart fixture · API key · saved")) {
    stage = "actions";
    terminal.write("\r");
    return;
  }
  if (
    stage === "actions" &&
    view.includes("Use saved credential") &&
    view.includes("Remove saved credential")
  ) {
    stage = "disconnect";
    terminal.write("3");
    return;
  }
  if (stage === "disconnect" && view.includes("Remove saved credential?")) {
    stage = "confirm";
    terminal.write("1");
    return;
  }
  if (stage === "confirm" && view.includes("Removed the saved credential")) {
    stage = "cleanup";
    await credential();
    for (const name of await readdir(join(root, "sessions"))) {
      if ((await readFile(join(root, "sessions", name), "utf8")).includes(secret))
        throw new Error("Key persisted in session data or settings.");
    }
    const report = {
      realTerminal: true,
      searchablePicker: true,
      savedCredentialManagement: true,
      hiddenInput: true,
      osCredentialSaved: true,
      authenticatedAfterRestart: true,
      sessionSecretAbsent: true,
      osCredentialDeleted: true,
    };
    await writeFile(join(project, ".qa/tui-auth-verification.json"), JSON.stringify(report, null, 2));
    console.log(report);
    stage = "complete";
    terminal.write("/exit\r");
  }
}
