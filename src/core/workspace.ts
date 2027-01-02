import { realpathSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createTwoFilesPatch } from "diff";
import type { RedoRecord } from "./checkpoints";

const hidden =
  /^(?:\.git|\.openagent|\.qa|\.superpowers|\.codebase-memory|node_modules|\.next|dist|build|coverage|\.cache|\.aws|\.ssh|\.codex|\.agents)$/i;
export const protectedName =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|credentials(?:\.json)?|auth\.json|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx))$/i;
export const excluded = (path: string) =>
  path.split(/[\\/]/).some((part) => hidden.test(part) || protectedName.test(part));
export type Change = {
  path: string;
  before: string | null;
  after: string | null;
  diff: string;
  restorable?: boolean;
};

export class Workspace {
  readonly root: string;
  changes: Change[] = [];
  beforeWrite?: (path: string, deleting: boolean) => Promise<void>;
  redoRecords: RedoRecord[] = [];
  private cached?: { time: number; paths: string[] };
  private scanning?: Promise<string[]>;
  constructor(root: string) {
    this.root = realpathSync(resolve(root));
  }
  async path(path: string): Promise<string> {
    if (path.includes("\0") || excluded(path)) throw new Error(`Access to protected path: ${path}`);
    const target = resolve(this.root, path);
    if (!this.inside(target)) throw new Error(`Path outside project: ${path}`);
    const requested = relative(this.root, target);
    if (
      process.platform === "win32" &&
      requested
        .split(/[\\/]/)
        .some(
          (part) =>
            /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
            /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part),
        )
    )
      throw new Error(`Invalid or protected Windows path: ${path}`);
    const canonicalRoot = await realpath(this.root);
    let ancestor = target;
    while (true) {
      try {
        const actual = await realpath(ancestor);
        const rel = relative(canonicalRoot, actual);
        if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
          throw new Error(`Symlink points outside project: ${path}`);
        if (excluded(rel)) throw new Error(`Symlink points to protected path: ${path}`);
        break;
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
        const parent = dirname(ancestor);
        if (parent === ancestor) throw e;
        ancestor = parent;
      }
    }
    return target;
  }
  private inside(path: string) {
    const rel = relative(this.root, path);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  }
  async read(path: string, maxBytes = 512_000): Promise<string> {
    const target = await this.path(path);
    const metadata = await stat(target);
    if (!metadata.isFile()) throw new Error("Only regular text files can be read.");
    if (metadata.size > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes; read a smaller file.`);
    const data = await readFile(target);
    if (data.includes(0)) throw new Error("Binary file; use a dedicated format tool.");
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw new Error("File is not valid UTF-8; refusing a lossy text edit.");
    }
  }
  async write(path: string, content: string): Promise<Change> {
    if (Buffer.byteLength(content) > 512_000) throw new Error("Output exceeds 512000 bytes.");
    const target = await this.path(path);
    let before: string | null = null;
    try {
      before = await this.read(path);
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
    await this.beforeWrite?.(relative(this.root, target), false);
    await mkdir(dirname(target), { recursive: true });
    // Recheck after creating parents; no symlink traversal through newly created directories.
    await this.path(path);
    const temp = `${target}.oa-${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temp, content, { flag: "wx" });
      if (before !== null) await chmod(temp, (await stat(target)).mode);
      await rename(temp, target);
    } finally {
      await unlink(temp).catch(() => {});
    }
    this.cached = undefined;
    const change = {
      path: relative(this.root, target).replaceAll("\\", "/"),
      before,
      after: content,
      diff: createTwoFilesPatch(path, path, before ?? "", content, "before", "after"),
    };
    this.changes.push(change);
    this.redoRecords.splice(0);
    return change;
  }
  async edit(path: string, oldText: string, newText: string): Promise<Change> {
    if (!oldText) throw new Error("oldText must be nonempty and occur exactly once.");
    const content = await this.read(path);
    if (content.split(oldText).length !== 2)
      throw new Error("oldText must occur exactly once; read the current file and retry.");
    return this.write(
      path,
      content.replace(oldText, () => newText),
    );
  }
  async files(refresh = false): Promise<string[]> {
    if (!refresh && this.cached && performance.now() - this.cached.time < 2000) return this.cached.paths;
    if (this.scanning) return this.scanning;
    this.scanning = this.scanFiles().finally(() => {
      this.scanning = undefined;
    });
    return this.scanning;
  }
  async remove(path: string): Promise<Change> {
    const target = await this.path(path),
      before = await this.read(path);
    await this.beforeWrite?.(relative(this.root, target), true);
    await unlink(target);
    this.cached = undefined;
    const change = {
      path: relative(this.root, target).replaceAll("\\", "/"),
      before,
      after: null,
      diff: createTwoFilesPatch(path, "/dev/null", before, "", "before", "deleted"),
    };
    this.changes.push(change);
    this.redoRecords.splice(0);
    return change;
  }
  private async scanFiles(): Promise<string[]> {
    const paths: string[] = [];
    const { default: ignore } = await import("ignore");
    type Scope = { base: string; matcher: ReturnType<typeof ignore> };
    const walk = async (dir: string, prefix: string, parents: Scope[]) => {
      const rules = await readFile(join(dir, ".gitignore"), "utf8").catch((error: any) => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      const scopes = rules ? [...parents, { base: prefix, matcher: ignore().add(rules) }] : parents;
      const entries = await readdir(dir, { withFileTypes: true });
      await Promise.all(
        entries
          .filter((e) => !excluded(e.name))
          .map(async (e) => {
            const rel = prefix + e.name;
            if (e.isSymbolicLink()) return;
            let ignored = false;
            for (const scope of scopes) {
              const check = scope.matcher.test(rel.slice(scope.base.length) + (e.isDirectory() ? "/" : ""));
              if (check.ignored) ignored = true;
              else if (check.unignored) ignored = false;
            }
            if (ignored) return;
            if (e.isDirectory()) await walk(join(dir, e.name), `${rel}/`, scopes);
            else if (e.isFile()) paths.push(rel);
          }),
      );
    };
    await walk(this.root, "", []);
    paths.sort();
    this.cached = { time: performance.now(), paths };
    return paths;
  }
  async list(path = ".") {
    const target = await this.path(path);
    return (await readdir(target, { withFileTypes: true }))
      .filter((e) => !excluded(e.name))
      .map((e) => ({
        name: e.name,
        type: e.isDirectory() ? "directory" : e.isSymbolicLink() ? "symlink" : "file",
      }));
  }
  async glob(pattern: string) {
    const matcher = new Bun.Glob(pattern);
    return (await this.files()).filter((path) => matcher.match(path));
  }
  async grep(
    query: string,
    glob = "**/*",
    limit = 100,
    signal?: AbortSignal,
  ): Promise<{ path: string; line: number; text: string }[]> {
    if (!query) throw new Error("Search query cannot be empty.");
    const { fastSearch } = await import("./search");
    const fast = await fastSearch(this.root, query, glob, limit, excluded, signal);
    if (fast) return fast;
    const found: { path: string; line: number; text: string }[] = [];
    const files = await this.glob(glob);
    // Bounded workers avoid exhausting file descriptors in large repositories.
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(16, files.length) }, async () => {
        while (next < files.length && found.length < limit) {
          signal?.throwIfAborted();
          const path = files[next++]!;
          try {
            const text = await this.read(path, 256_000);
            for (const [i, line] of text.split("\n").entries()) {
              if (line.includes(query) && found.length < limit)
                found.push({ path, line: i + 1, text: line.slice(0, 500) });
            }
          } catch (e: any) {
            if (e.code && !["EACCES", "ENOENT"].includes(e.code)) throw e;
          }
        }
      }),
    );
    return found.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  }
}
