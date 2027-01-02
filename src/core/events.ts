import type { TaskReport } from "./verification";

export type Mode = "plan" | "build";
export type Decision = "once" | "always" | "deny";
export type Action = {
  tool: string;
  target: string;
  kind: "read" | "write" | "command" | "network" | "extension";
};
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "thought"; text: string; durationMs?: number }
  | { type: "tool-call"; id: string; tool: string; input: unknown }
  | { type: "tool-result"; id: string; tool: string; output: unknown; durationMs: number }
  | { type: "tool-error"; id: string; tool: string; error: string }
  | { type: "output"; tool: string; text: string }
  | { type: "todo"; items: Todo[] }
  | { type: "status"; text: string }
  | { type: "mcp-status" }
  | { type: "reply"; reply: import("./session").Reply }
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      cost: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { type: "request"; overheadMs: number }
  | { type: "report"; report: TaskReport }
  | { type: "context"; summary: import("../intelligence/context").ContextSummary }
  | { type: "done"; interrupted: boolean }
  | { type: "error"; error: string };
export type Todo = { text: string; status: "pending" | "in_progress" | "done" };
export type Emit = (event: AgentEvent) => void;

const secrets = new Set<string>();
export function registerSecret(value: string) {
  if (value.length > 3) secrets.add(value);
}
export function redact(text: string): string {
  let output = text.replace(/(?:\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\))/g, "");
  for (const value of secrets) output = output.split(value).join("[REDACTED]");
  return output
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,})\b/g, "[REDACTED]")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}
export function safe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "string" ? redact(v) : v))) as T;
}
export const errorMessage = (error: unknown) =>
  redact(error instanceof Error ? error.message : String(error));

export function streamingEmitter(sink: Emit): Emit {
  const pending = new Map<string, { event: AgentEvent; text: string }>();
  return (event) => {
    if (event.type === "text" || event.type === "output") {
      const key = event.type === "text" ? "text" : event.tool;
      const text = redact((pending.get(key)?.text ?? "") + event.text);
      const keep = Math.max(256, ...[...secrets].map((s) => s.length));
      const split = Math.max(0, text.length - keep);
      if (split) sink(safe({ ...event, text: text.slice(0, split) }));
      pending.set(key, { event, text: text.slice(split) });
      return;
    }
    if (["tool-result", "tool-error", "usage", "error", "done"].includes(event.type)) {
      for (const { event: original, text } of pending.values())
        if (text) {
          let tail = text;
          // A boundary may fall in the middle of a credential. Never release its prefix.
          for (const secret of secrets) {
            for (let n = Math.min(secret.length - 1, tail.length); n > 0; n--) {
              if (tail.endsWith(secret.slice(0, n))) {
                tail = `${tail.slice(0, -n)}[REDACTED]`;
                break;
              }
            }
          }
          tail = tail.replace(/(?:sk-|gh[pousr]_)[\w-]*$/g, "[REDACTED]");
          sink(safe({ ...original, text: tail } as AgentEvent));
        }
      pending.clear();
    }
    sink(safe(event));
  };
}
