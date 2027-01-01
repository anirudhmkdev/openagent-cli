import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { posix } from "node:path";
import type * as TS from "typescript-tsserver";
import { redact } from "../core/events";
import type { Workspace } from "../core/workspace";
import { keywords, relevance } from "./ranking";

const extensions = /\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|rb)$/i;
const javascript = /\.[cm]?[jt]sx?$/i;
const virtual = "/repo/";
type Definition = { name: string; line: number; position: number; kind: string };
type Entry = {
  version: string;
  text: string;
  definitions: Definition[];
  imports: string[];
  words: Map<string, number>;
  names: Map<string, number>;
  snapshot?: TS.IScriptSnapshot;
};
type Location = { path: string; line: number; source: string };
const compiler = () => createRequire(import.meta.url)("typescript-tsserver") as typeof TS;
function parse(path: string, text: string, version: string): Entry {
  const definitions: Definition[] = [],
    imports: string[] = [];
  const entry: Entry = { version, text, definitions, imports, words: keywords(text), names: new Map() };
  if (javascript.test(path)) {
    const ts = compiler();
    entry.snapshot = ts.ScriptSnapshot.fromString(text);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    function visit(node: TS.Node) {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        imports.push(node.moduleSpecifier.text);
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      )
        imports.push(node.arguments[0].text);
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isEnumDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isMethodSignature(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isVariableDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name)
      ) {
        const position = node.name.getStart(source);
        definitions.push({
          name: node.name.text,
          position,
          line: source.getLineAndCharacterOfPosition(position).line + 1,
          kind: ts.SyntaxKind[node.kind],
        });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  } else {
    for (const match of text.matchAll(
      /^\s*(?:(?:pub|public|private|async|static)\s+)*(class|def|fn|struct|trait|func|interface|enum|type)\s+([\w$]+)/gm,
    )) {
      definitions.push({
        name: match[2]!,
        line: text.slice(0, match.index).split("\n").length,
        position: match.index,
        kind: match[1]!,
      });
    }
    if (path.endsWith(".py"))
      for (const match of text.matchAll(/^(?:from|import)\s+([\w.]+)/gm))
        imports.push(`./${match[1]!.replace(/^\./, "").replaceAll(".", "/")}`);
  }
  entry.names = keywords([path, ...definitions.map((d) => d.name)].join(" "));
  return entry;
}
function resolveLocal(path: string, spec: string, files: Map<string, Entry>) {
  if (!spec.startsWith(".")) return;
  const base = posix.join(posix.dirname(path), spec),
    stem = base.replace(/\.[mc]?jsx?$/, "");
  for (const candidate of [base, stem, `${stem}/index`]) {
    if (files.has(candidate)) return candidate;
    for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs", ".py"])
      if (files.has(candidate + ext)) return candidate + ext;
  }
}

