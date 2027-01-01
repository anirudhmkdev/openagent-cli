import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { streamResponse } from "../tests/fixtures/protocol";

const cli = resolve(process.argv[2] ?? ".qa/install/node_modules/@openagent/cli/bin/openagent.mjs"),
  root = join(process.cwd(), ".qa", `installed-task-${crypto.randomUUID()}`),
  sessions = join(root, ".openagent", "sessions");
await mkdir(root, { recursive: true });
await writeFile(join(root, "answer.txt"), "41");
await writeFile(
  join(root, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
);
await Bun.write(
  join(root, ".openagent/config.json"),
  JSON.stringify({
    lsp: true,
    mcp: {
      fixture: { command: process.execPath, args: [join(process.cwd(), "tests/fixtures/mcp-server.ts")] },
    },
    hooks: { afterEdit: ["echo hook-ok"] },
  }),
);
let step = 0,
  childCalls = 0,
  validated = false;
const bodies: any[] = [];
const steps = [
  { name: "read", input: { path: "answer.txt" } },
  { name: "edit", input: { path: "answer.txt", oldText: "41", newText: "42" } },
  {
    name: "bash",
    input: { command: process.platform === "win32" ? "Get-Content answer.txt" : "cat answer.txt" },
  },
  { name: "read", input: { path: "answer.txt" } },
  { name: "write", input: { path: "bad.ts", content: "const value: string = 123;\n" } },
  { name: "edit", input: { path: "bad.ts", oldText: "123", newText: '"ok"' } },
  { name: "mcp_fixture_echo", input: { text: "installed MCP verified" } },
  { name: "subagent", input: { task: "Explore independently" } },
  { name: "codebase_map", input: {} },
  { name: "todo", input: { items: [{ text: "Verify installed task", status: "done" }] } },
];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = await req.json();
    bodies.push(body);
    if (body.messages.at(-1)?.content === "Explore independently") {
      childCalls++;
      return streamResponse("Child explored.");
    }
    if (step === 5) {
      const results = body.messages
        .filter((m: any) => m.role === "tool")
        .map((m: any) => {
          try {
            return JSON.parse(m.content);
          } catch {
            return m.content;
          }
        });
      validated = results.some((r: any) => r?.validation?.diagnostics?.some((d: any) => d.code === 2322));
      if (!validated) return new Response("Diagnostics did not reach the model", { status: 400 });
    }
    if (step < steps.length) return streamResponse(steps[step++]!);
    return streamResponse("Installed workflow verified.");
  },
});
async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      OPENAGENT_DATA_DIR: sessions,
      OPENAGENT_CACHE_DIR: join(root, ".openagent", "cache"),
      OPENAGENT_TRUST_HOST_EXTENSIONS: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const timer = setTimeout(() => child.kill(), 60000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`Installed CLI exited ${code}: ${stderr}\n${stdout.slice(-1500)}`);
    return stdout;
  } finally {
    clearTimeout(timer);
  }
}
try {
  const common = [
    "--provider",
    "compatible",
    "--model",
    "fixture",
    "--base-url",
    `http://localhost:${server.port}/v1`,
    "--allow",
    "--sandbox",
    "host",
    "--json",
  ];
  const stdout = await run(["-p", "Read, edit, run and verify the task", ...common]);
  if ((await Bun.file(join(root, "answer.txt")).text()) !== "42")
    throw new Error("Installed agent did not edit the fixture.");
  if (!(await Bun.file(join(root, "bad.ts")).text()).includes('"ok"'))
    throw new Error("Installed diagnostics repair failed.");
  const files = await readdir(sessions),
    id = files.find((f) => f.endsWith(".json"))!.slice(0, -5);
  await run([
    "-p",
    "Follow up with retained history",
    "--resume",
    id,
    "--allow",
    "--sandbox",
    "host",
    "--json",
  ]);
  if (!JSON.stringify(bodies.at(-1).messages).includes("Read, edit, run"))
    throw new Error("Resume lost conversation history.");
  const report = {
    cli,
    taskVerified: true,
    diagnosticsInModel: validated,
    childCalls,
    resumeVerified: true,
    toolCalls: stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((e) => e.type === "tool-call")
      .map((e) => e.tool),
  };
  await Bun.write(".qa/install-verification.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  server.stop(true);
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
