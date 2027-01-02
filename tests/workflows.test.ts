import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { childEnvironment } from "../src/core/process";
import { Workspace } from "../src/core/workspace";
import { diagnose } from "../src/debugging/diagnosis";
import { changes, review } from "../src/review/reviewer";
import { streamResponse } from "./fixtures/protocol";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function temp() {
  const root = await mkdtemp(join(tmpdir(), "oa-workflows-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}
function endpoint(steps: Parameters<typeof streamResponse>[0][]) {
  const requests: any[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = await req.json();
      requests.push(body);
      return streamResponse(steps[requests.length - 1] ?? "Finished.");
    },
  });
  cleanups.push(() => server.stop(true));
  const baseURL = `http://127.0.0.1:${server.port}/v1`;
  return { model: createOpenAICompatible({ name: "fixture", baseURL })("fixture"), requests, baseURL };
}
function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, windowsHide: true });
  if (result.exitCode !== 0) throw Error(result.stderr.toString());
  return result.stdout.toString();
}
function write(path: string, content: string) {
  return { name: "write", input: { path, content } };
}
async function cli(root: string, baseURL: string, ...args: string[]) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      resolve("src/cli.ts"),
      "--provider",
      "compatible",
      "--base-url",
      baseURL,
      "--model",
      "fixture",
      "--json",
      ...args,
    ],
    {
      cwd: root,
      env: {
        ...childEnvironment(),
        OPENAGENT_API_KEY: "local-test-secret",
        OPENAGENT_DATA_DIR: join(root, ".openagent", "sessions"),
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code) throw Error(err + out.slice(-800));
  return out
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}
test("debug executes a real passing baseline, requests regression coverage, records red and green", async () => {
  const root = await temp();
  await writeFile(join(root, "price.ts"), "export const price=41;");
  const { baseURL, requests } = endpoint([
    write(
      "price.test.ts",
      'import {expect,test} from "bun:test";import {price} from "./price";test("price",()=>expect(price).toBe(42));',
    ),
    "Test added.",
    write("price.ts", "export const price=42;"),
    "Repaired.",
  ]);
  const exe = process.execPath.replaceAll("'", "''");
  const cmd =
    process.platform === "win32"
      ? `if (Test-Path price.test.ts) { & '${exe}' test price.test.ts; exit $LASTEXITCODE }`
      : `if [ -f price.test.ts ]; then '${exe}' test price.test.ts; fi`;
  const events = await cli(
    root,
    baseURL,
    "debug",
    "wrong price",
    "--repro",
    cmd,
    "--allow",
    "--sandbox",
    "host",
  );
  const report = events.findLast((event: any) => event.type === "report").report;
  expect(report.status).toBe("verified");
  expect(report.debug.baseline[0].exitCode).toBe(0);
  expect(report.checks.map((c: any) => c.exitCode === 0)).toEqual([false, true]);
  expect(report.debug.regressionFiles).toEqual(["price.test.ts"]);
  expect(requests[0].messages[0].content).toContain("failing regression test only");
  expect(requests[2].messages[0].content).toContain("A failure was reproduced");
  expect(requests[2].messages.at(-1).content).toContain("Regression reproduced");
}, 30000);
test("debug blocks early production edits and does not claim success for a passing regression", async () => {
  for (const path of ["src.ts", "src.test.ts"]) {
    const root = await temp();
    const { model } = endpoint([write(path, "incorrect"), "done"]);
    const agent = new Agent({
      root,
      model,
      policy: new Policy("build", "auto"),
      emit: () => {},
      persist: false,
      command: async () => ({ exitCode: 0 }),
    });
    await expect(agent.run("fix", { repro: "test" })).rejects.toThrow("not reproduced");
    expect(agent.session.lastReport?.status).toBe("failed");
    expect(await Bun.file(join(root, "src.ts")).exists()).toBe(false);
  }
});
test("repeated failures stop debug retries and report baseline frames", async () => {
  const root = await temp();
  const { model } = endpoint(["done", "done", "done"]);
  const agent = new Agent({
    root,
    model,
    policy: new Policy("build", "auto"),
    emit: () => {},
    persist: false,
    verification: { commands: ["test"], maxRetries: 3 },
    command: async () => ({
      exitCode: 1,
      output: "TypeError: unexpected input\n    at parse (src/price.ts:15:2)",
    }),
  });
  await expect(agent.run("fix", {})).rejects.toThrow("Repeated failure");
  const debug = agent.session.lastReport!.debug!;
  expect(debug.diagnoses.map((d) => d.origin)).toEqual(["baseline", "repeated", "repeated"]);
  expect(debug.diagnoses[0]!.frames[0]).toEqual({ path: "src/price.ts", line: 15, column: 2 });
  expect(agent.session.lastReport?.repairs).toBe(1);
});
test("diagnosis recognizes Python traces, dependencies, compilation and CI", () => {
  const diag = (output: string) =>
    diagnose({ command: "test", attempt: 0, output, durationMs: 1, exitCode: 1 });
  expect(diag('File "job.py", line 23\nModuleNotFoundError: no module named xyz').frames[0]?.line).toBe(23);
  expect(diag("npm ERR! ERESOLVE dependency conflict").category).toBe("dependency");
  expect(diag("hello.ts(3,4): error TS2322").category).toBe("compile");
  expect(diag("::error::workflow step failed").category).toBe("ci");
});
test("review separates staged, base, working tree and untracked changes without editing or invoking hooks", async () => {
  const root = await temp(),
    ws = new Workspace(root);
  git(root, "init", "-b", "feature");
  await ws.write("example.ts", "export const rate=1;\n");
  git(root, "add", "example.ts");
  git(root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture");
  const base = git(root, "rev-parse", "HEAD").trim();
  await ws.write("example.ts", "export const rate=0;\n");
  git(root, "add", "example.ts");
  await ws.write("example.ts", "export const rate=-1;\n");
  await ws.write("new.ts", "export const cost=0;\n");
  await writeFile(join(root, ".env"), "SECRET=not-for-review");
  await Bun.write(
    join(root, ".openagent/config.json"),
    JSON.stringify({ hooks: { beforeTask: ["exit 1"] } }),
  );
  const before = git(root, "status", "--porcelain");
  const staged = await changes(ws, { staged: true });
  expect(staged.files).toHaveLength(1);
  expect(staged.files[0]?.diff).toContain("rate=0");
  const compared = await changes(ws, { base });
  expect(compared.files.map((f) => f.path)).toEqual(["example.ts", "new.ts"]);
  expect(compared.files[0]?.diff).toContain("rate=-1");
  expect(JSON.stringify(compared)).not.toContain("not-for-review");
  await expect(changes(ws, { base: "--output=bad" })).rejects.toThrow("branch name");
  await expect(changes(ws, { staged: true, base })).rejects.toThrow("Choose");
  const finding = {
    path: "example.ts",
    line: 1,
    severity: "high",
    explanation: "Zero rate",
    suggestion: "Use a positive rate",
  };
  const { baseURL, requests } = endpoint([JSON.stringify([finding])]);
  const result = await cli(root, baseURL, "review", "--staged", "--allow");
  expect(result[0].findings).toEqual([finding]);
  expect(requests[0].tools).toBeUndefined();
  expect(git(root, "status", "--porcelain")).toBe(before);
  expect(await ws.read("example.ts")).toContain("rate=-1");
  const bad = endpoint([JSON.stringify([{ ...finding, line: 999 }]), "not json"]);
  await expect(review(bad.model, staged.files)).rejects.toThrow("outside");
  await expect(review(bad.model, staged.files)).rejects.toThrow("invalid");
}, 25000);
