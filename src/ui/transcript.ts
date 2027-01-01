import type { ModelMessage } from "ai";
import type { Reply } from "../core/session";
export type EntryRole =
  "you" | "agent" | "tool" | "diff" | "error" | "system" | "compaction" | "tool-group" | "meta" | "thought";
export type Entry = {
  id: string;
  role: EntryRole;
  text: string;
  tool?: string;
  detail?: string;
};
export type Verbosity = "quiet" | "normal" | "verbose";
export type SessionUsageLike = {
  inputTokens: number;
  outputTokens: number;
  cost: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
};
function toolOutput(part: any): { value: any; text: string } {
  const output = part.output as any,
    value = output?.value ?? output;
  return {
    value,
    text: typeof value === "string" ? value : JSON.stringify(value ?? output, null, 2),
  };
}
export function replyEntries(reply: Reply): Entry[] {
  const seconds = reply.durationMs / 1000;
  const duration = seconds < 0.01 ? `${reply.durationMs.toFixed(1)}ms` : `${seconds.toFixed(2)}s`;
  const rate =
    seconds > 0 && reply.outputTokens !== undefined
      ? ` · ${(reply.outputTokens / seconds).toFixed(1)} tok/s`
      : "";
  const entries: Entry[] = [
    {
      id: `meta-${reply.messageIndex}`,
      role: "meta",
      text: `${reply.mode.toUpperCase()} · ${reply.model} · ${duration}${rate}`,
    },
  ];
  if (reply.reasoningTokens)
    entries.push({
      id: `thought-${reply.messageIndex}`,
      role: "thought",
      text: "+ 1 thought",
      detail: `Reasoning used ${reply.reasoningTokens.toLocaleString()} tokens.`,
    });
  return entries;
}
export function buildEntries(messages: ModelMessage[], replies: Reply[] = []): Entry[] {
  const entries: Entry[] = [];
  const metadata = new Map(replies.map((reply) => [reply.messageIndex, reply]));
  for (const [index, message] of messages.entries()) {
    const start = entries.length;
    if (typeof message.content === "string") {
      const text = message.content.split("\n\nMentioned project files")[0]!;
      entries.push({
        id: String(index),
        role: text.startsWith("Conversation summary:")
          ? "compaction"
          : message.role === "user"
            ? "you"
            : "agent",
        text,
      });
    } else
      for (const [partIndex, part] of message.content.entries()) {
        const id = `${index}-${partIndex}`;
        if (part.type === "text")
          entries.push({
            id,
            role: message.role === "user" ? "you" : "agent",
            text: part.text,
          });
        else if (part.type === "tool-call")
          entries.push({
            id,
            role: "tool",
            tool: part.toolName,
            text: `${part.toolName} ${JSON.stringify(part.input).slice(0, 2000)}`,
          });
        else if (part.type === "tool-result") {
          const { value, text } = toolOutput(part);
          entries.push({
            id,
            role: "tool",
            tool: part.toolName,
            text: `${part.toolName} ${text}`.slice(0, 24000),
          });
          if (typeof value?.diff === "string")
            entries.push({ id: `${id}-diff`, role: "diff", text: value.diff.slice(0, 24000) });
        }
      }
    const reply = metadata.get(index);
    if (reply && entries.slice(start).some((entry) => entry.role === "agent" && entry.text.trim()))
      entries.push(...replyEntries(reply));
  }
  return entries.slice(-250);
}
export function searchEntries(entries: Entry[], query: string): Entry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return entries.filter((entry) => entry.text.toLowerCase().includes(needle));
}
export function timelineEntries(entries: Entry[]): Entry[] {
  return entries.filter((entry) => entry.role !== "meta" && entry.role !== "thought");
}
export function groupEntries(
  entries: Entry[],
  options: { verbosity: Verbosity; expanded: ReadonlySet<string> },
): Entry[] {
  if (options.verbosity === "verbose") return entries;
  const threshold = options.verbosity === "quiet" ? 2 : 3;
  const result: Entry[] = [];
  let index = 0;
  while (index < entries.length) {
    if (entries[index]!.role !== "tool") {
      result.push(entries[index]!);
      index++;
      continue;
    }
    let end = index;
    while (end < entries.length && entries[end]!.role === "tool") end++;
    const run = entries.slice(index, end);
    if (run.length < threshold) {
      result.push(...run);
      index = end;
      continue;
    }
    const id = `group-${run[0]!.id}-${run.at(-1)!.id}`;
    if (options.expanded.has(id)) {
      result.push(...run);
    } else {
      const counts = new Map<string, number>();
      for (const entry of run) {
        const name = entry.tool ?? entry.text.split(/\s+/)[0] ?? "tool";
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      result.push({
        id,
        role: "tool-group",
        text: `${run.length} tool events · ${[...counts].map(([name, n]) => `${name}×${n}`).join(", ")} · click to toggle · Ctrl+E toggles the latest group`,
        detail: run
          .map((entry) => entry.text)
          .join("\n\n")
          .slice(0, 24000),
      });
    }
    index = end;
  }
  return result;
}
export function formatUsage(
  usage: SessionUsageLike,
  estimate: number,
  limit: number | undefined,
  priced: boolean,
  latest?: Reply,
): string {
  const cost =
    usage.cost || (priced && (usage.inputTokens || usage.outputTokens))
      ? `$${usage.cost.toFixed(4)} estimated`
      : "unpriced";
  const context =
    latest?.inputTokens !== undefined && latest.outputTokens !== undefined
      ? latest.inputTokens + latest.outputTokens
      : undefined;
  const size =
    context === undefined ? `~${estimate.toLocaleString()} est tokens` : `${context.toLocaleString()} tokens`;
  const ratio = limit
    ? ` / ${limit.toLocaleString()} (${(((context ?? estimate) / limit) * 100).toFixed(1)}%)`
    : "";
  return [
    size + ratio + (context === undefined ? "" : " · last step"),
    ...(usage.inputTokens || usage.outputTokens
      ? [`${usage.inputTokens.toLocaleString()} input · ${usage.outputTokens.toLocaleString()} output`]
      : []),
    ...(usage.cacheReadTokens ? [`Cache read ${usage.cacheReadTokens.toLocaleString()}`] : []),
    ...(usage.cacheWriteTokens ? [`Cache write ${usage.cacheWriteTokens.toLocaleString()}`] : []),
    ...(usage.reasoningTokens ? [`Reasoning ${usage.reasoningTokens.toLocaleString()}`] : []),
    cost,
  ].join("\n");
}
