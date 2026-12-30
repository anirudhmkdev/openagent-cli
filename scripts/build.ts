import { realpath, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import solidPlugin from "@opentui/solid/bun-plugin";

const root = await realpath(process.cwd()),
  output = resolve(root, "dist");
if (dirname(output) !== root) throw new Error("Build output must remain in this project.");
await rm(output, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: ["src/cli.ts"],
  outdir: "dist",
  target: "bun",
  format: "esm",
  splitting: true,
  minify: true,
  sourcemap: "external",
  plugins: [solidPlugin],
  external: ["@opentui/core", "@vscode/ripgrep"],
  conditions: ["browser"],
});
if (!result.success) {
  for (const message of result.logs) console.error(message);
  process.exit(1);
}
console.log(`Built ${result.outputs.length} artifacts.`);
