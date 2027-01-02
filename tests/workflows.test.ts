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
      ...(baseURL ? ["--provider", "compatible", "--base-url", baseURL, "--model", "fixture"] : []),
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

test("review fix preview leaves the checkout unchanged and approved edit passes real checks", async () => {
  const root = await temp(),
    ws = new Workspace(root);
  git(root, "init", "-b", "feature");
  await ws.write("price.ts", "export const price = 40;\n");
  await ws.write("bun.lock", "{}");
  await ws.write("check.ts", 'import { price } from "./price"; if (price !== 42) process.exit(1);');
  await ws.write("package.json", JSON.stringify({ scripts: { test: "bun check.ts" } }));
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  await ws.write("price.ts", "export const price = 41;\n");
  const finding = {
    path: "price.ts",
    line: 1,
    severity: "medium",
    explanation: "Incorrect price.",
    suggestion: "Use 42.",
  };
  const { baseURL } = endpoint([
    JSON.stringify([finding]),
    JSON.stringify({ before: "export const price = 41;", after: "export const price = 42;" }),
  ]);
  const [preview] = await cli(root, baseURL, "review-fix", "--finding", "price.ts:1");
  expect(preview.diff).toContain("+export const price = 42;");
  expect(await ws.read("price.ts")).toContain("41");
  const planPath = join(root, ".openagent", "preview.json");
  await Bun.write(planPath, JSON.stringify(preview));
  const [report] = await cli(root, baseURL, "apply-review", planPath, "--allow", "--sandbox", "host");
  expect(report.status).toBe("verified");
  expect(report.checks[0].exitCode).toBe(0);
  expect(await ws.read("price.ts")).toContain("42");
  const { applyFix } = await import("../src/review/fix");
  await expect(applyFix(ws, preview.plan)).rejects.toThrow("file changed");
}, 30000);

test("affected workspace checks include declared dependents and fall back for root config", async () => {
  const root = await temp(),
    ws = new Workspace(root);
  const { affectedChecks } = await import("../src/workflows/affected");
  await ws.write(
    "package.json",
    JSON.stringify({ workspaces: ["packages/*"], scripts: { test: "echo root" } }),
  );
  await ws.write("bun.lock", "{}");
  await ws.write(
    "packages/core/package.json",
    JSON.stringify({ name: "core", scripts: { test: "echo core" } }),
  );
  await ws.write(
    "packages/web/package.json",
    JSON.stringify({ name: "web", dependencies: { core: "workspace:*" }, scripts: { test: "echo web" } }),
  );
  await ws.write(
    "packages/other/package.json",
    JSON.stringify({ name: "other", scripts: { test: "echo other" } }),
  );
  await ws.write("packages/core/index.ts", "export const example = 1;");
  await ws.write("packages/web/index.ts", "export const web = true;");
  const plan = await affectedChecks(ws, ["packages/core/index.ts"]);
  expect(plan.scope).toBe("affected");
  expect(plan.packages).toEqual(["core", "web"]);
  expect(plan.commands).toEqual(["bun --filter core test", "bun --filter web test"]);
  expect((await affectedChecks(ws, ["package.json"])).commands).toEqual(["bun run test"]);
  expect((await affectedChecks(ws, ["packages/core/index.ts"], true)).scope).toBe("full");
  git(root, "init", "-b", "feature");
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  const { baseURL } = endpoint([write("packages/core/index.ts", "export const example = 2;"), "Done."]);
  const events = await cli(
    root,
    baseURL,
    "run",
    "Update the example",
    "--allow",
    "--affected",
    "--sandbox",
    "host",
  );
  const report = events.findLast((event: any) => event.type === "report").report;
  expect(report.status).toBe("verified");
  expect(report.verificationScope.packages).toEqual(["core", "web"]);
  expect(report.checks.map((check: any) => check.command)).toEqual(plan.commands);
}, 20000);

test("saved recovery reports drift and resumes with the prior task and observations", async () => {
  const root = await temp(),
    ws = new Workspace(root);
  git(root, "init", "-b", "feature");
  await ws.write("price.ts", "export const price = 40;");
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  const { baseURL, requests } = endpoint([write("price.ts", "export const price = 41;"), "Ready to resume."]);
  const { SessionStore, newSession } = await import("../src/core/session");
  const store = new SessionStore(join(root, ".openagent", "sessions"));
  const session = newSession(root);
  const { snapshot } = await import("../src/workflows/git");
  session.recovery = {
    task: "Fix the price calculation",
    state: "interrupted",
    checkpoint: await snapshot(ws),
  };
  session.branch = "feature";
  session.selection = { provider: "compatible", model: "fixture", baseURL };
  await store.save(session);
  const [before] = await cli(root, baseURL, "task-status", session.id);
  expect(before.drift).toBe(false);
  await ws.write("price.ts", "export const price = 42;");
  const [after] = await cli(root, baseURL, "task-status", session.id);
  expect(after.drift).toBe(true);
  await expect(cli(root, baseURL, "resume-task", session.id)).rejects.toThrow("Workspace drift");
  expect(requests).toHaveLength(0);
  await cli(root, "", "resume-task", session.id, "--accept-drift", "--allow");
  expect(JSON.stringify(requests[0])).toContain("Fix the price calculation");
  const [finished] = await cli(root, baseURL, "task-status", session.id);
  expect(finished.state).toBe("complete");
  expect(finished.drift).toBe(false);
}, 30000);

test("GitHub draft preview validates origin and only publishes the exact pushed commit", async () => {
  const { issueLink, readIssue, preparePullRequest, publishDraft } = await import("../src/workflows/github");
  const root = await temp(),
    ws = new Workspace(root);
  git(root, "init", "-b", "feature");
  git(root, "remote", "add", "origin", "https://github.com/example/project.git");
  await ws.write("price.ts", "export const price = 40;");
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  await ws.write("price.ts", "export const price = 42;");
  git(root, "add", ".");
  git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "repair");
  const link = issueLink("https://github.com/example/project/issues/12");
  const calls: { url: string; init?: RequestInit }[] = [];
  let head = "old";
  const transport = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(
      Response.json(
        url.endsWith("/issues/12")
          ? { title: "Correct price", body: "The price is 42." }
          : url.endsWith("/pulls")
            ? { draft: true, html_url: "https://github.com/example/project/pull/13" }
            : { commit: { sha: head } },
      ),
    );
  }) as typeof fetch;
  const issue = await readIssue(link, undefined, transport);
  const draft = await preparePullRequest(ws, link, "main", issue.title, "One test passed");
  expect(draft.draft).toBe(true);
  expect(draft.body).toContain("Closes #12");
  expect(draft.body).toContain("price.ts");
  expect(calls).toHaveLength(1);
  expect(() => issueLink("https://example.org/github.com/example/project/issues/12")).toThrow();
  await expect(publishDraft(link, draft, "token", transport)).rejects.toThrow("Push this feature branch");
  head = draft.commit;
  expect((await publishDraft(link, draft, "token", transport)).draft).toBe(true);
  expect(JSON.parse(String(calls.at(-1)?.init?.body)).head).toBe("feature");
  expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(1);
}, 30000);
