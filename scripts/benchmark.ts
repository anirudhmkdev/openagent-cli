import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { Workspace } from "../src/core/workspace";
import { streamResponse } from "../tests/fixtures/protocol";

const root = join(process.cwd(), ".qa", `benchmark-${crypto.randomUUID()}`);
await mkdir(root, { recursive: true });
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
try {
  let next = 0;
  await Promise.all(
    Array.from({ length: 24 }, async () => {
      while (next < 10000) {
        const i = next++;
        await writeFile(
          join(root, `source-${String(i).padStart(5, "0")}.ts`),
          `export const value${i} = ${i};\n`,
        );
      }
    }),
  );
  const ws = new Workspace(root);
  let start = performance.now();
  const files = await ws.files();
  const coldInventoryMs = performance.now() - start;
  const globTimes = [];
  for (let i = 0; i < 20; i++) {
    start = performance.now();
    const found = await ws.glob("source-0999?.ts");
    if (found.length !== 10) throw new Error(`Unexpected glob count: ${found.length}`);
    globTimes.push(performance.now() - start);
  }
  start = performance.now();
  const grep = await ws.grep("value9999", "*.ts");
  const contentSearchMs = performance.now() - start;
  if (grep.length !== 1) throw new Error("Content search lost the target file.");
  const overhead: number[] = [],
    requestLatency: number[] = [];
  let submitted = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      requestLatency.push(performance.now() - submitted);
      return streamResponse("Ready.");
    },
  });
  try {
    const agent = new Agent({
      root,
      model: createOpenAICompatible({ name: "benchmark", baseURL: `http://localhost:${server.port}/v1` })(
        "fixture",
      ),
      policy: new Policy("plan", "deny"),
      persist: false,
      emit: (e) => {
        if (e.type === "request") overhead.push(e.overheadMs);
      },
    });
    for (let i = 0; i < 10; i++) {
      submitted = performance.now();
      await agent.run("Respond briefly.");
    }
  } finally {
    server.stop();
  }
  const report = {
    platform: process.platform,
    bun: Bun.version,
    files: files.length,
    coldInventoryMs,
    warmFileSearchMedianMs: median(globTimes),
    contentSearchMs,
    agentStepOverheadMedianMs: median(overhead),
    taskToLocalServerMedianMs: median(requestLatency),
    taskToLocalServerSamplesMs: requestLatency,
  };
  await Bun.write(".qa/benchmark.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
