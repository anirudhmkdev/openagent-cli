import { realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ModelMessage } from "ai";
import { z } from "zod";
import type { ContextSummary } from "../intelligence/context";
import type { Suggestion } from "../memory/suggestions";
import { type Recovery, recoverySchema } from "../workflows/recovery";
import type { Checkpoint, RedoRecord } from "./checkpoints";
import { validateProviderOptions } from "./config";
import { safe, type Todo } from "./events";
import type { TaskReport } from "./verification";
import type { Change } from "./workspace";

const replySchema = z.object({
  messageIndex: z.number().int().nonnegative(),
  model: z.string().min(1),
  mode: z.enum(["plan", "build"]),
  durationMs: z.number().finite().nonnegative(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  thoughtDurationsMs: z.array(z.number().finite().nonnegative().nullable()).optional(),
  contextLimit: z.number().int().positive().optional(),
});
export type Reply = z.infer<typeof replySchema>;

const sessionSchema = z.object({
  id: z.string().uuid(),
  root: z.string(),
  canonicalRoot: z.string().optional(),
  title: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  messages: z.array(
    z
      .object({
        role: z.enum(["user", "assistant", "system", "tool"]),
        content: z.union([z.string(), z.array(z.unknown())]),
      })
      .passthrough(),
  ),
  replies: z.array(replySchema).optional(),
  usage: z.object({
    inputTokens: z.number().finite().nonnegative(),
    outputTokens: z.number().finite().nonnegative(),
    cost: z.number().finite().nonnegative(),
    cacheReadTokens: z.number().finite().nonnegative().optional(),
    cacheWriteTokens: z.number().finite().nonnegative().optional(),
    reasoningTokens: z.number().finite().nonnegative().optional(),
  }),
  todos: z.array(z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "done"]) })),
  changes: z.array(
    z.object({
      path: z.string(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      diff: z.string(),
      restorable: z.boolean().optional(),
    }),
  ),
  checkpoints: z
    .array(
      z.object({
        id: z.string().uuid(),
        label: z.string(),
        index: z.number().int().nonnegative(),
        createdAt: z.string().datetime(),
      }),
    )
    .optional(),
  redoRecords: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        label: z.string(),
        changes: z.array(
          z.object({
            path: z.string(),
            before: z.string().nullable(),
            after: z.string().nullable(),
            diff: z.string(),
            restorable: z.boolean().optional(),
          }),
        ),
        checkpoints: z.array(
          z.object({
            id: z.string().uuid(),
            label: z.string(),
            index: z.number().int().nonnegative(),
            createdAt: z.string().datetime(),
          }),
        ),
      }),
    )
    .optional(),
  recovery: recoverySchema.optional(),
  branch: z.string().nullable().optional(),
  lastReport: z.unknown().optional(),
  lastContext: z.unknown().optional(),
  suggestions: z
    .array(z.object({ id: z.string().uuid(), text: z.string().min(1).max(500), reason: z.string() }))
    .max(10)
    .optional(),
  selection: z
    .object({
      provider: z.string(),
      model: z.string(),
      baseURL: z.string().optional(),
      adapter: z.string().optional(),
      factory: z.string().optional(),
      options: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

export type Session = {
  id: string;
  root: string;
  canonicalRoot?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ModelMessage[];
  replies?: Reply[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    cost: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
  };
  todos: Todo[];
  changes: Change[];
  checkpoints?: Checkpoint[];
  recovery?: Recovery;
  branch?: string | null;
  lastReport?: TaskReport;
  lastContext?: ContextSummary;
  suggestions?: Suggestion[];
  redoRecords?: RedoRecord[];
  selection?: {
    provider: string;
    model: string;
    baseURL?: string;
    adapter?: string;
    factory?: string;
    options?: Record<string, unknown>;
  };
};
export function defaultTitle(createdAt: string) {
  return `New session - ${createdAt}`;
}

export function newSession(root: string): Session {
  const createdAt = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    root: realpathSync(resolve(root)),
    canonicalRoot: realpathSync(resolve(root)),
    title: defaultTitle(createdAt),
    createdAt,
    updatedAt: createdAt,
    messages: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    },
    todos: [],
    changes: [],
    redoRecords: [],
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
    validateProviderOptions({ baseURL: session.selection?.baseURL, ...session.selection?.options });
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    session.updatedAt = new Date().toISOString();
    const file = this.file(session.id),
      temp = `${file}.${crypto.randomUUID()}.tmp`;
    const parsed = sessionSchema.safeParse(session);
    if (!parsed.success) throw new Error("Invalid session data.");
    const sanitized = safe(parsed.data as Session);
    sanitized.changes = sanitized.changes.map((change, index) => {
      const original = session.changes[index]!;
      return {
        ...change,
        restorable:
          original.restorable !== false &&
          change.path === original.path &&
          change.before === original.before &&
          change.after === original.after,
      };
    });
    sanitized.redoRecords = sanitized.redoRecords?.map((record, index) => ({
      ...record,
      changes: record.changes.map((change, n) => {
        const original = session.redoRecords![index]!.changes[n]!;
        return {
          ...change,
          restorable:
            original.restorable !== false &&
            change.path === original.path &&
            change.before === original.before &&
            change.after === original.after,
        };
      }),
    }));
    try {
      await writeFile(temp, JSON.stringify(sanitized), { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  async load(id: string, root: string): Promise<Session> {
    const parsed = sessionSchema.safeParse(JSON.parse(await readFile(this.file(id), "utf8")));
    if (!parsed.success) throw new Error("Invalid session data.");
    const session = parsed.data as Session;
    try {
      validateProviderOptions(session.selection?.options);
    } catch {
      throw new Error("Invalid session provider options: use secure login for credentials.");
    }
    if (
      session.id !== id ||
      session.checkpoints?.some((p) => p.index > session.changes.length) ||
      session.replies?.some(
        (reply, index) =>
          session.messages[reply.messageIndex]?.role !== "assistant" ||
          (index > 0 && session.replies![index - 1]!.messageIndex >= reply.messageIndex),
      )
    )
      throw new Error("Invalid session data.");
    let actualRoot: string;
    try {
      actualRoot = realpathSync(resolve(root));
    } catch {
      throw new Error("Session belongs to another project.");
    }
    if (!session.canonicalRoot && resolve(session.root) === resolve(root) && session.root === actualRoot) {
      session.canonicalRoot = actualRoot;
      for (const change of session.changes) change.restorable = false;
      session.redoRecords = [];
    }
    if (session.canonicalRoot !== actualRoot)
      throw new Error("Session belongs to another project or lacks a verified canonical identity.");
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
  async fork(id: string, root: string, before?: number): Promise<Session> {
    const source = await this.load(id, root),
      cutoff = before ?? source.messages.length;
    if (
      !Number.isInteger(cutoff) ||
      cutoff < 0 ||
      cutoff > source.messages.length ||
      (cutoff < source.messages.length && source.messages[cutoff]?.role !== "user")
    )
      throw new Error("Fork at a complete user-exchange boundary.");
    const session = newSession(root);
    session.title = `${source.title} (fork)`.slice(0, 160);
    session.messages = structuredClone(source.messages.slice(0, cutoff));
    session.replies = source.replies?.filter((reply) => reply.messageIndex < cutoff);
    session.selection = structuredClone(source.selection);
    await this.save(session);
    return session;
  }
  async rename(id: string, root: string, title: string) {
    const session = await this.load(id, root),
      name = safe(title).trim();
    if (!name || name.length > 160) throw new Error("Session title must contain 1–160 characters.");
    session.title = name;
    await this.save(session);
    return session;
  }
  async search(root: string, query: string) {
    const needle = query.trim().toLowerCase();
    if (!needle) throw new Error("Enter a session search query.");
    return (await this.list(root))
      .flatMap((session) => {
        const text = JSON.stringify(portableMessages(session.messages)),
          index = text.toLowerCase().indexOf(needle);
        return index >= 0 || session.title.toLowerCase().includes(needle)
          ? [
              {
                id: session.id,
                title: session.title,
                preview: safe(text.slice(Math.max(0, index - 50), Math.max(0, index - 50) + 220)),
              },
            ]
          : [];
      })
      .slice(0, 30);
  }
  async exportSession(id: string, root: string) {
    const session = await this.load(id, root);
    return JSON.stringify(
      safe({
        format: "openagent-session",
        version: 1,
        session: {
          ...session,
          messages: portableMessages(session.messages),
          replies: session.replies?.map(({ thoughtDurationsMs, ...reply }) => reply),
        },
      }),
      null,
      2,
    );
  }
  async importSession(text: string, root: string): Promise<Session> {
    if (Buffer.byteLength(text) > 32_000_000) throw new Error("Session import exceeds 32 MB.");
    let value: any;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error("Invalid session import JSON.");
    }
    if (value?.format !== "openagent-session" || value.version !== 1)
      throw new Error("Invalid session export format or version.");
    const parsed = sessionSchema.safeParse(value.session);
    if (!parsed.success) throw new Error("Invalid session import data.");
    const session = newSession(root);
    session.title = safe(parsed.data.title).slice(0, 160) || "Imported session";
    session.messages = portableMessages(parsed.data.messages as ModelMessage[]);
    session.replies = safe(parsed.data.replies ?? []).filter(
      (reply) => session.messages[reply.messageIndex]?.role === "assistant",
    );
    session.replies.sort((a, b) => a.messageIndex - b.messageIndex);
    session.replies = session.replies.filter(
      (reply, index, all) => reply.messageIndex !== all[index - 1]?.messageIndex,
    );
    // Imported data never grants restore authority or supplies endpoints/adapters.
    await this.save(session);
    return session;
  }
  async importFile(path: string, root: string) {
    if (/^https?:/i.test(path)) throw new Error("Import accepts a local file path.");
    const file = resolve(root, path),
      info = await stat(file);
    if (!info.isFile() || info.size > 32_000_000)
      throw new Error("Session import must be a regular local file under 32 MB.");
    return this.importSession(await readFile(file, "utf8"), root);
  }
  async exportFile(id: string, root: string, format: "json" | "markdown" = "json") {
    const json = await this.exportSession(id, root),
      session = JSON.parse(json).session as Session;
    const text =
      format === "json"
        ? json
        : `# ${session.title}\n\n${session.messages.map((m) => `## ${m.role}\n\n${typeof m.content === "string" ? m.content : JSON.stringify(m.content, null, 2)}`).join("\n\n")}\n`;
    const directory = join(this.directory, "exports");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, `${id}-${crypto.randomUUID()}.${format === "json" ? "json" : "md"}`);
    await writeFile(file, text, { flag: "wx", mode: 0o600 });
    return file;
  }
}

function portableMessages(messages: ModelMessage[]): ModelMessage[] {
  return safe(
    messages.map((message) => {
      if (typeof message.content === "string") return message;
      const content = message.content.flatMap((part: any) => {
        if (part?.type === "reasoning") return [];
        if (part?.type === "image" || part?.type === "file")
          return [{ type: "text", text: "[Attachment omitted from portable transcript]" }];
        if (!part || !["text", "tool-call", "tool-result"].includes(part.type)) return [];
        return [part];
      });
      return { ...message, content };
    }) as ModelMessage[],
  );
}
