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
  const files = await workspace.files(),
    lines = [`Project map · ${files.length} files`];
  for (const path of files.filter((p) => /\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|rb)$/.test(p))) {
    if (lines.length >= maxLines) break;
    try {
      const text = await workspace.read(path, 128_000);
      const symbols = [
        ...text.matchAll(
          /^\s*(?:(?:export|default|async|pub|public|private|static|abstract)\s+)*(?:function\s*\*?|class|interface|type|enum|def|fn|struct|trait|func)\s+([\w$]+)/gm,
        ),
      ].map((m) => m[1]);
      const imports = [...text.matchAll(/(?:from\s+["']|require\(["'])(\.[^"']+)/g)]
        .slice(0, 3)
        .map((m) => m[1]);
      lines.push(
        `${path}${symbols.length ? ` :: ${symbols.slice(0, 12).join(", ")}` : ""}${imports.length ? ` → ${imports.join(", ")}` : ""}`,
      );
    } catch {
      /* Binary, oversized or inaccessible sources do not belong in the compact text map. */
    }
  }
  if (lines.length >= maxLines) lines.push("… map truncated; use glob/grep for detail.");
  return lines.join("\n");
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
  const tail = messages.slice(cutoff);
  return [
    { role: "user", content: `Conversation summary (earlier exchanges):\n${summary}` },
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