export class CodeIndex {
  private files = new Map<string, Entry>();
  private dependents = new Map<string, Set<string>>();
  private dependencies = new Map<string, Set<string>>();
  private service?: TS.LanguageService;
  private updating?: Promise<void>;
  private generation = 0;
  private frequency = new Map<string, number>();
  stats = { indexed: 0, reused: 0, skipped: 0 };
  constructor(private workspace: Workspace) {}
  async refresh(signal?: AbortSignal) {
    this.updating ??= this.scan(signal).finally(() => {
      this.updating = undefined;
    });
    await this.updating;
    return this;
  }
  private async scan(signal?: AbortSignal) {
    const paths = (await this.workspace.files(true)).filter((p) => extensions.test(p));
    const files = new Map<string, Entry>();
    let bytes = 0,
      reused = 0;
    // Keep both memory and AST work bounded. Unindexed files remain available via grep.
    for (let i = 0; i < paths.length && files.size < 2500 && bytes < 16_000_000; i += 16) {
      signal?.throwIfAborted();
      const batch = await Promise.all(
        paths.slice(i, i + 16).map(async (path) => {
          try {
            const meta = await stat(await this.workspace.path(path));
            if (meta.size > 192_000) return;
            const version = [meta.size, meta.mtimeMs, meta.ctimeMs, meta.ino].join(":");
            const cached = this.files.get(path);
            if (cached?.version === version) return { path, entry: cached };
            const text = await this.workspace.read(path, 192_000);
            return { path, entry: parse(path, text, version) };
          } catch (error: any) {
            if (error.code === "MODULE_NOT_FOUND") throw error;
            return;
          }
        }),
      );
      for (const item of batch)
        if (item && files.size < 2500 && bytes + item.entry.text.length <= 16_000_000) {
          if (this.files.get(item.path) === item.entry) reused++;
          files.set(item.path, item.entry);
          bytes += item.entry.text.length;
        }
    }
    this.stats = { indexed: files.size, reused, skipped: paths.length - files.size };
    if (reused === files.size && reused === this.files.size) return;
    this.files = files;
    this.generation++;
    this.frequency.clear();
    for (const entry of files.values())
      for (const word of entry.words.keys()) this.frequency.set(word, (this.frequency.get(word) ?? 0) + 1);
    this.dependencies.clear();
    this.dependents.clear();
    for (const [path, entry] of files)
      for (const spec of entry.imports) {
        const target = resolveLocal(path, spec, files);
        if (!target) continue;
        if (!this.dependencies.has(path)) this.dependencies.set(path, new Set());
        if (!this.dependents.has(target)) this.dependents.set(target, new Set());
        this.dependencies.get(path)!.add(target);
        this.dependents.get(target)!.add(path);
      }
  }
  private languageService() {
    const ts = compiler();
    const entry = (file: string) =>
      file.startsWith(virtual) ? this.files.get(file.slice(virtual.length)) : undefined;
    // No disk-backed TypeScript host, project plugins, tsconfig scripts or external type acquisition.
    this.service ??= ts.createLanguageService({
      getCompilationSettings: () => ({
        allowJs: true,
        checkJs: true,
        noLib: true,
        types: [],
        target: ts.ScriptTarget.Latest,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.Preserve,
      }),
      getCurrentDirectory: () => virtual,
      getDefaultLibFileName: () => "",
      getProjectVersion: () => String(this.generation),
      getScriptFileNames: () =>
        [...this.files.keys()].filter((p) => javascript.test(p)).map((p) => virtual + p),
      getScriptSnapshot: (file) => entry(file)?.snapshot,
      getScriptVersion: (file) => entry(file)?.version ?? "",
      fileExists: (file) => !!entry(file),
      readFile: (file) => entry(file)?.text,
    });
    return this.service;
  }
  private location(path: string, line: number): Location {
    return {
      path,
      line,
      source: redact(this.files.get(path)?.text.split("\n")[line - 1]?.trim().slice(0, 240) ?? ""),
    };
  }
  impact(query: string) {
    const definitions: (Location & { kind: string })[] = [],
      references = new Map<string, Location>();
    const seeds = new Set<string>();
    if (this.files.has(query)) seeds.add(query);
    for (const [path, file] of this.files)
      for (const d of file.definitions) {
        if (d.name !== query || definitions.length >= 30) continue;
        seeds.add(path);
        definitions.push({ ...this.location(path, d.line), kind: d.kind });
        if (!file.snapshot) continue;
        const service = this.languageService();
        for (const hit of service.getReferencesAtPosition(virtual + path, d.position) ?? []) {
          if (references.size >= 150) break;
          const target = hit.fileName.slice(virtual.length),
            text = this.files.get(target)?.text;
          if (text === undefined || (target === path && hit.textSpan.start === d.position)) continue;
          const line = text.slice(0, hit.textSpan.start).split("\n").length;
          references.set(`${target}:${line}`, this.location(target, line));
          seeds.add(target);
        }
      }
    const affected = new Set(seeds);
    for (const path of affected) for (const dep of this.dependents.get(path) ?? []) affected.add(dep);
    const files = [...affected].sort();
    return {
      query,
      definitions,
      references: [...references.values()],
      files,
      tests: files.filter((p) => /(?:^|[./_-])(?:tests?|spec)(?:[./_-]|$)/i.test(p)),
      stats: this.stats,
    };
  }
  map(limit: number) {
    const lines = [usingStats(this.stats)];
    for (const [path, entry] of this.files) {
      if (lines.length >= limit) {
        lines.push("… map truncated. Use impact or grep for detail.");
        break;
      }
      const names = entry.definitions
        .slice(0, 16)
        .map((d) => `${d.name}:${d.line}`)
        .join(", ");
      const deps = [...(this.dependencies.get(path) ?? [])].slice(0, 6).join(", ");
      lines.push(path + (names ? ` :: ${names}` : "") + (deps ? ` → ${deps}` : ""));
    }
    return lines.join("\n");
  }
  search(query: string, limit = 6, omit = new Set<string>()) {
    const words = keywords(query.slice(0, 4000)),
      scores = new Map<string, number>();
    for (const [word, weight] of words) {
      const count = this.frequency.get(word) ?? 0;
      words.set(word, weight * (1 + Math.log((this.files.size + 1) / (count + 1))));
    }
    const identifiers = new Set(
      (query.match(/[\w$]+/g) ?? []).filter((word) => word === query.trim() || /[a-z][A-Z]|[_$]/.test(word)),
    );
    const ranked = [...this.files]
      .map(([path, e]) => {
        const exact = e.definitions.some((d) => d.name.length > 2 && identifiers.has(d.name));
        const score =
          (query.includes(path) ? 40 : 0) +
          (exact ? 25 : 0) +
          relevance(words, e.names) * 2 +
          relevance(words, e.words);
        scores.set(path, score);
        return { path, score };
      })
      .sort((a, b) => b.score - a.score);
    for (const { path, score } of ranked.slice(0, 3))
      if (score > 0) {
        for (const related of [
          ...(this.dependencies.get(path) ?? []),
          ...(this.dependents.get(path) ?? []),
        ]) {
          scores.set(related, (scores.get(related) ?? 0) + score * 0.2);
        }
      }
    return [...scores]
      .filter(([p, s]) => s > 0 && !omit.has(p))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([path]) => {
        const lines = this.files.get(path)!.text.split("\n");
        let best = 0,
          index = 0;
        for (const [i, line] of lines.entries()) {
          const score = relevance(words, keywords(line.slice(0, 400)));
          if (score > best) {
            best = score;
            index = i;
          }
        }
        const first = Math.max(0, index - 2);
        return {
          path,
          line: first + 1,
          excerpt: redact(
            lines
              .slice(first, index + 5)
              .map((l) => l.slice(0, 220))
              .join("\n"),
          ).slice(0, 900),
        };
      });
  }
}
function usingStats(stats: CodeIndex["stats"]) {
  return `Project map · ${stats.indexed} indexed files · ${stats.skipped} skipped`;
}
const indexes = new WeakMap<Workspace, CodeIndex>();
export function indexFor(workspace: Workspace) {
  let index = indexes.get(workspace);
  if (!index) {
    index = new CodeIndex(workspace);
    indexes.set(workspace, index);
  }
  return index;
}
