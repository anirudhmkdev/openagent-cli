import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import pty from "node-pty";

const root = process.cwd(),
  runtime = join(root, "node_modules/bun/bin/bun.exe"),
  samples = [];
const terminal = pty.spawn(process.env.COMSPEC ?? "cmd.exe", ["/d", "/q"], {
  cols: 110,
  rows: 32,
  cwd: root,
  env: { ...process.env, OPENAGENT_DATA_DIR: join(root, ".qa/pty-sessions") },
});
let phase = "boot",
  buffer = "",
  all = "",
  started = 0,
  probeAt = 0,
  ready = 0;
const timer = setTimeout(() => fail(new Error(`Terminal benchmark timed out in phase ${phase}`)), 30000);
function fail(error) {
  clearTimeout(timer);
  console.error(error);
  terminal.kill();
  process.exit(1);
}
function launch() {
  buffer = "";
  phase = "launch";
  started = performance.now();
  terminal.write(
    `"${runtime}" "${join(root, "bin/openagent.mjs")}" --provider compatible --model fixture --base-url http://localhost:1\r`,
  );
}
terminal.onData((data) => {
  buffer += data;
  all += data;
  if (phase === "boot" && buffer.includes(">")) {
    launch();
    return;
  }
  if (phase === "launch" && buffer.includes("OPENAGENT") && buffer.includes("Ask OpenAgent")) {
    ready = performance.now() - started;
    probeAt = performance.now();
    phase = "type";
    terminal.write("typing-probe");
    return;
  }
  if (phase === "type" && buffer.includes("typing-probe")) {
    samples.push({ readyMs: ready, keyToPaintMs: performance.now() - probeAt });
    phase = "close";
    terminal.write("\u0003");
    return;
  }
  if (phase === "close" && data.includes("\u001b[?1049l")) {
    phase = "settle";
    setTimeout(async () => {
      if (samples.length < 5) {
        launch();
        return;
      }
      const report = {
        platform: process.platform,
        method: "Launch command inside one already-running Windows ConPTY shell",
        samples,
        readyMedianMs: samples.map((s) => s.readyMs).sort((a, b) => a - b)[2],
        keyToPaintMedianMs: samples.map((s) => s.keyToPaintMs).sort((a, b) => a - b)[2],
      };
      await writeFile(join(root, ".qa/pty-existing-terminal.json"), JSON.stringify(report, null, 2));
      await writeFile(join(root, ".qa/pty-existing-terminal.ansi"), all);
      console.log(JSON.stringify(report, null, 2));
      clearTimeout(timer);
      terminal.kill();
      process.exit(0);
    }, 120);
  }
});
terminal.onExit((event) => {
  if (phase !== "settle") fail(new Error(`Shell exited unexpectedly: ${event.exitCode}`));
});
