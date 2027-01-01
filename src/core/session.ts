import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ModelMessage } from "ai";
import type { ContextSummary } from "../intelligence/context";
import type { Suggestion } from "../memory/suggestions";
import type { Checkpoint } from "./checkpoints";
import { safe, type Todo } from "./events";
import type { TaskReport } from "./verification";
import type { Change } from "./workspace";

export type Session = {
  id: string;
  root: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ModelMessage[];
  usage: { inputTokens: number; outputTokens: number; cost: number };
  todos: Todo[];
  changes: Change[];
  checkpoints?: Checkpoint[];
  branch?: string | null;
  lastReport?: TaskReport;
  lastContext?: ContextSummary;
  suggestions?: Suggestion[];
  selection?: { provider: string; model: string; baseURL?: string; adapter?: string; factory?: string };
};
export function newSession(root: string): Session {
  return {
    id: crypto.randomUUID(),
    root: resolve(root),
    title: "New session",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    todos: [],
    changes: [],
  };
}
export class SessionStore {
  constructor(
    readonly directory = process.env.OPENAGENT_DATA_DIR ??
      join(homedir(), ".local", "share", "openagent", "sessions"),
  ) {}
  private file(id: string) {
    if (!/^[\da-f-]{36}$/i.test(id)) throw new Error("Invalid session ID");
    return join(this.directory, `${id}.json`);
  }
  async save(session: Session) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    session.updatedAt = new Date().toISOString();
    const file = this.file(session.id),
      temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(safe(session)), { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  async load(id: string, root: string): Promise<Session> {
    const session = JSON.parse(await readFile(this.file(id), "utf8")) as Session;
    if (resolve(session.root) !== resolve(root)) throw new Error("Session belongs to another project.");
    if (!Array.isArray(session.messages) || !Array.isArray(session.changes))
      throw new Error("Invalid session data.");
    return session;
  }
  async list(root: string): Promise<Session[]> {
    const files = await readdir(this.directory).catch(() => [] as string[]);
    const sessions = await Promise.all(
      files
        .filter((f) => f.endsWith(".json"))
        .map(async (f) => {
          try {
            return await this.load(f.slice(0, -5), root);
          } catch {
            return null;
          }
        }),
    );
    return sessions
      .filter((s): s is Session => s !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async delete(id: string, root: string) {
    await this.load(id, root);
    await unlink(this.file(id));
  }
}
