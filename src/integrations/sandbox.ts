import { access, readdir, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import type { Emit } from "../core/events";
import { hostCommand } from "../core/tools";

export type SandboxLevel = "restricted" | "readonly" | "workspace" | "host";
export class CommandSandbox {
  private linuxRoot?: string;
  constructor(
    readonly root: string,
    readonly level: SandboxLevel = "workspace",
    readonly distro = process.env.OPENAGENT_WSL_DISTRO,
  ) {}
  async run(command: string, signal: AbortSignal, emit: Emit) {
    if (this.level === "host") return hostCommand(this.root, command, signal, emit);
    signal.throwIfAborted();
    const readonly = this.level === "readonly";
    let prefix: string[] = [],
      source = this.root;
    if (process.platform === "win32") {
      if (!this.distro)
        throw new Error(
          "Sandbox unavailable: configure OPENAGENT_WSL_DISTRO with a trusted WSL 2 distribution containing bubblewrap, or explicitly choose --sandbox host.",
        );
      const info = Bun.spawn(["wsl.exe", "--list", "--verbose"], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const bytes = await new Response(info.stdout).arrayBuffer();
      const listing = Buffer.from(bytes).includes(0)
        ? Buffer.from(bytes).toString("utf16le")
        : Buffer.from(bytes).toString();
      await info.exited;
      const row = listing
        .split(/\r?\n/)
        .find((line) => line.replace(/^\s*\*?\s*/, "").startsWith(`${this.distro} `));
      if (info.exitCode !== 0 || !row || !row.trim().endsWith("2"))
        throw new Error(`Sandbox requires a trusted WSL 2 distribution named ${this.distro}.`);
      prefix = ["wsl.exe", "-d", this.distro, "--cd", "/", "--exec"];
      if (!this.linuxRoot) {
        const convert = Bun.spawn([...prefix, "wslpath", "-a", "-u", await realpath(this.root)], {
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        const path = (await new Response(convert.stdout).text()).trim();
        await convert.exited;
        if (convert.exitCode !== 0 || !path.startsWith("/"))
          throw new Error("Could not map project path into WSL.");
        this.linuxRoot = path;
      }
      source = this.linuxRoot;
    } else if (process.platform !== "linux")
      throw new Error(
        "Enforcing command isolation currently requires Linux bubblewrap or Windows WSL 2. Use --sandbox host explicitly on this platform.",
      );
    const args = [
      ...prefix,
      "bwrap",
      "--die-with-parent",
      "--new-session",
      "--unshare-all",
      "--clearenv",
      "--setenv",
      "PATH",
      "/usr/local/bin:/usr/bin:/bin",
      "--setenv",
      "HOME",
      "/tmp/home",
      "--setenv",
      "LANG",
      "C.UTF-8",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      "--dir",
      "/tmp/home",
    ];
    for (const path of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"]) {
      if (process.platform === "win32") args.push("--ro-bind-try", path, path);
      else if (
        await access(path).then(
          () => true,
          () => false,
        )
      )
        args.push("--ro-bind", path, path);
    }
    args.push(readonly ? "--ro-bind" : "--bind", source, "/workspace");
    // Hide common project credentials, preserve Git metadata as read-only.
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      const target = `/workspace/${entry.name}`,
        original = `${source}/${entry.name}`;
      if (entry.name === ".git") args.push("--ro-bind", original, target);
      else if (entry.isDirectory() && [".ssh", ".aws", ".openagent", ".codex"].includes(entry.name))
        args.push("--tmpfs", target);
      else if (
        entry.isFile() &&
        /^(?:\.env(?:\..*)?|\.npmrc|credentials\.json|auth\.json)$|\.(?:pem|key|p12|pfx)$/i.test(entry.name)
      )
        args.push("--ro-bind", "/dev/null", target);
    }
    args.push("--chdir", "/workspace", "/bin/bash", "--noprofile", "--norc", "-c", command);
    const result = await hostCommand(
      process.platform === "win32" ? dirname(this.root) : this.root,
      command,
      signal,
      emit,
      120_000,
      args,
    );
    if (result.exitCode !== 0 && /bwrap:|bubblewrap|not found/.test(result.output))
      throw new Error(
        `Sandbox initialization failed: ${result.output.slice(0, 500)}. Install bubblewrap with usable user namespaces; no host fallback was used.`,
      );
    return {
      ...result,
      shell: "bash",
      sandbox: `${process.platform === "win32" ? `WSL2 ${this.distro} + ` : ""}bubblewrap ${readonly ? "read-only" : "workspace-write"}; network disabled`,
    };
  }
}
