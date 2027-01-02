import { fileURLToPath, pathToFileURL } from "node:url";
import type { Subprocess } from "bun";
import { childEnvironment, terminateTree } from "../core/process";

export type Diagnostic = {
  message: string;
  severity?: number;
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
  code?: number | string;
};
export class LanguageServer {
  private child?: Subprocess<"pipe", "pipe", "pipe">;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private listeners = new Set<(params: any) => void>();
  private versions = new Map<string, number>();
  private closed = false;
  private diagnosticClosers = new Set<() => void>();
  constructor(
    readonly command: string[],
    readonly root: string,
    readonly initializationOptions: Record<string, unknown> = {},
  ) {}
  async start() {
    if (this.closed) throw new Error("Language server closed.");
    if (this.child) return;
    this.child = Bun.spawn(this.command, {
      cwd: this.root,
      env: childEnvironment(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    void this.read(this.child.stdout);
    void (async () => {
      for await (const _chunk of this.child!.stderr) {
        /* drain without retaining arbitrary stderr */
      }
    })();
    void this.child.exited.then(() => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("Language server exited."));
      }
      this.pending.clear();
    });
    await this.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(this.root).href,
      initializationOptions: this.initializationOptions,
      capabilities: { textDocument: { publishDiagnostics: { versionSupport: true } } },
      workspaceFolders: [{ uri: pathToFileURL(this.root).href, name: "project" }],
    });
    this.notify("initialized", {});
  }
  private async read(stream: ReadableStream<Uint8Array>) {
    let buffer = Buffer.alloc(0);
    try {
      for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 4_100_000) throw new Error("Language server frame exceeded size limit.");
        while (true) {
          const end = buffer.indexOf("\r\n\r\n");
          if (end < 0) break;
          const length = Number(
            buffer
              .subarray(0, end)
              .toString()
              .match(/Content-Length:\s*(\d+)/i)?.[1],
          );
          if (!Number.isFinite(length) || length < 0 || length > 4_000_000)
            throw new Error("Invalid language server frame.");
          if (buffer.length < end + 4 + length) break;
          const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
          buffer = buffer.subarray(end + 4 + length);
          if (message.method === "textDocument/publishDiagnostics")
            for (const listener of this.listeners) listener(message.params);
          else if (message.id !== undefined && message.method)
            this.send({
              jsonrpc: "2.0",
              id: message.id,
              result:
                message.method === "workspace/configuration"
                  ? (message.params?.items ?? []).map(() => ({}))
                  : null,
            });
          else if (message.id !== undefined) {
            const p = this.pending.get(message.id);
            if (p) {
              clearTimeout(p.timer);
              this.pending.delete(message.id);
              message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result);
            }
          }
        }
      }
    } catch (error) {
      if (!this.closed)
        for (const p of this.pending.values())
          p.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
  private send(message: unknown) {
    const body = JSON.stringify(message);
    if (!this.child) throw new Error("Language server not started.");
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    void this.child.stdin.flush();
  }
  private notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Language server ${method} timed out.`));
      }, 15_000);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  async diagnostics(path: string, text: string, languageId: string, timeout = 12_000): Promise<Diagnostic[]> {
    await this.start();
    const uri = pathToFileURL(path).href,
      old = this.versions.get(uri),
      version = (old ?? 0) + 1;
    this.versions.set(uri, version);
    const result = new Promise<Diagnostic[]>((resolve, reject) => {
      let latest: Diagnostic[] | undefined, settle: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        if (settle) clearTimeout(settle);
        this.listeners.delete(listener);
        this.diagnosticClosers.delete(closed);
      };
      const closed = () => {
        cleanup();
        reject(new Error("Language server closed while awaiting diagnostics."));
      };
      const normalize = (value: string) => {
        const path = fileURLToPath(value);
        return process.platform === "win32" ? path.toLowerCase() : path;
      };
      const listener = (params: any) => {
        if (
          normalize(params.uri) === normalize(uri) &&
          (params.version === undefined || params.version === version)
        ) {
          latest = params.diagnostics ?? [];
          if (settle) clearTimeout(settle);
          // Push diagnostics can arrive in syntax and semantic phases. An initial empty
          // report is provisional; allow the server time to publish semantic results.
          settle = setTimeout(
            () => {
              cleanup();
              resolve(latest ?? []);
            },
            latest?.length ? 250 : 1000,
          );
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        latest === undefined
          ? reject(new Error("Language server did not publish diagnostics before timeout."))
          : resolve(latest);
      }, timeout);
      this.listeners.add(listener);
      this.diagnosticClosers.add(closed);
    });
    if (old === undefined)
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version, text } });
    else
      this.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    this.notify("textDocument/didSave", { textDocument: { uri }, text });
    return result;
  }
  async close() {
    this.closed = true;
    for (const close of [...this.diagnosticClosers]) close();
    if (!this.child) return;
    if (process.platform === "win32") {
      await terminateTree(this.child);
      await this.child.exited;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("Language server closed."));
      }
      this.pending.clear();
      this.child = undefined;
      return;
    }
    try {
      await Promise.race([this.request("shutdown", null), new Promise((r) => setTimeout(r, 500))]);
      this.notify("exit", null);
    } catch {
      /* Ensure process cleanup even after protocol failure. */
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Language server closed."));
    }
    this.pending.clear();
    const exited = await Promise.race([
      this.child.exited.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 1000)),
    ]);
    if (!exited) {
      await terminateTree(this.child);
    }
    await this.child.exited;
    this.child = undefined;
  }
}
