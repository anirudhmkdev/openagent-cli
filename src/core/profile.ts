const start = performance.now();
export function startupMark(label: string) {
  if (process.env.OPENAGENT_PROFILE === "1")
    process.stderr.write(`OPENAGENT_PROFILE ${label} ${(performance.now() - start).toFixed(2)}ms\n`);
}
