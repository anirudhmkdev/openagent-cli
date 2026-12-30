import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import pty from "node-pty";

const root = process.cwd(),
  runtime = process.argv[2] ?? join(root, "node_modules/bun/bin/bun.exe"),
  samples = [];
async function measure(index) {
  return new Promise((resolveSample, reject) => {
    let output = "",
      ready,
      typed,
      probeAt;
    const start = performance.now();
    const terminal = pty.spawn(
      runtime,
      [
        join(root, "bin/openagent.mjs"),
        "--provider",
        "compatible",
        "--model",
        "fixture",
        "--base-url",
        "http://localhost:1",
      ],
      {
        name: "xterm-256color",
        cols: 110,
        rows: 32,
        cwd: root,
        env: { ...process.env, OPENAGENT_DATA_DIR: join(root, ".qa/pty-sessions") },
      },
    );
    const timer = setTimeout(() => {
      terminal.kill();
      reject(new Error("TUI did not become ready in 15 seconds"));
    }, 15000);
    terminal.onData((data) => {
      output += data;
      if (!ready && output.includes("OPENAGENT") && output.includes("Ask OpenAgent")) {
        ready = performance.now() - start;
        probeAt = performance.now();
        terminal.write("typing-probe");
      }
      if (ready && !typed && output.includes("typing-probe")) {
        typed = performance.now() - probeAt;
        terminal.write("\u0003");
      }
    });
    terminal.onExit(async (event) => {
      clearTimeout(timer);
      await writeFile(join(root, `.qa/pty-startup-${index}.ansi`), output);
      if (!ready || !typed) reject(new Error(`TUI closed before input verification (${event.exitCode})`));
      else resolveSample({ readyMs: ready, keyToPaintMs: typed });
    });
  });
}
try {
  await mkdir(join(root, ".qa"), { recursive: true });
  for (let i = 0; i < 5; i++) samples.push(await measure(i));
  const report = {
    runtime,
    platform: process.platform,
    samples,
    readyMedianMs: [...samples.map((s) => s.readyMs)].sort((a, b) => a - b)[2],
    keyToPaintMedianMs: [...samples.map((s) => s.keyToPaintMs)].sort((a, b) => a - b)[2],
  };
  await writeFile(join(root, ".qa/pty-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
