import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCommand } from "../src/core/tools";

test("interrupt terminates a running command tree before a delayed file write", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-cancel-command-")),
    script = join(root, "wait.ts"),
    controller = new AbortController();
  await Bun.write(
    script,
    'await Bun.write("ready.txt",String(process.pid));setTimeout(async()=>{await Bun.write("late.txt","must not happen");},1500);',
  );
  const quote = (value: string) =>
    process.platform === "win32" ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`;
  const command = `${process.platform === "win32" ? "& " : ""}${quote(process.execPath)} ${quote(script)}`;
  const pending = hostCommand(root, command, controller.signal, () => {}).then(
    () => "finished",
    () => "interrupted",
  );
  try {
    for (let i = 0; i < 150 && !(await Bun.file(join(root, "ready.txt")).exists()); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await Bun.file(join(root, "ready.txt")).exists()).toBe(true);
    controller.abort();
    expect(
      await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("stuck"), 1500))]),
    ).toBe("interrupted");
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(await Bun.file(join(root, "late.txt")).exists()).toBe(false);
  } finally {
    controller.abort();
    await pending;
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 10000);
