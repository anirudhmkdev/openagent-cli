#!/usr/bin/env -S bun --no-env-file
if (!globalThis.Bun || Bun.semver.satisfies(Bun.version, ">=1.5.0") === false) {
  console.error("OpenAgent requires Bun 1.5.0 or newer. Install it from https://bun.sh.");
  process.exit(1);
}
await import(new URL("../dist/cli.js", import.meta.url).href);
