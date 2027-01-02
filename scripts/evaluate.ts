import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createTwoFilesPatch } from "diff";
import { Agent } from "../src/core/agent";
import { errorMessage } from "../src/core/events";
import { Policy } from "../src/core/policy";
import { cases } from "../src/evaluation/cases";
import { grade } from "../src/evaluation/judge";
import { Catalogue } from "../src/providers/catalogue";
import { resolveModel } from "../src/providers/registry";
import { review, reviewLines } from "../src/review/reviewer";

const args = parseArgs({
  args: process.argv.slice(2),
  options: {
    list: { type: "boolean" },
    validate: { type: "boolean" },
    live: { type: "boolean" },
    baseline: { type: "boolean" },
    category: { type: "string" },
    id: { type: "string" },
    limit: { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    "base-url": { type: "string" },
  },
}).values;
const dir = resolve(".qa/evaluation");
const limit = Number(args.limit ?? 100);
if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Limit must be 1–100.");
const selected = cases
  .filter((s) => (!args.category || args.category === s.category) && (!args.id || args.id === s.id))
  .slice(0, limit);
if (!selected.length) throw new Error("No matching tasks.");
if (args.list || (!args.validate && !args.live)) {
  console.log(
    JSON.stringify(
      selected.map(({ id, task }) => ({ id, task })),
      null,
      2,
    ),
  );
  process.exit(0);
}
if (args.validate) {
  const results = await grade(
    selected.flatMap((s) => [
      { scenario: s, files: s.reference, answer: s.answer },
      { scenario: s, files: s.files, answer: "wrong" },
    ]),
    dir,
  );
  const failures = selected.filter((_, i) => !results[i * 2] || results[i * 2 + 1]).map((s) => s.id);
  console.log(
    JSON.stringify({
      mode: "reference and negative controls, no inference",
      cases: selected.length,
      failures,
    }),
  );
  if (failures.length) process.exitCode = 1;
} else {
  if (!args.model || !args.provider) throw new Error("Live evaluation needs --provider and --model.");
  await mkdir(dir, { recursive: true });
  const catalogue = new Catalogue();
  if (!args["base-url"] && !["ollama", "lmstudio", "compatible"].includes(args.provider)) {
    await catalogue.load();
    if (!catalogue.providers().length) await catalogue.refresh();
  }
  const resolved = await resolveModel(
    { provider: args.provider, model: args.model, baseURL: args["base-url"] },
    catalogue,
  );
  const rates = resolved.info?.cost;
  const prices =
    typeof rates?.input === "number" && typeof rates.output === "number"
      ? { input: rates.input, output: rates.output }
      : undefined;
  if (args.baseline && !(await Bun.file(".qa/baseline-0.2.0/src/core/agent.ts").exists()))
    throw new Error(
      "Extract the v0.2.0 source under .qa/baseline-0.2.0 as described in docs/VERIFICATION.md.",
    );
  const Engine: typeof Agent = args.baseline
    ? (await import(resolve(".qa/baseline-0.2.0/src/core/agent.ts"))).Agent
    : Agent;
  const rows = [];
  for (const scenario of selected) {
    const root = await mkdtemp(join(dir, "work-"));
    const start = performance.now();
    let denied = 0,
      interventions = 0,
      passed = false,
      error: string | undefined,
      answer: string | undefined;
    const sample = ["bug", "feature", "debug"].includes(scenario.category);
    const example = ["bug-page_count", "debug-parse_count", "debug-ratio"].includes(scenario.id) ? 1 : 0;
    const publicCase = {
      ...scenario,
      inputs: [scenario.inputs[example]],
      expected: [scenario.expected[example]],
    };
    const readSubmission = async () => {
      const files: Record<string, string> = {};
      for (const file of Object.keys(scenario.reference)) {
        const data = await agent.workspace.read(file, 64_000).catch(() => undefined);
        if (data !== undefined) files[file] = data;
      }
      return files;
    };
    const agent = new Engine({
      root,
      model: resolved.model,
      prices,
      contextLimit: resolved.info?.context,
      persist: false,
      maxSteps: 10,
      ask: async () => {
        interventions++;
        throw new Error("No human assistance is available during evaluation.");
      },
      system: scenario.answer
        ? "Answer in the exact requested format. Do not add prose."
        : "Use the write or edit tool to implement the task in the project. A text answer does not edit files. Only workspace file tools are enabled.",
      verification: sample ? { commands: ["public-example"], maxRetries: 1 } : undefined,
      requireVerification: sample,
      command: async (cmd) => {
        if (cmd !== "public-example" || !sample) throw new Error("Evaluation shell is disabled.");
        const [ok] = await grade([{ scenario: publicCase, files: await readSubmission() }], dir);
        return {
          exitCode: ok ? 0 : 1,
          output: ok
            ? "Example passed"
            : `AssertionError in solution.py. Expected ${JSON.stringify(publicCase.expected[0])} for input ${JSON.stringify(publicCase.inputs[0])}.`,
        };
      },
      policy: new Policy(
        scenario.category === "understanding" || scenario.category === "review" ? "plan" : "build",
        "prompt",
        async (action) => {
          if (action.kind === "write" || action.tool === "verify") return "once";
          denied++;
          return "deny";
        },
      ),
      emit: () => {},
    });
    const timer = setTimeout(() => agent.abort(), 150000);
    try {
      for (const [name, text] of Object.entries(scenario.files)) await Bun.write(join(root, name), text);
      if (scenario.category === "review") {
        const path = "solution.py";
        const diff = createTwoFilesPatch(path, path, scenario.reference[path]!, scenario.files[path]!);
        if (args.baseline) {
          answer = await agent.run(
            `Review the diff for introduced bugs. Return a JSON array of {path,line,severity,explanation,suggestion}. Use high, medium or low severity and cite only changed lines.\n${diff}`,
          );
        } else {
          const findings = await review(
            resolved.model,
            [{ path, diff, lines: reviewLines(diff) }],
            undefined,
            (input, output) => {
              const usage = agent.session.usage;
              usage.inputTokens += input;
              usage.outputTokens += output;
              if (prices) usage.cost += (input * prices.input + output * prices.output) / 1_000_000;
            },
          );
          answer = JSON.stringify(findings);
        }
      } else {
        answer = await agent.run(
          scenario.task,
          scenario.category === "debug" && !args.baseline ? {} : undefined,
        );
      }
      const files = await readSubmission();
      passed = (await grade([{ scenario, files, answer }], dir))[0]!;
    } catch (e) {
      error = errorMessage(e).slice(0, 500);
    } finally {
      clearTimeout(timer);
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
    const usage = agent.session.usage;
    const row = {
      id: scenario.id,
      passed,
      error,
      ms: Math.round(performance.now() - start),
      denied,
      interventions,
      changed: agent.session.lastReport?.files,
      repairs: agent.session.lastReport?.repairs,
      response: scenario.category === "understanding" ? answer?.slice(-200) : undefined,
      tokens: usage.inputTokens + usage.outputTokens || null,
      estimatedCost: prices && usage.inputTokens ? usage.cost : null,
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  const passed = rows.filter((r) => r.passed).length;
  console.log(
    JSON.stringify({
      version: args.baseline ? "0.2.0" : "0.4.0",
      model: args.model,
      provider: args.provider,
      total: rows.length,
      passed,
      rate: passed / rows.length,
    }),
  );
  if (passed !== rows.length) process.exitCode = 1;
}
