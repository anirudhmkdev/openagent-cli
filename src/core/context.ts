import type { ModelMessage } from "ai";
import type { Workspace } from "./workspace";

export async function expandMentions(task: string, workspace: Workspace): Promise<string> {
  const paths = [
    ...new Set(
      [...task.matchAll(/(?:^|\s)@(?:"([^"]+)"|([^\s]+))/g)]
        .map((m) => m[1] ?? m[2]!)
        .filter((path) => !/^(?:agent|skill):/.test(path)),
    ),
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
  maxInputChars = 64_000,
): Promise<ModelMessage[]> {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i]?.role === "user") {
      lastUser = i;
      break;
    }
  const originalSize = JSON.stringify(messages).length;
  const tailBudget = Math.max(512, Math.floor(maxInputChars / 2));
  let cutoff = lastUser;
  if (cutoff < 1 || JSON.stringify(messages.slice(cutoff)).length > tailBudget) {
    if (messages.length < 8 && originalSize < maxInputChars) return messages;
    const pending = new Set<string>(),
      boundaries: number[] = [];
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]!;
      if (Array.isArray(message.content))
        for (const part of message.content) {
          if (part.type === "tool-call") pending.add(part.toolCallId);
          if (part.type === "tool-result") pending.delete(part.toolCallId);
        }
      if (!pending.size) boundaries.push(index + 1);
    }
    cutoff =
      boundaries.find(
        (n) =>
          n > Math.max(0, lastUser) &&
          n >= messages.length - 4 &&
          JSON.stringify(messages.slice(n)).length <= tailBudget,
      ) ?? 0;
    if (!cutoff) throw new Error("Cannot compact an incomplete tool group; original history retained.");
  }
  const bounded = (text: string, limit: number) => {
    if (text.length <= limit) return text;
    const head = Math.floor((limit - 120) / 3),
      tail = limit - 120 - head;
    return `${text.slice(0, head)}\n[... ${text.length - head - tail} characters omitted; re-read sources to recover details ...]\n${text.slice(-tail)}`;
  };
  const input = bounded(
    messages
      .slice(0, cutoff)
      .map((m) => bounded(JSON.stringify(m), Math.max(256, Math.floor(maxInputChars / 3))))
      .join("\n"),
    maxInputChars,
  );
  const summary = await summarize(input);
  if (!summary.trim())
    throw new Error("Compaction returned an empty summary; original conversation retained.");
  // Preserve explicit decisions even if the summarizer omits them. Never pin attached file text.
  const decisions = [
    ...new Set(
      messages.slice(0, cutoff).flatMap((m) => {
        if (m.role !== "user" || typeof m.content !== "string") return [];
        if (/^(?:Automatic verification failed\.|Regression reproduced\.)/.test(m.content)) return [];
        const text = m.content.startsWith("Conversation summary:")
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
  const compacted: ModelMessage[] = [
    { role: "user", content: `Conversation summary:\n${summary}${pinned}` },
    {
      role: "assistant",
      content: "Resuming.",
    },
    ...(tail[0]?.role !== "user" ? [{ role: "user" as const, content: "Continue from the summary." }] : []),
    ...tail,
  ];
  if (JSON.stringify(compacted).length >= originalSize)
    throw new Error("Compaction did not reduce context; original history retained.");
  return compacted;
}
export const estimateTokens = (messages: ModelMessage[]) => Math.ceil(JSON.stringify(messages).length / 4);
