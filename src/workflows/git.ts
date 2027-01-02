import { createHash } from "node:crypto";
import { redact } from "../core/events";
import { childEnvironment } from "../core/process";
import { excluded, type Workspace } from "../core/workspace";

export async function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "--no-optional-locks", ...args], {
    cwd: root,
    env: { ...childEnvironment(), GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
    timeout: args[0] === "fetch" ? 120000 : 15000,
    maxBuffer: 8_000_000,
  });
  if (result.exitCode !== 0)
    throw new Error(redact(result.stderr.toString()).trim() || "Git command failed.");
  return result.stdout.toString();
}

export async function snapshot(workspace: Workspace) {
  const root = workspace.root;
  const branch = (await git(root, "symbolic-ref", "--short", "HEAD")).trim();
  const head = (await git(root, "rev-parse", "HEAD")).trim();
  const paths = [
    ...new Set(
      [
        ...(
          await git(root, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD", "--")
        ).split("\0"),
        ...(await git(root, "ls-files", "--others", "--exclude-standard", "-z", "--")).split("\0"),
      ].filter((path) => path && !excluded(path)),
    ),
  ].sort();
  if (paths.length > 500) throw new Error("Too many changed files to check for drift.");
  const hash = createHash("sha256");
  hash.update(await git(root, "diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"));
  hash.update(
    await git(root, "diff", "--no-ext-diff", "--no-textconv", "--binary", "--cached", "HEAD", "--"),
  );
  const unavailable: string[] = [];
  for (const path of paths) {
    try {
      hash.update(JSON.stringify([path, await workspace.read(path)]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") unavailable.push(path);
      hash.update(JSON.stringify([path, null]));
    }
  }
  return { branch, head, paths, fingerprint: hash.digest("hex"), unavailable };
}
