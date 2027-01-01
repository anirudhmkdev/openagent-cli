import type { Change, Workspace } from "./workspace";
export type Checkpoint = { id: string; label: string; index: number; createdAt: string };
export type RedoRecord = { index: number; label: string; changes: Change[]; checkpoints: Checkpoint[] };
type Transition = { before: string | null; after: string | null };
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
  private transitions(changes: Change[]) {
    const files = new Map<string, Transition>();
    for (const change of changes) {
      if (change.restorable === false) throw new Error("Cannot restore a sanitized snapshot.");
      if (change.before?.includes("[REDACTED]") || change.after?.includes("[REDACTED]"))
        throw new Error("Cannot restore a redacted snapshot.");
      const previous = files.get(change.path);
      if (previous && previous.after !== change.before)
        throw new Error(`Cannot restore ${change.path}: changed outside OpenAgent between edits.`);
      files.set(change.path, { before: previous ? previous.before : change.before, after: change.after });
    }
    return files;
  }
  private async apply(files: Map<string, Transition>, direction: "before" | "after") {
    const expected = direction === "before" ? "after" : "before";
    for (const [path, change] of files) {
      const current = await this.workspace.read(path).catch((error: any) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (current !== change[expected])
        throw new Error(`Cannot restore ${path}: changed outside OpenAgent. No files were restored.`);
    }
    const history = [...this.workspace.changes],
      redo = [...this.workspace.redoRecords],
      completed: { path: string; original: string | null }[] = [];
    try {
      for (const [path, change] of files) {
        if (change.before === change.after) continue;
        if (change[direction] === null) await this.workspace.remove(path);
        else await this.workspace.write(path, change[direction]!);
        completed.push({ path, original: change[expected] });
      }
    } catch (error) {
      const failures: unknown[] = [];
      for (const change of completed.reverse()) {
        try {
          if (change.original === null) await this.workspace.remove(change.path);
          else await this.workspace.write(change.path, change.original);
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      if (failures.length)
        throw new AggregateError(
          [error, ...failures],
          "Restoration and recovery both failed. Current change history was retained; inspect files before continuing.",
        );
      this.workspace.changes.splice(0, this.workspace.changes.length, ...history);
      this.workspace.redoRecords.splice(0, this.workspace.redoRecords.length, ...redo);
      throw error;
    }
  }
  async restore(checkpoint: Checkpoint) {
    const point = this.entries.find((p) => p.id === checkpoint.id);
    if (!point) throw new Error("Unknown checkpoint.");
    if (!Number.isInteger(point.index) || point.index < 0 || point.index > this.workspace.changes.length)
      throw new Error("Invalid checkpoint index.");
    const changes = this.workspace.changes.slice(point.index),
      files = this.transitions(changes),
      redo = [...this.workspace.redoRecords],
      entries = [...this.entries];
    await this.apply(files, "before");
    this.workspace.changes.splice(point.index);
    this.entries.splice(this.entries.findIndex((p) => p.id === point.id) + 1);
    if (changes.length)
      this.workspace.redoRecords.splice(0, this.workspace.redoRecords.length, ...redo, {
        index: point.index,
        label: point.label,
        changes,
        checkpoints: entries,
      });
    return { files: [...files.keys()], checkpoint: point.label };
  }
  async redo() {
    const records = [...this.workspace.redoRecords],
      record = records.at(-1);
    if (!record || record.index !== this.workspace.changes.length)
      throw new Error("No redo is available; new edits invalidate redo.");
    const files = this.transitions(record.changes);
    await this.apply(files, "after");
    this.workspace.changes.splice(
      record.index,
      this.workspace.changes.length - record.index,
      ...record.changes,
    );
    const merged = new Map([...this.entries, ...record.checkpoints].map((point) => [point.id, point]));
    this.entries.splice(0, this.entries.length, ...[...merged.values()].sort((a, b) => a.index - b.index));
    this.workspace.redoRecords.splice(0, this.workspace.redoRecords.length, ...records.slice(0, -1));
    return { files: [...files.keys()], checkpoint: record.label };
  }
}
