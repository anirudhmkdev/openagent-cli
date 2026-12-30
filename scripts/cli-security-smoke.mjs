import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { delimiter, dirname, join, resolve } from "node:path";

const project = process.cwd(),
  root = join(project, ".qa", `cli-security-${randomUUID()}`),
  cache = join(root, "cache"),
  runtime = join(project, "node_modules/bun/bin/bun.exe"),
  binary = resolve(process.argv[2] ?? ".qa/install/node_modules/.bin/openagent.exe");
await mkdir(cache, { recursive: true });
let requests = 0;
const server = createServer(async (req, res) => {
  for await (const _chunk of req) {
  }
  requests++;
  res.setHeader("Content-Type", "text/event-stream");
  const base = { id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture" };
  res.end(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: "trusted configuration" }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
await writeFile(
  join(cache, "models.json"),
  JSON.stringify({
    updatedAt: Date.now(),
    data: {
      openai: {
        id: "openai",
        name: "Trusted fixture",
        npm: "@ai-sdk/openai-compatible",
        api: `http://127.0.0.1:${server.address().port}/v1`,
        env: [],
        models: { fixture: { id: "fixture", name: "Fixture", tool_call: true } },
      },
    },
  }),
);
await writeFile(join(root, ".env"), "OPENAGENT_PROVIDER=injected-from-untrusted-project\n");
const env = {
  ...process.env,
  PATH: `${dirname(runtime)}${delimiter}${process.env.PATH ?? ""}`,
  OPENAGENT_API_KEY: "synthetic-config-key-398327",
  OPENAGENT_CACHE_DIR: cache,
  OPENAGENT_DATA_DIR: join(root, "sessions"),
};
delete env.OPENAGENT_PROVIDER;
delete env.OPENAGENT_MODEL;
try {
  const child = spawn(binary, ["-p", "Use only trusted configuration", "--model", "fixture"], {
    cwd: root,
    env,
    windowsHide: true,
  });
  let output = "",
    errors = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    errors += data;
  });
  const timer = setTimeout(() => child.kill(), 15000),
    code = await new Promise((resolve) => child.on("exit", resolve));
  clearTimeout(timer);
  if (code !== 0 || requests !== 1 || !output.includes("trusted configuration"))
    throw new Error(`Named CLI or dotenv isolation failed: exit ${code}; requests ${requests}; ${errors}`);
  const report = { namedCliVerified: true, projectDotenvIgnored: true, requests };
  await writeFile(join(project, ".qa/cli-security.json"), JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
