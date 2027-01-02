import { z } from "zod";
import type { Session } from "../core/session";
import type { Workspace } from "../core/workspace";
import { snapshot } from "./git";

export const recoverySchema = z.object({
  task: z.string().max(16000),
  state: z.enum(["running", "interrupted", "failed", "complete"]),
  actions: z
    .array(z.object({ tool: z.string(), status: z.string() }))
    .max(100)
    .optional(),
  checkpoint: z
    .object({
      branch: z.string(),
      head: z.string(),
      paths: z.array(z.string()).max(500),
      fingerprint: z.string(),
      unavailable: z.array(z.string()).max(500),
    })
    .optional(),
});
export type Recovery = z.infer<typeof recoverySchema>;

export async function recoveryStatus(workspace: Workspace, session: Session) {
  const recovery = session.recovery;
  if (!recovery) throw new Error("This session has no saved task checkpoint.");
  const current = await snapshot(workspace).catch(() => undefined);
  const previous = recovery.checkpoint;
  const drift =
    !current ||
    !previous ||
    current.branch !== previous.branch ||
    current.head !== previous.head ||
    current.fingerprint !== previous.fingerprint ||
    !!current.unavailable.length ||
    !!previous.unavailable.length;
  return { ...recovery, drift, current, plan: session.todos, lastReport: session.lastReport };
}
