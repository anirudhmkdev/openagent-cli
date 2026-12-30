export function childEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [
    "PATH",
    "Path",
    "PATHEXT",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "COMSPEC",
    "LANG",
    "TERM",
  ])
    if (process.env[name]) env[name] = process.env[name]!;
  return env;
}
export async function terminateTree(child: { pid: number; exitCode: number | null; kill: () => void }) {
  if (child.exitCode !== null) return;
  if (process.platform === "win32") {
    const killer = Bun.spawn(["taskkill.exe", "/PID", String(child.pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    await killer.exited;
    if (child.exitCode === null && killer.exitCode !== 0) child.kill();
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill();
    }
  }
}
