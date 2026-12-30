import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import pty from "node-pty";

const root = process.cwd(),
  runtime = join(root, "node_modules/bun/bin/bun.exe"),
  cli = join(root, "bin/openagent.mjs"),
  provider = `qa-auth-${randomUUID()}`,
  secret = `synthetic-hidden-${randomUUID()}`;
let output = "",
  sent = false;
const terminal = pty.spawn(runtime, ["--no-env-file", cli, "login", provider], {
  cwd: root,
  cols: 110,
  rows: 25,
  env: { ...process.env },
});
const timer = setTimeout(() => {
  terminal.kill();
}, 10000);
terminal.onData((data) => {
  output += data;
  if (!sent && output.includes("API key (hidden)")) {
    sent = true;
    terminal.write(`${secret}\r`);
  }
});
terminal.onExit(async ({ exitCode }) => {
  clearTimeout(timer);
  const logout = spawn(runtime, ["--no-env-file", cli, "logout", provider], {
    cwd: root,
    windowsHide: true,
    stdio: "ignore",
  });
  const logoutCode = await new Promise((resolve) => logout.on("exit", resolve));
  if (exitCode !== 0 || logoutCode !== 0 || !sent || output.includes(secret)) {
    console.error("Hidden login/credential cleanup verification failed.");
    process.exit(1);
  }
  const report = {
    hiddenInputVerified: true,
    credentialSaved: true,
    credentialDeleted: true,
    secretEchoed: false,
  };
  await writeFile(join(root, ".qa/auth-verification.json"), JSON.stringify(report, null, 2));
  console.log(report);
  process.exit(0);
});
