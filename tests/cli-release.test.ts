import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { childEnvironment } from "../src/core/process";
import { streamResponse } from "./fixtures/protocol";

test("CLI setup, saved model, memory, real shell correction, JSON report and strict failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-cli-"));
  const data = join(root, ".openagent", "data");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = await req.json();
      const history = body.messages;
      if (body.tools?.[0]?.function?.name === "lookup_code")
        return streamResponse({ name: "lookup_code", input: { location: "Paris" } });
      if (history[0].role === "user") return streamResponse(history.at(-1).content);
      if (!history[0].content.includes("Always run checks"))
        return new Response("Memory missing", { status: 400 });
      if (history.at(-1).role === "tool") return streamResponse("candidate");
      const repair = history.at(-1).content.includes("Automatic verification failed");
      return streamResponse({ name: "write", input: { path: "answer.txt", content: repair ? "42" : "41" } });
    },
  });
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", resolve("src/cli.ts"), "--json", ...args], {
      cwd: root,
      env: { ...childEnvironment(), OPENAGENT_API_KEY: "test-ephemeral-key", OPENAGENT_DATA_DIR: data },
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(out + err).not.toContain("test-ephemeral-key");
    return {
      code,
      err,
      events: out
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    };
  };
  try {
    const setup = await run(
      "doctor",
      "--setup",
      "--plan",
      "--live",
      "--provider",
      "compatible",
      "--model",
      "fixture",
      "--base-url",
      `http://127.0.0.1:${server.port}/v1`,
    );
    expect(setup.code).toBe(0);
    expect(setup.events[0].ok).toBe(true);
    expect((await run("remember", "Always run checks")).code).toBe(0);
    const memory = await run("memory");
    expect(memory.events[0][0].text).toBe("Always run checks");
    const cmd =
      process.platform === "win32"
        ? 'if ((Get-Content answer.txt) -ne "42") { Write-Output "wrong"; exit 5 }'
        : 'if [ "$(cat answer.txt)" != "42" ]; then echo wrong; exit 5; fi';
    const config = join(root, ".openagent", "config.json");
    await Bun.write(config, JSON.stringify({ verification: { commands: [cmd], maxRetries: 1 } }));
    const args = ["-p", "fix it", "--allow", "--verify", "--sandbox", "host"];
    const result = await run(...args);
    expect(result.code).toBe(0);
    const report = result.events.at(-2).report;
    expect(report.status).toBe("verified");
    expect(report.checks.map((c: any) => c.exitCode === 0)).toEqual([false, true]);
    expect(await Bun.file(join(root, "answer.txt")).text()).toBe("42");
    const id = (await readdir(data)).find((file) => file.endsWith(".json"))!.slice(0, -5);
    expect((await run("report", id)).events[0]).toEqual(report);
    await Bun.write(config, JSON.stringify({ verification: { commands: ["exit 1"], maxRetries: 0 } }));
    const failed = await run(...args);
    expect(failed.code).toBe(1);
    expect(failed.events.at(-2).report.status).toBe("failed");
    expect((await run("forget", memory.events[0][0].id)).code).toBe(0);
    expect((await run("memory")).events[0]).toEqual([]);
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 60000);
