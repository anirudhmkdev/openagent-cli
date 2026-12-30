#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { resolve } from "node:path";

const args=parseArgs({args:process.argv.slice(2),allowPositionals:true,options:{
  help:{type:"boolean",short:"h"},version:{type:"boolean",short:"v"},print:{type:"boolean",short:"p"},
  task:{type:"string"},cwd:{type:"string"},model:{type:"string"},provider:{type:"string"},"base-url":{type:"string"},
  plan:{type:"boolean"},allow:{type:"boolean"},sandbox:{type:"string"},json:{type:"boolean"},resume:{type:"string"}
}});
if(args.values.version) {console.log("OpenAgent 0.1.0");process.exit(0);}
if(args.values.help) {
  console.log(`OpenAgent — terminal coding agent\n\nopenagent                        Start in the current project\nopenagent -p "task"              Run one task and exit\n\n--cwd PATH  --provider ID  --model ID  --base-url URL\n--plan              Read-only planning\n--allow             Explicitly authorize tool mutations in headless mode\n--sandbox host      Explicitly use the host shell (no OS isolation)\n--json              Emit newline-delimited agent events\n--resume ID         Resume a session in this project\n\nOPENAI_API_KEY or OPENAGENT_API_KEY provides an ephemeral credential.`);process.exit(0);
}

async function main() {
  const [{Agent},{Policy},{SessionStore},{createOpenAICompatible},{registerSecret,errorMessage}]=await Promise.all([
    import("./core/agent"),import("./core/policy"),import("./core/session"),import("@ai-sdk/openai-compatible"),import("./core/events")]);
  const root=resolve(args.values.cwd??process.cwd()),provider=args.values.provider??"openai",modelId=args.values.model??"gpt-4.1";
  const key=process.env.OPENAGENT_API_KEY??process.env.OPENAI_API_KEY;
  if(key)registerSecret(key);
  const model=createOpenAICompatible({name:provider,apiKey:key,baseURL:args.values["base-url"]??"https://api.openai.com/v1"})(modelId);
  const store=new SessionStore();
  const session=args.values.resume?await store.load(args.values.resume,root):undefined;
  const agent=new Agent({root,model,policy:new Policy(args.values.plan?"plan":"build",args.values.allow?"auto":"prompt"),
    sandbox:args.values.sandbox==="host"?"host":"restricted",store,session,emit:e=>{
      if(args.values.json){process.stdout.write(`${JSON.stringify(e)}\n`);return;}
      if(e.type==="text")process.stdout.write(e.text);
      else if(e.type==="tool-call")console.error(`\n→ ${e.tool} ${JSON.stringify(e.input)}`);
      else if(e.type==="tool-result")console.error(`← ${e.tool} ${JSON.stringify(e.output)}`);
      else if(e.type==="error"||e.type==="tool-error")console.error(e.error);
      else if(e.type==="output")process.stderr.write(e.text);
    }});
  process.on("SIGINT",()=>agent.abort());
  const task=args.values.task??args.positionals.join(" ");
  if(args.values.print||args.values.task) {
    if(!task)throw new Error("Provide a task: openagent -p \"your task\"");
    await agent.run(task);if(!args.values.json)console.log();return;
  }
  if(!process.stdin.isTTY)throw new Error("Interactive mode needs a terminal. Use openagent -p \"task\" for headless mode.");
  const branch=await Bun.$`git -C ${root} branch --show-current`.quiet().nothrow().text();
  const {startTui}=await import("./ui/app");
  await startTui({agent,modelLabel:`${provider}/${modelId}`,branch:branch.trim()});
}
main().catch(async error=>{const {errorMessage}=await import("./core/events");console.error(errorMessage(error));process.exitCode=1;});
