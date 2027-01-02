import { type ToolSet, tool } from "ai";
import { applyPatch, parsePatch } from "diff";
import { z } from "zod";
import { abortable } from "./async";
import { type Emit, errorMessage, safe, type Todo } from "./events";
import type { Policy } from "./policy";
import { childEnvironment, terminateTree } from "./process";
import type { Workspace } from "./workspace";

export type ToolContext = {
  workspace: Workspace;
  policy: Policy;
  emit: Emit;
  signal: AbortSignal;
  mutations?: { tail: Promise<void> };
  ask: (question: string) => Promise<string>;
  subagent?: (task: string, agent?: string) => Promise<string>;
  command?: (command: string, signal: AbortSignal, emit: Emit) => Promise<unknown>;
  onChange?: () => Promise<unknown>;
  onTodo?: (items: Todo[]) => void;
  commandShell?: string;
};

export async function hostCommand(
  root: string,
  command: string,
  signal: AbortSignal,
  emit: Emit,
  timeout = 120_000,
  argvOverride?: string[],
) {
  signal.throwIfAborted();
  const shell =
    process.platform === "win32"
      ? ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
      : ["/bin/bash", "-lc", command];
  // Deliberately minimal environment: provider credentials never reach child commands.
  const env = childEnvironment();
  const child = Bun.spawn(argvOverride ?? shell, {
    cwd: root,
    env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  let timedOut = false;
  const stop = () => {
    void terminateTree(child);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeout);
  signal.addEventListener("abort", stop, { once: true });
  let output = "";
  let bytes = 0;
  const consume = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      bytes += chunk.length;
      if (output.length < 64_000) output += text.slice(0, 64_000 - output.length);
      if (bytes <= 256_000) emit({ type: "output", tool: "bash", text });
      if (bytes > 4_000_000) {
        stop();
        throw new Error("Command exceeded 4 MB output limit.");
      }
    }
  };
  try {
    await Promise.all([consume(child.stdout), consume(child.stderr), child.exited]);
    signal.throwIfAborted();
    if (timedOut) throw new Error(`Command timed out after ${timeout}ms.`);
    return {
      exitCode: child.exitCode,
      output,
      truncated: bytes > 64_000,
      shell: process.platform === "win32" ? "PowerShell" : "bash",
      sandbox: "host (no OS isolation)",
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    if (child.exitCode === null) child.kill();
  }
}

export function createTools(ctx: ToolContext): ToolSet {
  const writes = ctx.mutations ?? { tail: Promise.resolve() };
  const validateChange = async () => {
    try {
      return await ctx.onChange?.();
    } catch (error) {
      return { error: errorMessage(error), mutationCompleted: true };
    }
  };
  const define = (
    name: string,
    description: string,
    schema: z.ZodType,
    kind: "read" | "write" | "command" | "network",
    fn: (input: any) => Promise<unknown>,
  ) =>
    tool({
      description,
      inputSchema: schema,
      execute: async (input: any, options: any) => {
        const id = options.toolCallId ?? crypto.randomUUID(),
          start = performance.now();
        ctx.signal.throwIfAborted();
        ctx.emit(safe({ type: "tool-call", id, tool: name, input }));
        const run = async () => {
          ctx.signal.throwIfAborted();
          await ctx.policy.authorize(
            {
              tool: name,
              target: kind === "write" ? JSON.stringify(input) : (input.command ?? input.url ?? name),
              kind,
            },
            ctx.signal,
          );
          ctx.signal.throwIfAborted();
          const result = await fn(input);
          const output = safe(result ?? null);
          ctx.emit({ type: "tool-result", id, tool: name, output, durationMs: performance.now() - start });
          return output;
        };
        try {
          // Only independent reads run concurrently. Mutations and commands share a FIFO.
          if (kind === "write" || kind === "command") {
            const result = writes.tail.then(run);
            writes.tail = result.then(
              () => {},
              () => {},
            );
            return await result;
          }
          return await run();
        } catch (error) {
          ctx.emit({ type: "tool-error", id, tool: name, error: errorMessage(error) });
          throw error;
        }
      },
    });
  const path = z.string().min(1);
  return {
    impact: define(
      "impact",
      "Resolve symbol definitions, references, downstream imports and affected tests. Use before changing a shared API.",
      z.object({ query: z.string().min(1).max(500) }),
      "read",
      async (i) => {
        const { indexFor } = await import("../intelligence/indexer");
        return (await indexFor(ctx.workspace).refresh(ctx.signal)).impact(i.query);
      },
    ),
    code_search: define(
      "code_search",
      "Find source by concept, identifier and related modules.",
      z.object({ query: z.string().trim().min(1).max(1000) }),
      "read",
      async (i) => {
        const { indexFor } = await import("../intelligence/indexer");
        return (await indexFor(ctx.workspace).refresh(ctx.signal)).search(i.query);
      },
    ),
    read: define(
      "read",
      "Read a project text file. Secret files and escapes are blocked.",
      z.object({ path }),
      "read",
      async (i) => ({ path: i.path, content: await ctx.workspace.read(i.path) }),
    ),
    write: define(
      "write",
      "Create or replace a complete project file; returns its diff.",
      z.object({ path, content: z.string().max(512_000) }),
      "write",
      async (i) => {
        const change = await ctx.workspace.write(i.path, i.content);
        const validation = await validateChange();
        return { path: change.path, diff: change.diff, validation };
      },
    ),
    edit: define(
      "edit",
      "Replace oldText occurring exactly once in a file; returns its diff.",
      z.object({ path, oldText: z.string().min(1), newText: z.string() }),
      "write",
      async (i) => {
        const change = await ctx.workspace.edit(i.path, i.oldText, i.newText);
        const validation = await validateChange();
        return { path: change.path, diff: change.diff, validation };
      },
    ),
    patch: define(
      "patch",
      "Apply a unified diff, including file creation and deletion. Every target is checked. Use delete/create patches for renames.",
      z.object({ diff: z.string().max(512_000) }),
      "write",
      async (i) => {
        const parsed = parsePatch(i.diff);
        if (!parsed.length) throw new Error("Provide a valid unified diff with --- and +++ headers.");
        const prepared = [];
        for (const entry of parsed) {
          const old = entry.oldFileName?.replace(/^a\//, ""),
            target = entry.newFileName?.replace(/^b\//, "");
          if (!old || !target) throw new Error("Patch must have old and new file headers.");
          const deleting = target === "/dev/null",
            file = deleting ? old : target;
          if (old !== "/dev/null" && !deleting && old !== target)
            throw new Error("Represent a rename as a deletion and creation patch.");
          await ctx.workspace.path(file);
          if (old === "/dev/null" && (await Bun.file(await ctx.workspace.path(file)).exists()))
            throw new Error(`Patch creation target already exists: ${file}`);
          const before = old === "/dev/null" ? "" : await ctx.workspace.read(file);
          const after = applyPatch(before, entry);
          if (after === false) throw new Error(`Patch does not match ${target}; read the file and retry.`);
          if (deleting && after !== "") throw new Error("A deletion patch must remove the complete file.");
          prepared.push({ path: file, content: after, deleting });
        }
        const results = [];
        for (const entry of prepared) {
          ctx.signal.throwIfAborted();
          const change = entry.deleting
            ? await ctx.workspace.remove(entry.path)
            : await ctx.workspace.write(entry.path, entry.content);
          const validation = await validateChange();
          results.push({ path: change.path, diff: change.diff, validation });
        }
        return results;
      },
    ),
    list: define(
      "list",
      "List an accessible project directory.",
      z.object({ path: z.string().default(".") }),
      "read",
      async (i) => ctx.workspace.list(i.path),
    ),
    glob: define(
      "glob",
      "Find project files using a glob such as **/*.ts.",
      z.object({ pattern: z.string() }),
      "read",
      async (i) => {
        const files = await ctx.workspace.glob(i.pattern);
        return { files: files.slice(0, 1000), total: files.length };
      },
    ),
    grep: define(
      "grep",
      "Search literal text with file glob filtering, bounded to 100 matches.",
      z.object({ query: z.string().min(1), glob: z.string().default("**/*") }),
      "read",
      async (i) => ctx.workspace.grep(i.query, i.glob, 100, ctx.signal),
    ),
    bash: define(
      "bash",
      `Run a project command using ${ctx.commandShell ?? (process.platform === "win32" ? "PowerShell" : "bash")}. Commands require permission; check exitCode.`,
      z.object({ command: z.string().min(1).max(16_000) }),
      "command",
      async (i) => {
        if (!ctx.command)
          throw new Error("Command execution requires a configured sandbox or explicit --sandbox host.");
        return ctx.command(i.command, ctx.signal, ctx.emit);
      },
    ),
    web_fetch: define(
      "web_fetch",
      "Fetch an HTTP(S) page as text (maximum 256 KB, no redirects).",
      z.object({ url: z.string().url() }),
      "network",
      async (i) => {
        const url = new URL(i.url);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
          throw new Error("Only credential-free HTTP(S) URLs are allowed.");
        const response = await fetch(url, {
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]),
          redirect: "error",
        });
        if (!response.ok) throw new Error(`Fetch failed: HTTP ${response.status}`);
        if (Number(response.headers.get("content-length")) > 256_000) throw new Error("Page too large.");
        const reader = response.body?.getReader();
        if (!reader) return { url: url.href, text: "" };
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 256_000) throw new Error("Page too large.");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        return { url: url.href, text: Buffer.concat(chunks).toString("utf8") };
      },
    ),
    todo: define(
      "todo",
      "Replace the visible task plan with current statuses.",
      z.object({
        items: z
          .array(z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "done"]) }))
          .max(50),
      }),
      "read",
      async (i) => {
        ctx.onTodo?.(i.items);
        ctx.emit({ type: "todo", items: i.items });
        return i.items;
      },
    ),
    ask_user: define(
      "ask_user",
      "Ask a concise question when only the user can supply an answer.",
      z.object({ question: z.string().min(1) }),
      "read",
      async (i) => ({ answer: await abortable(ctx.ask(i.question), ctx.signal) }),
    ),
    subagent: define(
      "subagent",
      "Delegate independent work to a child agent, read-only by default, bounded to 12 model steps. Optionally select a configured custom agent.",
      z.object({ task: z.string().min(1), agent: z.string().optional() }),
      "read",
      async (i) => {
        if (!ctx.subagent) throw new Error("Subagents are unavailable at this nesting depth.");
        return { result: await ctx.subagent(i.task, i.agent) };
      },
    ),
  };
}
