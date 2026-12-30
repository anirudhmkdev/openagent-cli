import { childEnvironment } from "./process";
export type SearchMatch = { path: string; line: number; text: string };
export async function fastSearch(
  root: string,
  query: string,
  glob: string,
  limit: number,
  excluded: (path: string) => boolean,
  signal?: AbortSignal,
): Promise<SearchMatch[] | null> {
  let executable: string;
  try {
    const { rgPath } = await import("@vscode/ripgrep");
    if (!(await Bun.file(rgPath).exists())) return null;
    executable = rgPath;
  } catch {
    return null;
  }
  const denied = [
    ".git",
    ".openagent",
    ".qa",
    ".superpowers",
    ".codebase-memory",
    "node_modules",
    ".next",
    "dist",
    "build",
    "coverage",
    ".cache",
    ".aws",
    ".ssh",
    ".codex",
    ".agents",
  ];
  const patterns = [
    ...denied.map((dir) => `!**/${dir}/**`),
    "!**/.env*",
    "!**/.npmrc",
    "!**/.netrc",
    "!**/credentials",
    "!**/credentials.json",
    "!**/auth.json",
    "!**/id_rsa",
    "!**/id_ed25519",
    "!**/*.{pem,key,p12,pfx}",
  ];
  const args = [
    executable,
    "--json",
    "--fixed-strings",
    "--line-number",
    "--no-messages",
    "--hidden",
    "--no-ignore-parent",
    "--no-require-git",
    "--max-filesize",
    "256000",
    ...patterns.map((pattern) => `--iglob=${pattern}`),
    "-e",
    query,
    ".",
  ];
  signal?.throwIfAborted();
  const child = Bun.spawn(args, {
    cwd: root,
    env: childEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const abort = () => child.kill(),
    timer = setTimeout(abort, 15000);
  signal?.addEventListener("abort", abort, { once: true });
  const found: SearchMatch[] = [];
  const matcher = new Bun.Glob(glob);
  let buffer = "",
    bytes = 0;
  const decoder = new TextDecoder();
  const stderr = new Response(child.stderr).text();
  try {
    outer: for await (const chunk of child.stdout) {
      bytes += chunk.length;
      if (bytes > 8_000_000) throw new Error("Search output limit reached. Narrow the query or file glob.");
      buffer += decoder.decode(chunk, { stream: true });
      while (true) {
        const end = buffer.indexOf("\n");
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (message.type !== "match") continue;
        const data = message.data,
          path = data.path?.text?.replaceAll("\\", "/").replace(/^\.\//, "");
        if (!path || excluded(path) || !matcher.match(path) || typeof data.lines?.text !== "string") continue;
        found.push({
          path: path.replaceAll("\\", "/"),
          line: data.line_number,
          text: data.lines.text.replace(/[\r\n]+$/, "").slice(0, 500),
        });
        if (found.length >= limit) {
          child.kill();
          break outer;
        }
      }
    }
    const code = await child.exited;
    signal?.throwIfAborted();
    if (code > 1 && found.length < limit) throw new Error(`Search failed: ${(await stderr).slice(0, 500)}`);
    return found.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    if (child.exitCode === null) child.kill();
  }
}
