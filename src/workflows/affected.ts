import { posix } from "node:path";
import { z } from "zod";
import { discoverChecks } from "../core/verification";
import type { Workspace } from "../core/workspace";
import { indexFor } from "../intelligence/indexer";

const manifest = z.object({
  name: z
    .string()
    .regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i)
    .optional(),
  workspaces: z.union([z.array(z.string()), z.object({ packages: z.array(z.string()) })]).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
});

export async function affectedChecks(workspace: Workspace, paths: string[], full = false) {
  const checks = await discoverChecks(workspace);
  const fallback = (reason: string) => ({ ...checks, scope: "full" as const, packages: [], reason });
  if (full || !paths.length) return fallback(full ? "Full checks requested." : "No changed paths supplied.");
  const root = manifest.safeParse(
    await workspace
      .read("package.json")
      .then(JSON.parse)
      .catch(() => null),
  );
  if (!root.success) return fallback("No readable root manifest.");
  const patterns = Array.isArray(root.data.workspaces)
    ? root.data.workspaces
    : root.data.workspaces?.packages;
  if (!patterns?.length || patterns.some((p) => !/^[\w.-]+(?:\/[\w.-]+)*(?:\/\*)?$/.test(p)))
    return fallback("Workspace definitions are absent or use unsupported patterns.");
  const all = await workspace.files(true);
  const packages = new Map<string, { dir: string; data: z.infer<typeof manifest> }>();
  for (const path of all.filter((p) => p.endsWith("/package.json"))) {
    const dir = posix.dirname(path);
    if (!patterns.some((p) => (p.endsWith("/*") ? posix.dirname(dir) === p.slice(0, -2) : dir === p)))
      continue;
    const data = manifest.safeParse(
      await workspace
        .read(path)
        .then(JSON.parse)
        .catch(() => null),
    );
    if (!data.success || !data.data.name || packages.has(data.data.name))
      return fallback("Workspace manifests are invalid or ambiguous.");
    packages.set(data.data.name, { dir, data: data.data });
  }
  const dirs = [...packages].sort((a, b) => b[1].dir.length - a[1].dir.length);
  const owner = (path: string) => dirs.find(([, pkg]) => path.startsWith(`${pkg.dir}/`))?.[0];
  const selected = new Set<string>();
  if (paths.some((path) => !all.includes(path) || !owner(path) || !/\.[cm]?[jt]sx?$/.test(path)))
    return fallback("A change is outside indexed workspace source or affects configuration.");
  const index = await indexFor(workspace).refresh();
  if (index.stats.skipped) return fallback("Some sources were skipped by the index.");
  for (const path of paths) {
    const impact = index.impact(path);
    if (!impact.files.length || impact.files.some((file) => !owner(file)))
      return fallback("Import impact crosses workspace boundaries.");
    for (const file of impact.files) selected.add(owner(file)!);
  }
  for (let size = -1; size !== selected.size; ) {
    size = selected.size;
    for (const [name, { data }] of packages)
      if (
        [data.dependencies, data.devDependencies, data.peerDependencies, data.optionalDependencies].some(
          (deps) => Object.keys(deps ?? {}).some((dep) => selected.has(dep)),
        )
      )
        selected.add(name);
  }
  const names = [...selected].sort();
  const manager = (await Bun.file(await workspace.path("bun.lock")).exists())
    ? "bun"
    : (await Bun.file(await workspace.path("pnpm-lock.yaml")).exists())
      ? "pnpm"
      : (await Bun.file(await workspace.path("yarn.lock")).exists())
        ? "yarn"
        : "npm";
  const commands: string[] = [];
  for (const name of names) {
    const scripts = packages.get(name)?.data.scripts;
    const scope =
      manager === "npm"
        ? `npm --workspace ${name}`
        : manager === "yarn"
          ? `yarn workspace ${name}`
          : `${manager} --filter ${name}`;
    const enabled = ["test", "typecheck", "lint"].filter(
      (key) => scripts?.[key]?.trim() && !scripts[key].includes("no test specified"),
    );
    if (!enabled.includes("test")) return fallback("An affected workspace has no test script.");
    commands.push(...enabled.map((key) => (manager === "bun" ? `${scope} ${key}` : `${scope} run ${key}`)));
  }
  return {
    commands,
    maxRetries: checks.maxRetries,
    scope: "affected" as const,
    packages: names,
    reason: "Relative imports and declared workspace dependencies.",
  };
}
