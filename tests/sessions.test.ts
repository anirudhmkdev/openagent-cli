import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints } from "../src/core/checkpoints";
import { registerSecret } from "../src/core/events";
import { newSession, SessionStore } from "../src/core/session";
import { Workspace } from "../src/core/workspace";

test("redo restores file-tool changes, refuses external edits and expires after new edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-redo-"));
  try {
    const workspace = new Workspace(root);
    await writeFile(join(root, "file.txt"), "A");
    const checkpoints = new Checkpoints(workspace),
      point = checkpoints.create("A");
    await workspace.write("file.txt", "B");
    await workspace.write("created.txt", "new");
    await checkpoints.restore(point);
    expect(await workspace.read("file.txt")).toBe("A");
    await checkpoints.redo();
    expect(await workspace.read("file.txt")).toBe("B");
    expect(await workspace.read("created.txt")).toBe("new");
    await checkpoints.restore(point);
    await writeFile(join(root, "file.txt"), "outside");
    await expect(checkpoints.redo()).rejects.toThrow("outside");
    expect(await workspace.read("file.txt")).toBe("outside");
    await writeFile(join(root, "file.txt"), "A");
    await workspace.write("other.txt", "new branch");
    await expect(checkpoints.redo()).rejects.toThrow("No redo");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("session forks preserve conversation without checkpoint or permission authority", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-fork-"));
  try {
    const store = new SessionStore(join(root, "sessions")),
      session = newSession(root);
    session.title = "Parser repair";
    session.messages = [
      { role: "user", content: "Fix parser" },
      { role: "assistant", content: "Verified parser." },
    ];
    session.selection = { provider: "compatible", model: "fixture", baseURL: "http://localhost:1/v1" };
    session.replies = [
      { messageIndex: 1, mode: "build", model: "previous/model", durationMs: 1500, outputTokens: 24 },
    ];
    session.changes = [{ path: "a.ts", before: "old", after: "new", diff: "diff" }];
    session.checkpoints = [
      { id: crypto.randomUUID(), index: 0, label: "before", createdAt: new Date().toISOString() },
    ];
    await store.save(session);
    const fork = await store.fork(session.id, root);
    expect(fork.id).not.toBe(session.id);
    expect(fork.messages).toEqual(session.messages);
    expect(fork.replies).toEqual(session.replies);
    expect((await store.load(session.id, root)).replies).toEqual(session.replies);
    expect((await store.fork(session.id, root, 0)).replies).toEqual([]);
    expect(fork.changes).toEqual([]);
    expect(fork.checkpoints ?? []).toEqual([]);
    expect(fork.usage.inputTokens).toBe(0);
    expect(fork.selection?.baseURL).toBe("http://localhost:1/v1");
    expect((await store.load(session.id, root)).changes).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("redo survives a saved session without trusting sanitized redo snapshots", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-redo-save-"));
  try {
    const store = new SessionStore(join(root, "sessions")),
      session = newSession(root),
      workspace = new Workspace(root);
    workspace.changes = session.changes;
    workspace.redoRecords = session.redoRecords ??= [];
    session.checkpoints = [];
    await writeFile(join(root, "file.txt"), "A");
    const points = new Checkpoints(workspace, session.checkpoints),
      point = points.create("start");
    await workspace.write("file.txt", "B");
    await points.restore(point);
    await store.save(session);
    const loaded = await store.load(session.id, root),
      resumed = new Workspace(root);
    resumed.changes = loaded.changes;
    resumed.redoRecords = loaded.redoRecords ??= [];
    await new Checkpoints(resumed, loaded.checkpoints).redo();
    expect(await resumed.read("file.txt")).toBe("B");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("redacted export and strict local import round-trip public history with a new identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-export-"));
  try {
    const store = new SessionStore(join(root, "sessions")),
      session = newSession(root);
    registerSecret("synthetic-export-secret-671923");
    session.title = "Export this";
    session.messages = [
      { role: "user", content: "Task synthetic-export-secret-671923" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Public answer" },
          { type: "reasoning", text: "Private provider reasoning" },
        ],
      },
    ];
    session.changes = [{ path: "a", before: "old", after: "new", diff: "diff" }];
    await store.save(session);
    const text = await store.exportSession(session.id, root);
    expect(text).not.toContain("synthetic-export-secret");
    expect(text).not.toContain("Private provider reasoning");
    expect(text).toContain("Public answer");
    const imported = await store.importSession(text, root);
    expect(imported.id).not.toBe(session.id);
    expect(imported.changes).toEqual([]);
    expect(imported.checkpoints ?? []).toEqual([]);
    expect(JSON.stringify(imported.messages)).toContain("Public answer");
    await expect(store.importSession('{"format":"other","version":1}', root)).rejects.toThrow("Invalid");
    expect((await store.search(root, "Public answer")).length).toBe(2);
    await store.rename(imported.id, root, "Renamed");
    expect((await store.load(imported.id, root)).title).toBe("Renamed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
