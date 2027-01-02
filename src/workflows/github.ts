import { z } from "zod";
import { redact } from "../core/events";
import type { Workspace } from "../core/workspace";
import { git } from "./git";

export function issueLink(value: string) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/([1-9]\d*)\/?$/.exec(value);
  if (!match || [match[1], match[2]].some((part) => part === "." || part === ".."))
    throw new Error("Use a GitHub issue URL.");
  return { repository: [match[1], match[2]].join("/"), number: match[3]!, url: value };
}
async function request(path: string, token?: string, payload?: unknown, transport = fetch) {
  const response = await transport(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    method: payload ? "POST" : "GET",
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`GitHub API failed with HTTP ${response.status}`);
  return response.json();
}
export async function readIssue(link: ReturnType<typeof issueLink>, token?: string, transport = fetch) {
  const issue = z
    .object({ title: z.string(), body: z.string().nullable(), pull_request: z.unknown().optional() })
    .parse(await request(`/repos/${link.repository}/issues/${link.number}`, token, undefined, transport));
  if (issue.pull_request) throw new Error("The URL points to a pull request.");
  return { title: redact(issue.title).slice(0, 200), body: redact(issue.body ?? "").slice(0, 12000) };
}
export async function preparePullRequest(
  workspace: Workspace,
  link: ReturnType<typeof issueLink>,
  base: string,
  title: string,
  evidence: string,
) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(base)) throw new Error("Use a branch name for --base.");
  const root = workspace.root;
  const remote = (await git(root, "remote", "get-url", "origin"))
    .trim()
    .match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
  if (remote?.[1]?.toLowerCase() !== link.repository.toLowerCase())
    throw new Error("The issue repository must match the GitHub origin.");
  const head = (await git(root, "symbolic-ref", "--short", "HEAD")).trim();
  if (head === base || /^(main|master)$/i.test(head))
    throw new Error("Use a feature branch distinct from the base.");
  const current = (await git(root, "rev-parse", "HEAD")).trim();
  const stats = (
    await git(
      root,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--stat",
      `refs/remotes/origin/${base}...HEAD`,
      "--",
    )
  ).trim();
  if (!stats) throw new Error("Commit the changes on this branch before preparing a draft PR.");
  return {
    title,
    head,
    base,
    draft: true,
    body: redact(
      [`Closes #${link.number}`, "", "## Changes", "", stats, "", "## Verification", "", evidence].join("\n"),
    ),
    commit: current,
  };
}
export async function publishDraft(
  link: ReturnType<typeof issueLink>,
  draft: Awaited<ReturnType<typeof preparePullRequest>>,
  token: string,
  transport = fetch,
) {
  if (!token) throw new Error("Set GH_TOKEN or GITHUB_TOKEN with pull request write access.");
  const { commit, ...payload } = draft;
  const prefix = `/repos/${link.repository}`;
  const branch = z
    .object({ commit: z.object({ sha: z.string() }) })
    .parse(
      await request(`${prefix}/branches/${encodeURIComponent(draft.head)}`, token, undefined, transport),
    );
  if (branch.commit.sha !== commit) throw new Error("Push this feature branch and preview the draft again.");
  return z
    .object({ html_url: z.url(), draft: z.literal(true) })
    .parse(await request(`${prefix}/pulls`, token, payload, transport));
}
