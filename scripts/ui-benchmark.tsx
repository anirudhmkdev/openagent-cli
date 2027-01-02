import { testRender } from "@opentui/solid";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { App } from "../src/ui/app";

const agent = new Agent({ root: process.cwd(), policy: new Policy(), emit: () => {}, persist: false });
const ui = await testRender(() => <App agent={agent} modelLabel="stream benchmark" />, {
  width: 120,
  height: 40,
});
const times: number[] = [];
try {
  for (let i = 0; i < 100; i++) {
    agent.options.emit({
      type: "text",
      text: `Streaming section ${i}: **readable output** while typing and scrolling.\n`,
    });
    const start = performance.now();
    await ui.mockInput.typeText("x");
    await ui.flush();
    times.push(performance.now() - start);
    if (i % 10 === 0) {
      await ui.mockInput.pressKey("\u001b[5~");
      await ui.flush();
    }
  }
  const frame = ui.captureCharFrame();
  if (!frame.includes("x".repeat(100)) || frame.includes("PAGE_UP"))
    throw new Error("Input was changed while streaming or scrolling.");
  await Bun.write(".qa/ui-wide.txt", frame);
  ui.resize(45, 20);
  await ui.flush();
  await Bun.write(".qa/ui-narrow.txt", ui.captureCharFrame());
  const sorted = [...times].sort((a, b) => a - b),
    report = {
      width: 120,
      height: 40,
      streamUpdates: 100,
      inputToRenderMedianMs: sorted[50],
      inputToRenderP95Ms: sorted[95],
      maxMs: sorted.at(-1),
      inputPreserved: true,
    };
  await Bun.write(".qa/ui-benchmark.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await ui.dispose();
}
