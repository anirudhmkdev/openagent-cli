import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { keywords, relevance } from "../intelligence/ranking";
import { redact } from "./events";
import { Workspace } from "./workspace";

const defaults = z
  .object({
    provider: z.string().min(1),
    model: z.string().min(1),
    baseURL: z.string().optional(),
  })
  .strict();

const memory = z
  .array(
    z.object({
      id: z.string().uuid(),
      text: z.string().min(1).max(500),
      anchors: z.record(z.string(), z.string()).optional(),
    }),
  )
  .max(32);

export type Defaults = z.infer<typeof defaults>;
export class Project {
  constructor(
    readonly root: string,
    readonly dataDir: string,
  ) {}
  private async directory() {
    const path = await realpath(this.root);
    const id = createHash("sha256")
      .update(process.platform === "win32" ? path.toLowerCase() : path)
      .digest("hex");
    return join(this.dataDir, "projects", id);
  }
  private async load(name: string) {
    try {
      return JSON.parse(await readFile(join(await this.directory(), name), "utf8"));
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  private async save(name: string, data: unknown) {
    const dir = await this.directory();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, name),
      temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
  async defaults() {
    return defaults.optional().parse(await this.load("defaults.json"));
  }
  async configure(selection: Defaults) {
    await this.save("defaults.json", defaults.parse(selection));
  }
  async notes() {
    return memory.parse((await this.load("memory.json")) ?? []);
  }
  async memoryCommand(command: string, input: string) {
    const notes = await this.notes();
    if (command === "memory") {
      return notes.map((n) => `${n.id}  ${redact(n.text)}`).join("\n") || "No project memories.";
    }
    const value = input.trim();
    if (command === "forget") {
      const remaining = notes.filter((n) => n.id !== value);
      if (remaining.length === notes.length) throw new Error("Use a memory ID from /memory.");
      await this.save("memory.json", remaining);
      return `Forgot project memory ${value}.`;
    }
    if (command !== "remember" || !value || value.length > 500)
      throw new Error("Provide a note of 1–500 characters.");
    if (
      redact(value) !== value ||
      /(?:password|api[_-]?key|token|secret)\s*[:=]|bearer\s+\S+|-----BEGIN .*PRIVATE KEY-----/i.test(value)
    )
      throw new Error("Refusing to remember possible credentials or control characters.");
    const existing = notes.find((n) => n.text === value);
    if (existing) return `Already remembered as ${existing.id}.`;
    if (notes.length >= 32) throw new Error("Forget a note before adding more (32 per project).");
    const note = { id: crypto.randomUUID(), text: value, anchors: await this.anchors(value) };
    await this.save("memory.json", [...notes, note]);
    return `Remembered in this project as ${note.id}.`;
  }
  private async anchors(text: string) {
    const paths = [...text.matchAll(/(?:^|\s)@(?:"([^"]+)"|([\w./-]+))/g)]
      .map((m) => m[1] ?? m[2]!.replace(/\.+$/, ""))
      .slice(0, 5);
    if (!paths.length) return;
    const workspace = new Workspace(this.root);
    const entries = await Promise.all(
      paths.map(async (path) => {
        const data = await workspace.read(path).catch(() => null);
        return [path, data === null ? "missing" : createHash("sha256").update(data).digest("hex")];
      }),
    );
    return Object.fromEntries(entries);
  }
  async ranked(query: string) {
    const words = keywords(query);
    const ranked = await Promise.all(
      (await this.notes()).map(async (n) => {
        const current = n.anchors ? await this.anchors(n.text) : undefined;
        const stale =
          !!n.anchors &&
          (Object.values(n.anchors).includes("missing") ||
            JSON.stringify(current) !== JSON.stringify(n.anchors));
        return { ...n, stale, score: relevance(words, keywords(n.text)) };
      }),
    );
    return ranked.sort((a, b) => b.score - a.score);
  }
  async refreshNote(id: string) {
    const notes = await this.notes(),
      note = notes.find((n) => n.id === id);
    if (!note) throw new Error("Unknown memory ID.");
    note.anchors = await this.anchors(note.text);
    await this.save("memory.json", notes);
    return "Refreshed project note.";
  }
}
