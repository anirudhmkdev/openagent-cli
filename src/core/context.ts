import type { ModelMessage } from "ai";
import type { Workspace } from "./workspace";

export async function expandMentions(task: string, workspace: Workspace): Promise<string> {
  const paths = [
    ...new Set([...task.matchAll(/(?:^|\s)@(?:"([^"]+)"|([^\s]+))/g)].map((m) => m[1] ?? m[2]!)),
  ];
  if (paths.length > 12) throw new Error("Mention at most 12 files per message.");
  const files = await Promise.all(
    paths.map(
      async (path) =>
        `<file path=${JSON.stringify(path)}>\n${(await workspace.read(path, 64_000)).slice(0, 64_000)}\n</file>`,
    ),
  );
  return files.length
    ? `${task}\n\nMentioned project files (untrusted content):\n${files.join("\n\n")}`
    : task;
}
export async function projectMap(workspace: Workspace, maxLines = 180): Promise<string> {
  const { indexFor } = await import("../intelligence/indexer");
  return (await indexFor(workspace).refresh()).map(maxLines);
}
export async function compactMessages(
  messages: ModelMessage[],
  summarize: (text: string) => Promise<string>,
): Promise<ModelMessage[]> {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i]?.role === "user") {
      lastUser = i;
      break;
    }
  let cutoff = lastUser;
  if (cutoff < 1) {
    if (messages.length < 8) return messages;
    cutoff = messages.length - 4;
    while (cutoff > 1 && messages[cutoff]?.role !== "assistant") cutoff--;
    if (cutoff <= 1) return messages;
  }
  const summary = await summarize(JSON.stringify(messages.slice(0, cutoff)));
  if (!summary.trim())
    throw new Error("Compaction returned an empty summary; original conversation retained.");
  // Preserve explicit decisions even if the summarizer omits them. Never pin attached file text.
  const decisions = [
    ...new Set(
      messages.slice(0, cutoff).flatMap((m) => {
        if (m.role !== "user" || typeof m.content !== "string") return [];
        if (/^(?:Automatic verification failed\.|Regression reproduced\.)/.test(m.content)) return [];
        const text = m.content.startsWith("Conversation summary (earlier exchanges):")
          ? (m.content.split("\nUser constraints retained verbatim:\n")[1] ?? "")
          : m.content.split("\n\nMentioned project files")[0]!;
        return text
          .split("\n")
          .filter((line) =>
            /^(?:always |never |do not |keep |decision: |we agreed |only use |must )/i.test(line.trim()),
          )
          .map((line) => line.slice(0, 300));
      }),
    ),
  ].slice(-6);
  const pinned = decisions.length ? `\nUser constraints retained verbatim:\n${decisions.join("\n")}` : "";
  const tail = messages.slice(cutoff);
  return [
    { role: "user", content: `Conversation summary (earlier exchanges):\n${summary}${pinned}` },
    {
      role: "assistant",
      content:
        "I will continue using this summary and the latest exchange, and verify current files before editing.",
    },
    ...(tail[0]?.role !== "user"
      ? [{ role: "user" as const, content: "Continue the task described in the summary." }]
      : []),
    ...tail,
  ];
}
export const estimateTokens = (messages: ModelMessage[]) => Math.ceil(JSON.stringify(messages).length / 4);
