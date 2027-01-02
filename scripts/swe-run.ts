import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Agent } from "../src/core/agent";
import { errorMessage } from "../src/core/events";
import { Policy } from "../src/core/policy";
import { Catalogue } from "../src/providers/catalogue";
import { resolveModel } from "../src/providers/registry";
import { git } from "../src/workflows/git";
import manifest from "./swe-cases.json";

const { values } = parseArgs({
  options: {
    list: { type: "boolean" },
    id: { type: "string" },
    baseline: { type: "boolean" },
    provider: { type: "string" },
    model: { type: "string" },
    "base-url": { type: "string" },
    out: { type: "string" },
    compare: { type: "boolean" },
  },
});
const root = resolve(".qa/swe");
const selected = manifest.cases.filter((row) => !values.id || row.id === values.id);
if (!selected.length) throw new Error("Unknown SWE-bench case.");
if (values.list) {
  console.log(JSON.stringify(selected, null, 2));
  process.exit(0);
}
if (values.compare) {
  const runs = await Promise.all(
    ["0.3.0", "0.4.0"].map(async (version) => {
      const grader = (await Bun.file(resolve(root, `score-${version}.json`)).json()) as {
        resolved_ids?: string[];
      };
      const records = (await Bun.file(resolve(root, version, "metrics.json")).json()) as {
        id: string;
        provider: string;
        model: string;
        baseURL?: string;
        ms: number;
        tokens: number;
        cost: number | null;
        interventions: number;
      }[];
      if (
        !Array.isArray(grader.resolved_ids) ||
        selected.some((test) => !records.some((r) => r.id === test.id))
      )
        throw new Error("Both versions need complete metrics and official grader reports.");
      const rows = selected.map((test) => records.find((r) => r.id === test.id)!);
      const resolved = selected.filter((test) => grader.resolved_ids!.includes(test.id)).length;
      return {
        version,
        resolved,
        total: rows.length,
        rows,
        elapsedMs: rows.reduce((sum, r) => sum + r.ms, 0),
        tokens: rows.reduce((sum, r) => sum + r.tokens, 0),
        cost: rows.every((r) => r.cost !== null) ? rows.reduce((sum, r) => sum + r.cost!, 0) : null,
        interventions: rows.reduce((sum, r) => sum + r.interventions, 0),
      };
    }),
  );
  for (const scope of runs[0]!.rows) {
    const other = runs[1]!.rows.find((r) => r.id === scope.id);
    if (
      other?.provider !== scope.provider ||
      other?.model !== scope.model ||
      other?.baseURL !== scope.baseURL
    )
      throw new Error("Pair each case with the same provider and model endpoint.");
  }
  console.log(
    JSON.stringify(
      runs.map(({ rows, ...summary }) => summary),
      null,
      2,
    ),
  );
  process.exit(0);
}
if (!values.provider || !values.model) throw new Error("Specify --provider and --model.");
const prompts = (await Bun.file(resolve(root, "prompts.json")).json()) as Record<string, string>;
const baseline = resolve(".qa/baseline-0.3.0/src/core/agent.ts");
if (values.baseline && !(await Bun.file(baseline).exists()))
  throw new Error("Extract the pinned v0.3.0 source baseline first.");
const Engine: typeof Agent = values.baseline ? (await import(baseline)).Agent : Agent;
const version = values.baseline ? "0.3.0" : "0.4.0";
const dir = values.out ? resolve(values.out) : resolve(root, version);
await mkdir(dir, { recursive: true });
const catalogue = new Catalogue();
if (!values["base-url"] && !["ollama", "lmstudio", "compatible"].includes(values.provider)) {
  await catalogue.load();
  if (!catalogue.providers().length) await catalogue.refresh();
}
const chosen = await resolveModel(
  { provider: values.provider, model: values.model, baseURL: values["base-url"] },
  catalogue,
);
const cost = chosen.info?.cost;
const prices =
  typeof cost?.input === "number" && typeof cost.output === "number"
    ? { input: cost.input, output: cost.output }
    : undefined;
const predictions = [];
const metrics = [];
for (const test of selected) {
  const prompt = prompts[test.id];
  if (!prompt || typeof prompt !== "string") throw new Error(`Missing prompt for ${test.id}`);
  const work = await mkdtemp(resolve(dir, "case-"));
  await git(work, "init", "-b", "benchmark");
  await git(work, "fetch", "--depth=1", "--no-tags", `https://github.com/${test.repo}.git`, test.base);
  await git(work, "checkout", "-B", "benchmark", "FETCH_HEAD");
  if ((await git(work, "rev-parse", "HEAD")).trim() !== test.base)
    throw new Error("Benchmark checkout does not match the pinned base.");
  let interventions = 0,
    denied = 0,
    error: string | undefined;
  const agent = new Engine({
    root: work,
    model: chosen.model,
    prices,
    contextLimit: chosen.info?.context,
    persist: false,
    maxSteps: 24,
    verification: { commands: [], maxRetries: 0 },
    ask: async () => {
      interventions++;
      throw new Error("Human input is unavailable during evaluation.");
    },
    policy: new Policy("build", "prompt", async (action) => {
      if (action.kind === "write" && ["write", "edit", "patch"].includes(action.tool)) return "once";
      denied++;
      return "deny";
    }),
    system:
      "Implement the given issue in the workspace using file tools. Do not attempt shell, network, or external actions. Hidden tests run in a separate grader.",
    emit: () => {},
  });
  const start = performance.now();
  const timer = setTimeout(() => agent.abort(), 300000);
  try {
    await agent.run(prompt);
  } catch (cause) {
    error = errorMessage(cause).slice(0, 500);
  } finally {
    clearTimeout(timer);
  }
  const ms = Math.round(performance.now() - start);
  // Only file-tool edits were permitted. Stage intent to add in this disposable checkout so the diff includes new files.
  for (const path of new Set(
    agent.session.changes.filter((c) => c.before === null && c.after !== null).map((c) => c.path),
  )) {
    if (await Bun.file(await agent.workspace.path(path)).exists())
      await git(work, "--literal-pathspecs", "add", "-N", "--", path);
  }
  const patch = await git(work, "diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--");
  predictions.push({ instance_id: test.id, model_name_or_path: `openagent-${version}`, model_patch: patch });
  const usage = agent.session.usage;
  metrics.push({
    id: test.id,
    base: test.base,
    provider: values.provider,
    model: values.model,
    baseURL: values["base-url"],
    ms,
    tokens: usage.inputTokens + usage.outputTokens,
    cost: prices ? usage.cost : null,
    interventions,
    denied,
    error,
  });
  await Bun.write(resolve(dir, "predictions.json"), JSON.stringify(predictions, null, 2));
  await Bun.write(resolve(dir, "metrics.json"), JSON.stringify(metrics, null, 2));
  console.log(JSON.stringify(metrics.at(-1)));
}
