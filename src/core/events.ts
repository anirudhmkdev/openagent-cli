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
  | { type: "tool-call"; id: string; tool: string; input: unknown }
  | { type: "tool-result"; id: string; tool: string; output: unknown; durationMs: number }
  | { type: "tool-error"; id: string; tool: string; error: string }
  | { type: "output"; tool: string; text: string }
  | { type: "todo"; items: Todo[] }
  | { type: "status"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number; cost: number }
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
