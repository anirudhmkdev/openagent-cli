#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { resolve } from "node:path";

const args=parseArgs({args:process.argv.slice(2),allowPositionals:true,options:{
  help:{type:"boolean",short:"h"},version:{type:"boolean",short:"v"},print:{type:"boolean",short:"p"},
  task:{type:"string"},cwd:{type:"string"},model:{type:"string"},provider:{type:"string"},"base-url":{type:"string"},
  plan:{type:"boolean"},allow:{type:"boolean"},sandbox:{type:"string"},json:{type:"boolean"},resume:{type:"string"},
  refresh:{type:"boolean"},"key-stdin":{type:"boolean"},adapter:{type:"string"},factory:{type:"string"},"provider-options":{type:"string"},config:{type:"string"}
}});
if(args.values.version) {console.log("OpenAgent 0.1.0");process.exit(0);}
if(args.values.help) {
  console.log(`OpenAgent — terminal coding agent\n\nopenagent                        Start in the current project\nopenagent -p "task"              Run one task and exit\nopenagent models [provider]      Current Models.dev catalogue\nopenagent login PROVIDER         Store an API key in the OS credential store\nopenagent login chatgpt          ChatGPT device sign-in\nopenagent login github-copilot   GitHub device sign-in\nopenagent logout PROVIDER        Remove saved credentials\nopenagent sessions               List this project's sessions\n\n--cwd PATH  --provider ID  --model ID  --base-url URL\n--plan              Read-only planning\n--allow             Explicitly authorize tool mutations in headless mode\n--sandbox host      Explicitly use the host shell (no OS isolation)\n--json              Emit newline-delimited agent events\n--resume ID         Resume a session in this project\n--refresh           Refresh the catalogue\n--key-stdin         Read login API key from stdin without echo\n--adapter PACKAGE   Use an installed AI SDK adapter\n--factory NAME      Adapter factory export\n--provider-options JSON  Native SDK configuration (never put keys here)\n\nKeys: provider environment variable, OPENAGENT_API_KEY, or OS credential store.\nOAuth client registration: OPENAGENT_CHATGPT_CLIENT_ID / OPENAGENT_GITHUB_CLIENT_ID.`);process.exit(0);
}

async function hiddenInput():Promise<string> {
  if(args.values["key-stdin"])return (await Bun.stdin.text()).trim();
  if(!process.stdin.isTTY)throw new Error("Use --key-stdin to pipe a key, or run login in a terminal.");
  process.stderr.write("API key (hidden): ");process.stdin.setRawMode(true);process.stdin.resume();
  return new Promise((resolve,reject)=>{
    let value="";
    const done=(error?:Error)=>{process.stdin.off("data",data);process.stdin.setRawMode(false);process.stdin.pause();process.stderr.write("\n");error?reject(error):resolve(value.trim());};
    const data=(chunk:Buffer)=>{for(const char of chunk.toString()){if(char==="\u0003"){done(new Error("Sign-in cancelled"));return;}if(char==="\r"||char==="\n"){done();return;}if(char==="\u007f"||char==="\b")value=value.slice(0,-1);else if(char>=" ")value+=char;}};
    process.stdin.on("data",data);
  });
}

