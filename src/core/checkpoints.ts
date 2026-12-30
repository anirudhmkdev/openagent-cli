import { readFile, unlink } from "node:fs/promises";
import type { Workspace } from "./workspace";
export type Checkpoint = { id: string; label: string; index: number; createdAt: string };
export class Checkpoints {
  constructor(
    readonly workspace: Workspace,
    readonly entries: Checkpoint[] = [],
  ) {}
  create(label: string): Checkpoint {
    const point = {
      id: crypto.randomUUID(),
      label,
      index: this.workspace.changes.length,
      createdAt: new Date().toISOString(),
    };
    this.entries.push(point);
    return point;
  }
  async restore(checkpoint: Checkpoint) {
    if (!this.entries.some((p) => p.id === checkpoint.id)) throw new Error("Unknown checkpoint.");
    const changes = this.workspace.changes.slice(checkpoint.index),
      files = new Map<string, { before: string | null; after: string | null }>();
    for (const change of changes) {
      const existing = files.get(change.path);
      files.set(change.path, { before: existing ? existing.before : change.before, after: change.after });
    }
    for (const [path, change] of files) {
      const target = await this.workspace.path(path);
      const current = await readFile(target, "utf8").catch((e: any) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (current !== change.after)
        throw new Error(`Cannot restore ${path}: changed outside OpenAgent. No files were restored.`);
    }
    const restored: { path: string; after: string | null }[] = [];
    const history = [...this.workspace.changes];
    try {
      for (const [path, change] of files) {
        if (change.before === null) await unlink(await this.workspace.path(path));
        else await this.workspace.write(path, change.before);
        restored.push({ path, after: change.after });
      }
      this.workspace.changes.splice(checkpoint.index);
      this.entries.splice(this.entries.findIndex((p) => p.id === checkpoint.id) + 1);
    } catch (error) {
      for (const change of restored.reverse()) {
        if (change.after === null) await this.workspace.remove(change.path);
        else await this.workspace.write(change.path, change.after);
      }
      this.workspace.changes.splice(0, this.workspace.changes.length, ...history);
      throw error;
    }
    return { files: [...files.keys()], checkpoint: checkpoint.label };
  }
}
