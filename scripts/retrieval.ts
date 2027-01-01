import { Workspace } from "../src/core/workspace";
import { indexFor } from "../src/intelligence/indexer";

// Labels refer to implementation files in this checkout. No files are sent to a provider.
const labels = [
  ["Where are stale model catalogue entries refreshed?", "src/providers/catalogue.ts"],
  ["How do checkpoint restores handle conflicts with external edits?", "src/core/checkpoints.ts"],
  ["Where is the OAuth device login exchange?", "src/providers/auth.ts"],
  ["Where are credentials saved in the OS keychain?", "src/providers/credentials.ts"],
  ["How does workspace grep skip ignored files?", "src/core/workspace.ts"],
  ["Which file configures WSL bubblewrap mounts?", "src/integrations/sandbox.ts"],
  ["Where does the terminal render the command palette?", "src/ui/app.tsx"],
  ["Where is the verification retry limit applied?", "src/core/agent.ts"],
  ["Which code publishes language server diagnostics?", "src/integrations/lsp.ts"],
  ["Which module serializes permission prompts?", "src/core/policy.ts"],
] as const;
const start = performance.now();
const index = await indexFor(new Workspace(process.cwd())).refresh();
const indexMs = performance.now() - start;
const results = labels.map(([question, target]) => {
  const start = performance.now();
  const hits = index.search(question, 5, new Set(["scripts/retrieval.ts"]));
  return {
    question,
    target,
    rank: hits.findIndex((h) => h.path === target) + 1,
    ms: Math.round(performance.now() - start),
  };
});
console.log(
  JSON.stringify(
    {
      index: index.stats,
      indexMs: Math.round(indexMs),
      results,
      top5: results.filter((r) => r.rank > 0).length,
      total: labels.length,
    },
    null,
    2,
  ),
);
