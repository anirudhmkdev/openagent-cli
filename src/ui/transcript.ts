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
function duration(ms: number) {
  return ms < 10 ? `${ms.toFixed(1)}ms` : `${(ms / 1000).toFixed(2)}s`;
}

export function thoughtEntry(id: string, detail: string, durationMs?: number | null): Entry {
  return {
    id,
    role: "thought",
    text: `+ 1 thought${durationMs == null ? "" : ` · ${duration(durationMs)}`}`,
    detail,
  };
}

export function replyMetadata(reply: Reply): Entry {
  const rate =
    reply.durationMs > 0 && reply.outputTokens !== undefined
      ? ` · ${((reply.outputTokens * 1000) / reply.durationMs).toFixed(1)} tok/s`
      : "";
  return {
    id: `meta-${reply.messageIndex}`,
    role: "meta",
    text: `${reply.mode.toUpperCase()} · ${reply.model} · ${duration(reply.durationMs)}${rate}`,
  };
}

export function buildEntries(messages: ModelMessage[], replies: Reply[] = []): Entry[] {
  const entries: Entry[] = [];
  const metadata = new Map(replies.map((reply) => [reply.messageIndex, reply]));
  for (const [index, message] of messages.entries()) {
    const start = entries.length;
    const reply = metadata.get(index);
    const thoughts: Entry[] = [];
    let thoughtIndex = 0;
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
        if (part.type === "reasoning" && message.role === "assistant") {
          const durationMs = reply?.thoughtDurationsMs?.[thoughtIndex++];
          if (part.text.trim()) thoughts.push(thoughtEntry(id, part.text, durationMs));
        } else if (part.type === "text")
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
    const answer = entries.findIndex(
      (entry, position) => position >= start && entry.role === "agent" && entry.text.trim(),
    );
    if (thoughts.length) entries.splice(answer < 0 ? start : answer, 0, ...thoughts);
    if (reply && answer >= 0) entries.push(replyMetadata(reply));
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
export function contextLines(step?: Reply): string[] {
  if (!step || step.inputTokens === undefined || step.outputTokens === undefined) return [];
  // AI SDK totals already include cache reads/writes and reasoning tokens.
  const total = step.inputTokens + step.outputTokens;
  const lines = [`${total.toLocaleString()} tokens`];
  if (step.contextLimit) lines.push(`${((total / step.contextLimit) * 100).toFixed(1)}% context`);
  if (
    step.inputTokens > 0 &&
    step.cacheReadTokens !== undefined &&
    step.cacheReadTokens <= step.inputTokens
  ) {
    const percent = (step.cacheReadTokens / step.inputTokens) * 100;
    lines.push(
      `${percent >= 99 && percent < 100 ? Math.floor(percent * 10) / 10 : Math.round(percent)}% cached`,
    );
  }
  return lines;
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
  const context = contextLines(latest);
  return [
    ...(context.length
      ? context
      : [
          `~${estimate.toLocaleString()} est tokens`,
          ...(limit ? [`${((estimate / limit) * 100).toFixed(1)}% est context`] : []),
        ]),
    ...(usage.inputTokens || usage.outputTokens
      ? [`${usage.inputTokens.toLocaleString()} input`, `${usage.outputTokens.toLocaleString()} output`]
      : []),
    ...(usage.cacheReadTokens ? [`Cache read ${usage.cacheReadTokens.toLocaleString()}`] : []),
    ...(usage.cacheWriteTokens ? [`Cache write ${usage.cacheWriteTokens.toLocaleString()}`] : []),
    ...(usage.reasoningTokens ? [`Reasoning ${usage.reasoningTokens.toLocaleString()}`] : []),
    cost,
  ].join("\n");
}
