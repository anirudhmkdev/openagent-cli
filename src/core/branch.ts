import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Action } from "./events";
import { childEnvironment } from "./process";

export async function currentBranch(root: string): Promise<string | null> {
  // A non-repository is supported. An unreadable Git checkout must fail closed.
  let dir = root;
  for (;;) {
    try {
      await lstat(join(dir, ".git"));
      break;
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      if (dirname(dir) === dir) return null;
      dir = dirname(dir);
    }
  }
  const git = Bun.spawn(["git", "symbolic-ref", "--quiet", "HEAD"], {
    cwd: root,
    env: childEnvironment(),
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const ref = (await new Response(git.stdout).text()).trim();
  const code = await git.exited;
  if (code === 1) return "(detached HEAD)";
  if (code !== 0 || !ref.startsWith("refs/heads/"))
    throw new Error("Cannot determine the current Git branch.");
  return ref.slice("refs/heads/".length);
}

export function branchProblem(branch: string | null, expected: string | null) {
  if (branch !== expected)
    return `Branch changed from ${expected ?? "no repository"} to ${branch ?? "no repository"}. Switch back or start a new session.`;
  if (branch && /^(main|master|\(detached HEAD\))$/i.test(branch))
    return `Writes blocked on ${branch}. Switch to a feature branch and start a new session, or use --plan.`;
}

export class BranchGuard {
  constructor(
    readonly root: string,
    readonly expected: string | null,
  ) {}
  async check(action?: Action) {
    if (action?.kind === "read" || action?.kind === "network") return;
    const reason = branchProblem(await currentBranch(this.root), this.expected);
    if (reason) throw new Error(reason);
    // Direct Git operations are reserved for the user. This is a guardrail, not a shell sandbox.
    if (
      action &&
      (action.kind === "command" || action.tool.startsWith("hook:")) &&
      /\bgit(?:\.exe)?["']?\s+[^;\r\n|&]*\b(?:checkout|switch|push|branch|update-ref|symbolic-ref|reset|rebase|merge|pull|worktree|cherry-pick|restore|clean)\b/i.test(
        action.target,
      )
    ) {
      throw new Error(
        "Git branch changes, publication and destructive Git operations must be run outside OpenAgent.",
      );
    }
  }
}
