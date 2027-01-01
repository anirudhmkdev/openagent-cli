import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CommandSandbox } from "../integrations/sandbox";
import { parseFindings } from "../review/reviewer";
import type { Scenario } from "./cases";

export type Submission = { scenario: Scenario; files: Record<string, string>; answer?: string };
const python = `
import json,sys,subprocess,os,resource
def limit():
    resource.setrlimit(resource.RLIMIT_CPU,(3,3))
    resource.setrlimit(resource.RLIMIT_AS,(134217728,134217728))
    resource.setrlimit(resource.RLIMIT_FSIZE,(1048576,1048576))
    resource.setrlimit(resource.RLIMIT_NPROC,(12,12))
worker = """
import sys,json,unittest,io
sys.path.insert(0,'.')
kind,name,inputs=json.loads(sys.stdin.read())
if kind=='tests':
    import test_solution
    suite=unittest.defaultTestLoader.loadTestsFromModule(test_solution)
    out=unittest.TextTestRunner(stream=io.StringIO()).run(suite)
    print(json.dumps([out.testsRun,len(out.failures),len(out.errors),len(out.skipped)]))
elif kind=='refactor':
    import api,worker,rules
    fn=getattr(rules,name)
    assert getattr(api,name) is fn and getattr(worker,name) is fn
    print(json.dumps([fn(x) for x in inputs]))
else:
    import solution
    fn=getattr(solution,name)
    print(json.dumps([fn(x) for x in inputs]))
"""
results=[]
for i,case in enumerate(json.load(open("cases.json"))):
    try:
        p=subprocess.run([sys.executable,"-I","-B","-S","-c",worker],cwd=str(i),input=json.dumps(case),text=True,capture_output=True,timeout=5,preexec_fn=limit)
        results.append(json.loads(p.stdout) if p.returncode==0 and len(p.stdout)<32768 else None)
    except Exception:
        results.append(None)
print(json.dumps(results))
`;

// Only disposable candidates and inputs are mounted. Expected values stay in the parent process.
export async function grade(submissions: Submission[], directory: string) {
  await mkdir(directory, { recursive: true });
  const root = await mkdtemp(join(directory, "judge-"));
  try {
    const jobs: unknown[] = [];
    const evaluations: ((outputs: any[]) => boolean)[] = [];
    for (const { scenario: s, files, answer } of submissions) {
      if (s.category === "review") {
        evaluations.push(() => {
          try {
            const findings = parseFindings(answer ?? "", [{ path: "solution.py", lines: [2], diff: "" }]);
            return findings.some((f) => s.issue?.test(`${f.explanation} ${f.suggestion}`));
          } catch {
            return false;
          }
        });
        continue;
      }
      if (s.category === "understanding") {
        evaluations.push(() => answer?.trim().replace(/^`|`$/g, "") === s.answer);
        continue;
      }
      const index = jobs.length;
      const name = s.id.split("-")[1]!;
      const write = async (source: Record<string, string>) => {
        const dir = join(root, String(jobs.length));
        await mkdir(dir);
        for (const file of ["solution.py", "test_solution.py", "api.py", "worker.py", "rules.py"])
          if (source[file] !== undefined) await Bun.write(join(dir, file), source[file]!);
        jobs.push([s.category, name, s.inputs]);
      };
      await write(files);
      if (s.category === "tests") {
        await write({ ...files, "solution.py": s.mutant! });
        evaluations.push((outputs) => {
          const a = outputs[index],
            b = outputs[index + 1];
          return (
            files["solution.py"] === s.files["solution.py"] &&
            !!(
              a &&
              b &&
              a[0] > 0 &&
              a[1] === 0 &&
              a[2] === 0 &&
              a[3] === 0 &&
              b[0] === a[0] &&
              b[1] + b[2] > 0
            )
          );
        });
      } else evaluations.push((outputs) => isDeepStrictEqual(outputs[index], s.expected));
    }
    if (!jobs.length) return evaluations.map((e) => e([]));
    await Bun.write(join(root, "judge.py"), python);
    await Bun.write(join(root, "cases.json"), JSON.stringify(jobs));
    const sandbox = new CommandSandbox(root, "readonly");
    const result = await sandbox.run(
      "test -x /usr/bin/python3 && /usr/bin/python3 -I -S -B judge.py",
      AbortSignal.timeout(115000),
      () => {},
    );
    if (result.exitCode !== 0 || result.truncated)
      throw new Error(`Acceptance runner requires Python 3 and bubblewrap. ${result.output.slice(0, 300)}`);
    const outputs = JSON.parse(result.output);
    if (!Array.isArray(outputs) || outputs.length !== jobs.length) throw new Error("Incomplete evaluation.");
    return evaluations.map((e) => e(outputs));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