async function main() {
  const root=resolve(args.values.cwd??process.cwd()),[command,arg]=args.positionals;
  if(!args.values.print&&!args.values.task&&["login","logout"].includes(command??"")) {
    const {Credentials}=await import("./providers/credentials");const credentials=new Credentials();
    if(!arg)throw new Error("Specify a provider: openagent login openai");
    if(command==="logout"){await credentials.delete(arg);console.log(`Signed out of ${arg}.`);return;}
    const controller=new AbortController();process.once("SIGINT",()=>controller.abort());
    if(arg==="chatgpt"||arg==="github-copilot") {
      const auth=await import("./providers/auth");await (arg==="chatgpt"?auth.chatgptDeviceLogin:auth.githubDeviceLogin)(credentials,message=>console.log(message),controller.signal);
    } else await credentials.set(arg,{type:"api",key:await hiddenInput()});
    console.log(`Credential saved securely for ${arg}.`);return;
  }
  const [{Agent},{Policy},{SessionStore,newSession},{Catalogue},{resolveModel},{Credentials}]=await Promise.all([
    import("./core/agent"),import("./core/policy"),import("./core/session"),import("./providers/catalogue"),import("./providers/registry"),import("./providers/credentials")]);
  const store=new SessionStore(),catalogue=new Catalogue(),credentials=new Credentials();
  let catalogueLoaded=false;
  const ensureCatalogue=async(force=false)=>{if(!catalogueLoaded){await catalogue.load();catalogueLoaded=true;}if(force||!catalogue.providers().length||catalogue.stale)await catalogue.refresh();};
  if(!args.values.print&&!args.values.task&&command==="models") {
    await ensureCatalogue(args.values.refresh);
    if(args.values.json)console.log(JSON.stringify({updatedAt:catalogue.updatedAt,stale:catalogue.stale,models:catalogue.models(arg)}));
    else {console.log(`Models.dev · ${catalogue.stale?"STALE cache":"current"} · ${new Date(catalogue.updatedAt).toISOString()}`);for(const m of catalogue.models(arg))console.log(`${m.provider}/${m.id}\t${m.context.toLocaleString()} context\t$${m.cost.input}/$${m.cost.output} per M\t${m.tools?"tools":"no tools"}`);}return;
  }
  if(!args.values.print&&!args.values.task&&command==="sessions") {for(const s of await store.list(root))console.log(`${s.id}\t${s.title}\t${s.updatedAt}`);return;}
  const session=args.values.resume?await store.load(args.values.resume,root):undefined;
  let selection:import("./providers/registry").Selection={provider:args.values.provider??session?.selection?.provider??process.env.OPENAGENT_PROVIDER??"openai",
    model:args.values.model??session?.selection?.model??process.env.OPENAGENT_MODEL??"",baseURL:args.values["base-url"],adapter:args.values.adapter,factory:args.values.factory,
    options:args.values["provider-options"]?JSON.parse(args.values["provider-options"]):undefined};
  const sandbox=args.values.sandbox??"workspace";
  if(!['host','restricted','workspace','readonly'].includes(sandbox))throw new Error("--sandbox must be host, workspace or readonly.");
  let runtime:import("./integrations/runtime").Runtime|undefined;
  const agent=new Agent({root,
    policy:new Policy(args.values.plan?"plan":"build",args.values.allow?"auto":"prompt"),sandbox:args.values.sandbox==="host"?"host":"restricted",store,session,
    prepareRun:async()=>{
      if(!selection.baseURL&&!['ollama','lmstudio','compatible'].includes(selection.provider))await ensureCatalogue();
      if(!selection.model) {
        if(['ollama','lmstudio','compatible'].includes(selection.provider))throw new Error("Specify the local/compatible model using --model.");
        const candidates=catalogue.models(selection.provider).filter(m=>m.tools&&m.status!=="deprecated").sort((a,b)=>(b.releaseDate??"").localeCompare(a.releaseDate??""));
        const model=candidates[0];if(!model)throw new Error(`No tool-capable model found for ${selection.provider}; choose --model.`);selection.model=model.id;
      }
      const resolved=await resolveModel(selection,catalogue,credentials);agent.model=resolved.model;agent.options.prices=resolved.info?.cost;agent.options.contextLimit=resolved.info?.context;
      agent.session.selection={provider:selection.provider,model:selection.model};
      if(!runtime){const {Runtime}=await import("./integrations/runtime");runtime=new Runtime(agent,sandbox as import("./integrations/sandbox").SandboxLevel,args.values.config);}
      await runtime.initialize();
    },emit:e=>{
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
    try{await agent.run(task);if(!args.values.json)console.log();}finally{await runtime?.close();}return;
  }
  if(!process.stdin.isTTY)throw new Error("Interactive mode needs a terminal. Use openagent -p \"task\" for headless mode.");
  const branch=await Bun.$`git -C ${root} branch --show-current`.quiet().nothrow().text();
  const {startTui}=await import("./ui/app");
  const getRuntime=async()=>{if(!runtime){const {Runtime}=await import("./integrations/runtime");runtime=new Runtime(agent,sandbox as import("./integrations/sandbox").SandboxLevel,args.values.config);}return runtime;};
  await startTui({agent,modelLabel:`${selection.provider}/${selection.model||"select a model"}`,branch:branch.trim(),onExit:()=>{void runtime?.close();},onCommand:async(command,arg,ui)=>{
    if(command==="new") {await agent.save();agent.session=newSession(root);agent.workspace.changes=agent.session.changes;ui.refresh();return "Started a new session.";}
    if(command==="sessions"||command==="resume") {
      const sessions=await store.list(root);if(!sessions.length)return "No saved sessions in this project.";
      const id=arg||await ui.choose("Resume session","Sessions are bound to this project",sessions.map(s=>({name:`${s.title} · ${s.updatedAt.slice(0,10)}`,value:s.id})));
      if(id==="deny")return;await agent.save();agent.session=await store.load(id,root);agent.workspace.changes=agent.session.changes;
      if(agent.session.selection)selection={...selection,...agent.session.selection};ui.refresh();return `Resumed ${agent.session.title}.`;
    }
    if(command==="delete-session") {
      const id=arg||agent.session.id;
      const decision=await ui.choose("Delete session?",id,[{name:"Delete saved history",value:"delete"},{name:"Cancel",value:"deny"}]);
      if(decision==="delete"){await store.delete(id,root);if(id===agent.session.id){agent.session=newSession(root);agent.workspace.changes=agent.session.changes;}ui.refresh();return "Session deleted.";}return;
    }
    if(command==="map"){const {projectMap}=await import("./core/context");return projectMap(agent.workspace);}
    if(command==="checkpoint"){const point=(await getRuntime()).checkpoint(arg||"Manual checkpoint");await agent.save();return `Checkpoint ${point.id} created.`;}
    if(command==="undo"||command==="checkpoints") {
      const power=await getRuntime();let id=arg;
      if(command==="checkpoints") {const entries=agent.session.checkpoints??[];if(!entries.length)return "No checkpoints yet.";id=await ui.choose("Restore checkpoint","Refuses to overwrite later external changes",entries.map(p=>({name:p.label,value:p.id})));if(id==="deny")return;}
      const result=await power.restore(id);return `Restored ${result.checkpoint}: ${result.files.join(", ")||"no file changes"}.`;
    }
    if(command==="compact"){await agent.options.prepareRun?.();await agent.compact();ui.refresh();return "Conversation compacted; latest exchange retained.";}
    if(command==="skills"||command==="agents") {const ext=(await getRuntime()).extensions;await ext.discover();return command==="skills"?ext.skills.map(s=>`${s.name} · ${s.description}`).join("\n")||"No project skills found.":ext.agents.map(a=>`${a.name} · ${a.mode} · ${a.description}`).join("\n")||"No custom agents found.";}
    if(command==="refresh"){await ensureCatalogue(true);return `Models.dev refreshed: ${catalogue.providers().length} providers.`;}
    if(command==="models"||command==="model") {
      if(arg) {const split=arg.indexOf("/");if(split<1)throw new Error("Use /model provider/model-id");const provider=arg.slice(0,split);selection={...selection,provider,model:arg.slice(split+1),baseURL:provider===selection.provider?selection.baseURL:undefined};}
      else {
        await ensureCatalogue();
        const provider=await ui.choose("Choose provider",`Models.dev · ${catalogue.stale?"stale cache":"current"}`,catalogue.providers().map(p=>({name:p.name,value:p.id,description:p.id})));
        if(provider==="deny")return;
        const models=catalogue.models(provider).filter(m=>m.tools&&m.status!=="deprecated");
        const model=await ui.choose("Choose model",`${provider} · prices per million tokens`,models.map(m=>({name:`${m.name} · ${m.context.toLocaleString()} · $${m.cost.input}/$${m.cost.output}`,value:m.id,description:m.id})));
        if(model==="deny")return;selection={provider,model};
      }
      agent.session.selection={provider:selection.provider,model:selection.model};await agent.save();return `Selected ${selection.provider}/${selection.model}; conversation retained.`;
    }
    if(command==="usage")return `${agent.session.usage.inputTokens} input · ${agent.session.usage.outputTokens} output · $${agent.session.usage.cost.toFixed(5)} estimated.`;
    throw new Error(`Unknown command: /${command}`);
  }});
}
main().catch(async error=>{const {errorMessage}=await import("./core/events");console.error(errorMessage(error));process.exitCode=1;});
