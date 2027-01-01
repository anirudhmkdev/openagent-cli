import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CommandSandbox } from "../src/integrations/sandbox";

test("restricted Windows commands fail closed without a configured isolation backend", async () => {
  if (process.platform !== "win32") return;
  const sandbox = new CommandSandbox(process.cwd(), "workspace", "");
  await expect(sandbox.run("echo unsafe", new AbortController().signal, () => {})).rejects.toThrow(
    "Sandbox unavailable",
  );
});

test.skipIf(process.env.OPENAGENT_TEST_WSL !== "1")(
  "WSL2 bubblewrap enforces workspace writes, read-only mode, hidden host and no network",
  async () => {
    const root = join(process.cwd(), ".qa", `sandbox-${crypto.randomUUID()}`);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, ".env"), "SYNTHETIC_SECRET=hidden");
    await mkdir(join(root, "nested"));
    for (const name of [".netrc", "credentials", "id_rsa", "id_ed25519", ".env.local"])
      await writeFile(join(root, "nested", name), "synthetic-secret");
    try {
      const sandbox = new CommandSandbox(root, "workspace", "Ubuntu");
      const result = await sandbox.run(
        'test ! -e /mnt/c && test ! -s .env && for f in nested/.netrc nested/credentials nested/id_rsa nested/id_ed25519 nested/.env.local; do test ! -s "$f" || exit 51; done && printf sandbox-ok > result.txt && cat result.txt',
        new AbortController().signal,
        () => {},
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("sandbox-ok");
      expect(await Bun.file(join(root, "result.txt")).text()).toBe("sandbox-ok");
      const readonly = new CommandSandbox(root, "readonly", "Ubuntu");
      const denied = await readonly.run("printf bad > forbidden.txt", new AbortController().signal, () => {});
      expect(denied.exitCode).not.toBe(0);
      expect(await Bun.file(join(root, "forbidden.txt")).exists()).toBe(false);
      const network = await sandbox.run(
        "timeout 2 bash -c 'echo test > /dev/tcp/1.1.1.1/80'",
        new AbortController().signal,
        () => {},
      );
      expect(network.exitCode).not.toBe(0);
      expect(network.output).toMatch(
        /Network is unreachable|network is unreachable|Cannot assign requested address/,
      );
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
  30000,
);
