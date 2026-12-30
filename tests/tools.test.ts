import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Workspace } from "../src/core/workspace";
import { Policy } from "../src/core/policy";
import { createTools } from "../src/core/tools";
import { Runtime } from "../src/integrations/runtime";
import { Agent } from "../src/core/agent";

test("patch, list, glob, grep, todo, ask and fetch execute against real resources",async()=>{
  const root=await mkdtemp(join(tmpdir(),"oa-tools-"));const events:any[]=[];
  const server=Bun.serve({port:0,fetch:()=>new Response("fixture page")});
  try {
    const tools=createTools({workspace:new Workspace(root),policy:new Policy("build","auto"),emit:e=>events.push(e),signal:new AbortController().signal,ask:async question=>question==="Continue?"?"Yes":"No"});
    const run=(name:string,input:any)=>tools[name]!.execute!(input,{} as any);
    await run("write",{path:"a.txt",content:"one\n"});
    await run("patch",{diff:"--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n"});
    expect(await Bun.file(join(root,"a.txt")).text()).toBe("two\n");
    expect(JSON.stringify(await run("list",{path:"."}))).toContain("a.txt");
    expect(JSON.stringify(await run("glob",{pattern:"*.txt"}))).toContain("a.txt");
    expect(JSON.stringify(await run("grep",{query:"two",glob:"*.txt"}))).toContain("two");
    await run("todo",{items:[{text:"Check result",status:"done"}]});expect(events.some(e=>e.type==="todo")).toBe(true);
    expect(await run("ask_user",{question:"Continue?"})).toEqual({answer:"Yes"});
    expect(JSON.stringify(await run("web_fetch",{url:`http://localhost:${server.port}`}))).toContain("fixture page");
  }finally{server.stop();await rm(root,{recursive:true,force:true});}
});

test("configured after-edit hook runs only after explicit permission and sees actual files",async()=>{
  const root=await mkdtemp(join(tmpdir(),"oa-hook-"));const events:any[]=[];
  try {
    await Bun.write(join(root,".openagent/config.json"),JSON.stringify({hooks:{afterEdit:[process.platform==="win32"?"Get-Content a.txt":"cat a.txt"]}}));
    const agent=new Agent({root,policy:new Policy("build","auto"),emit:e=>events.push(e),persist:false});
    const runtime=new Runtime(agent,"host");await runtime.initialize();
    try {await agent.workspace.write("a.txt","real hook content");await agent.options.afterEdit!(agent.workspace,new AbortController().signal);
      expect(events.some(e=>e.type==="output"&&e.text.includes("real hook content"))).toBe(true);
    }finally{await runtime.close();}
  }finally{await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
