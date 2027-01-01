import { redact, safe } from "../core/events";
import type { Project } from "../core/project";
import type { Session, SessionStore } from "../core/session";
import type { TaskReport } from "../core/verification";

export type Suggestion = { id: string; text: string; reason: string };
export function suggest(task: string, report: TaskReport): Suggestion | undefined {
  // Keep proposals in the originating session only. No inferred text is used as memory until approval.
  const preference = task
    .split(/[\n.!?]\s+/)
    .find((s) =>
      /^(?:please )?(?:always |never |prefer |we (?:prefer|use) |our convention |use .+ instead of )/i.test(
        s.trim(),
      ),
    )
    ?.trim();
  const fix =
    report.status === "verified" && report.repairs && report.files[0]
      ? `When investigating ${task.slice(0, 100)} check @"${report.files[0]}" and rerun ${report.checks.at(-1)?.command}.`
      : undefined;
  const text = preference || fix;
  if (
    !text ||
    text.length > 500 ||
    redact(text) !== text ||
    /(?:key|password|token|bearer|secret|credentials?)\s*[:= ]/i.test(text)
  )
    return;
  return { id: crypto.randomUUID(), text, reason: preference ? "Developer preference" : "Verified repair" };
}

export async function manageMemory(
  project: Project,
  store: SessionStore,
  command: string,
  arg: string,
  session?: Session,
) {
  const [action, ...rest] = arg.trim().split(/\s+/);
  const value = rest.join(" ");
  if (command !== "memory") return project.memoryCommand(command, arg);
  if (action === "remove") return project.memoryCommand("forget", value);
  if (action === "export") return safe(await project.notes());
  if (action === "refresh") return project.refreshNote(value);
  if (action === "search" || !action) {
    const notes = await project.ranked(value);
    return safe(
      notes.filter((n) => !action || n.score > 0).map(({ id, text, stale }) => ({ id, text, stale })),
    );
  }
  if (!["review", "approve", "reject"].includes(action))
    throw new Error("Use memory search, review, approve, reject, refresh, remove or export.");
  const sessions = await store.list(project.root);
  if (action === "review") return safe(sessions.flatMap((s) => s.suggestions ?? []));
  const owner = sessions.find((s) => s.suggestions?.some((n) => n.id === value));
  const note = owner?.suggestions?.find((n) => n.id === value);
  if (!owner || !note) throw new Error("Unknown suggestion. Use /memory review.");
  const result =
    action === "approve" ? await project.memoryCommand("remember", note.text) : "Suggestion rejected.";
  owner.suggestions = owner.suggestions?.filter((n) => n.id !== value);
  if (session?.id === owner.id) session.suggestions = owner.suggestions;
  await store.save(owner);
  return result;
}
export function showMemory(result: Awaited<ReturnType<typeof manageMemory>>) {
  if (typeof result === "string") return result;
  return (
    result.map((n) => `${n.id}  ${n.text}${"stale" in n && n.stale ? " (stale)" : ""}`).join("\n") ||
    "No matching project memories."
  );
}
