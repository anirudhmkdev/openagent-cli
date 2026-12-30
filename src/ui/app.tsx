import { SyntaxStyle, type TextareaRenderable, type ScrollBoxRenderable } from "@opentui/core";
import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { For, Show, createSignal, onCleanup } from "solid-js";
import { basename } from "node:path";
import type { Agent } from "../core/agent";
import { errorMessage, type Action, type AgentEvent, type Decision } from "../core/events";

const c={bg:"#11171c",panel:"#182127",line:"#2c3b43",text:"#dbe7e8",muted:"#81969f",accent:"#68dbb5",warm:"#efbb7a",error:"#fa8b8b"};
type Entry={id:string;role:"you"|"agent"|"tool"|"error"|"system";text:string};
type Dialog={title:string;detail:string;options:{name:string;value:string;description?:string}[];resolve:(value:string)=>void};
export type UiActions={choose:(title:string,detail:string,options:Dialog["options"])=>Promise<string>;refresh:()=>void};
export type AppProps={agent:Agent;modelLabel:string;branch?:string;onExit?:()=>void;
  onCommand?:(command:string,arg:string,ui:UiActions)=>Promise<string|void>;contextLimit?:number;};

export function App(props:AppProps) {
  const renderer=useRenderer(),dimensions=useTerminalDimensions();
  const [entries,setEntries]=createSignal<Entry[]>(props.agent.session.messages.flatMap((m,i)=>typeof m.content==="string"?[{id:String(i),role:m.role==="user"?"you" as const:"agent" as const,text:m.content}]:[]));
  const [busy,setBusy]=createSignal(false),[status,setStatus]=createSignal("Ready"),[revision,setRevision]=createSignal(0);
  const [dialog,setDialog]=createSignal<Dialog>(),[draft,setDraft]=createSignal("");
  const [query,setQuery]=createSignal(""),[selected,setSelected]=createSignal(0);
  let composer!:TextareaRenderable,scroll!:ScrollBoxRenderable;
  let stream="",flushTimer:ReturnType<typeof setTimeout>|undefined;
  const syntax=SyntaxStyle.fromStyles({default:{fg:c.text},"markup.heading":{fg:c.accent,bold:true},"markup.strong":{bold:true},"markup.raw":{fg:c.warm},"punctuation.special":{fg:c.muted}},renderer.nativeScene);
  onCleanup(()=>{if(flushTimer)clearTimeout(flushTimer);syntax.destroy();props.agent.abort();const d=dialog();if(d)d.resolve("deny");});
  const append=(role:Entry["role"],text:string,id:string=crypto.randomUUID())=>setEntries(prev=>[...prev.slice(-250),{role,text,id}]);
  const flush=()=>{
    if(!stream)return;const delta=stream;stream="";
    setEntries(prev=>{const last=prev.at(-1);return last?.role==="agent"?[...prev.slice(0,-1),{...last,text:(last.text+delta).slice(-120_000)}]:[...prev,{id:crypto.randomUUID(),role:"agent",text:delta}];});
  };
  const receive=(e:AgentEvent)=>{
    if(e.type==="text") {stream+=e.text;if(!flushTimer)flushTimer=setTimeout(()=>{flushTimer=undefined;flush();},24);return;}
    flush();setRevision(n=>n+1);
    if(e.type==="tool-call") append("tool",`${e.tool}  ${JSON.stringify(e.input)}`,e.id);
    if(e.type==="tool-result") append("tool",`${e.tool} · ${e.durationMs.toFixed(0)}ms\n${typeof e.output==="string"?e.output:JSON.stringify(e.output,null,2)}`.slice(0,24_000));
    if(e.type==="tool-error"||e.type==="error") append("error",e.error);
    if(e.type==="output") append("tool",`${e.tool} › ${e.text}`.slice(0,4000));
    if(e.type==="status")setStatus(e.text);
    if(e.type==="done"){setBusy(false);setStatus(e.interrupted?"Interrupted":"Ready");}
  };
  props.agent.options.emit=receive;
  const choose=(title:string,detail:string,options:Dialog["options"])=>new Promise<string>(resolve=>{setQuery("");setSelected(0);setDialog({title,detail,options,resolve});});
  const visibleOptions=()=>dialog()?.options.filter(o=>`${o.name} ${o.description??""}`.toLowerCase().includes(query().toLowerCase())).slice(0,100)??[];
  const finish=(value:string)=>{const d=dialog();setDialog(undefined);d?.resolve(value);};
  props.agent.options.policy.prompt=async(action:Action)=>(await choose("Permission required",`${action.tool} · ${action.target}`,[{name:"Allow once",value:"once"},{name:"Always allow this action (session)",value:"always"},{name:"Deny",value:"deny"}])) as Decision;
  props.agent.options.ask=async(question:string)=>{
    const answer=await choose("Your input",question,[{name:"Type your answer below and press Enter",value:"answer"}]);return answer;
  };
  const send=async()=>{
    const input=composer.plainText.trim();if(!input)return;
    if(dialog()?.title==="Your input"){finish(input);composer.clear();setDraft("");return;}
    if(busy()||dialog())return;
    composer.clear();setDraft("");
    if(input.startsWith("/")) {
      const [command,...rest]=input.slice(1).split(/\s+/);const arg=rest.join(" ");
      if(command==="plan"||command==="build") {props.agent.options.policy.mode=command;setRevision(n=>n+1);append("system",`Switched to ${command} mode.`);return;}
      if(command==="exit"||command==="quit"){props.onExit?.();return;}
      if(command==="help"){append("system","/plan · /build · /models · /sessions · /new · /undo · /map · /compact · /usage · /help · /exit\nCtrl+P commands · Ctrl+L clear view · Esc interrupt · Enter send · Alt+Enter newline");return;}
      try {const result=await props.onCommand?.(command??"",arg,{choose,refresh:()=>{setEntries(props.agent.session.messages.flatMap((m,i)=>typeof m.content==="string"?[{id:String(i),role:m.role==="user"?"you" as const:"agent" as const,text:m.content}]:[]));setRevision(n=>n+1);}});if(result)append("system",result);else if(!props.onCommand)append("error",`Unknown command: /${command}`);setRevision(n=>n+1);}
      catch(e){append("error",errorMessage(e));}return;
    }
    append("you",input);setBusy(true);
    try {await props.agent.run(input);}catch {/* Agent emits its own error. */}finally{flush();setBusy(false);setRevision(n=>n+1);}
  };
  const palette=async()=>{
    const choice=await choose("Command palette","Choose an action",["plan","build","models","sessions","new","undo","map","compact","usage","help"].map(name=>({name:`/${name}`,value:name})));
    if(choice!=="deny"){composer.setText(`/${choice}`);await send();}
  };
  useKeyboard(key=>{
    if(key.ctrl&&key.name==="c") {key.preventDefault();if(busy()){props.agent.abort();finish("deny");}else{props.onExit?.();}return;}
    if(key.name==="escape"){key.preventDefault();if(dialog())finish("deny");else props.agent.abort();return;}
    if(dialog()&&dialog()?.title!=="Your input") {
      if(key.name==="up"||key.name==="down"){key.preventDefault();setSelected(n=>Math.max(0,Math.min(visibleOptions().length-1,n+(key.name==="up"?-1:1))));return;}
      if(key.name==="return"){key.preventDefault();const option=visibleOptions()[selected()];if(option)finish(option.value);return;}
      if(dialog()!.options.length<=9&&/^[1-9]$/.test(key.name)){const option=visibleOptions()[Number(key.name)-1];if(option){key.preventDefault();finish(option.value);}return;}
    }
    if(key.ctrl&&key.name==="p"){key.preventDefault();void palette();}
    if(key.ctrl&&key.name==="l"){key.preventDefault();setEntries([]);}
    if(key.name==="pageup"){key.preventDefault();scroll?.scrollBy(-Math.max(3,dimensions().height-10));}
    if(key.name==="pagedown"){key.preventDefault();scroll?.scrollBy(Math.max(3,dimensions().height-10));}
  });
  const usage=()=>{revision();return props.agent.session.usage;};
  const mode=()=>{revision();return props.agent.options.policy.mode.toUpperCase();};
  const todos=()=>{revision();return props.agent.session.todos;};
  const files=()=>{revision();return [...new Set(props.agent.workspace.changes.map(x=>x.path))];};
  const context=()=>Math.ceil(JSON.stringify(props.agent.session.messages).length/4);
  return <box width="100%" height="100%" backgroundColor={c.bg} flexDirection="column" paddingX={1}>
    <box height={3} flexShrink={0} alignItems="center" flexDirection="row" border={false}>
      <text fg={c.accent}><b>◈ OPENAGENT</b></text><text fg={c.muted}>{`   ${basename(props.agent.workspace.root)}${props.branch?`  ⎇ ${props.branch}`:""}`}</text>
      <box flexGrow={1}/><text fg={c.warm}>{busy()?"● working":"○ ready"}</text>
    </box>
    <box flexDirection="row" flexGrow={1} minHeight={0} gap={1}>
      <scrollbox ref={scroll} flexGrow={1} minWidth={0} stickyScroll stickyStart="bottom" scrollbarOptions={{visible:true}}>
        <Show when={entries().length===0}>
          <box flexDirection="column" paddingTop={2} paddingLeft={2} gap={1}>
            <text fg={c.text}><b>Make something work.</b></text>
            <text fg={c.muted}>Explore a codebase, fix a bug, or build an idea.</text>
            <text fg={c.muted}>Your tools, permissions, and progress stay visible.</text>
            <text fg={c.accent}>/help to explore · Ctrl+P for commands</text>
          </box>
        </Show>
        <For each={entries()}>{entry=><box flexDirection="column" marginBottom={1} paddingX={1}>
          <text fg={entry.role==="you"?c.accent:entry.role==="error"?c.error:entry.role==="tool"?c.warm:c.muted}><b>{entry.role.toUpperCase()}</b></text>
          <Show when={entry.role==="agent"||entry.role==="you"} fallback={<text fg={entry.role==="error"?c.error:c.muted} wrapMode="word">{entry.text}</text>}>
            <markdown content={entry.text} syntaxStyle={syntax}/>
          </Show>
        </box>}</For>
      </scrollbox>
      <Show when={dimensions().width>=95}>
        <box width={29} flexShrink={0} backgroundColor={c.panel} flexDirection="column" padding={1} gap={1}>
          <text fg={c.accent}><b>PLAN</b></text>
          <Show when={todos().length} fallback={<text fg={c.muted}>A plan appears as work begins.</text>}>
            <For each={todos()}>{item=><text fg={item.status==="done"?c.accent:c.text}>{`${item.status==="done"?"✓":item.status==="in_progress"?"●":"○"} ${item.text}`}</text>}</For>
          </Show>
          <text fg={c.accent}><b>CHANGED FILES</b></text>
          <Show when={files().length} fallback={<text fg={c.muted}>No edits yet</text>}><For each={files().slice(-12)}>{file=><text fg={c.warm}>{file}</text>}</For></Show>
          <box flexGrow={1}/><text fg={c.accent}><b>CONTEXT</b></text>
          <text fg={c.muted}>{`~${context().toLocaleString()} tokens${props.contextLimit?` / ${props.contextLimit.toLocaleString()}`:""}\n${usage().inputTokens.toLocaleString()} in · ${usage().outputTokens.toLocaleString()} out\n$${usage().cost.toFixed(4)} estimated`}</text>
        </box>
      </Show>
    </box>
    <Show when={dialog()}>{d=><box border borderColor={c.warm} backgroundColor={c.panel} paddingX={1} paddingY={1} flexDirection="column" flexShrink={0}>
      <text fg={c.warm}><b>{d().title}</b></text><text fg={c.text}>{d().detail.slice(0,2000)}</text>
      <Show when={d().options.length>9}><input focused placeholder="Filter…" value={query()} onInput={value=>{setQuery(value);setSelected(0);}}/></Show>
      <For each={visibleOptions().slice(Math.max(0,selected()-5),Math.max(8,selected()+1))}>{(option)=><text fg={option.value===visibleOptions()[selected()]?.value?c.accent:c.muted} onMouseDown={()=>finish(option.value)}>{`${option.value===visibleOptions()[selected()]?.value?"›":" "} ${option.name}`}</text>}</For>
    </box>}</Show>
    <box border borderColor={busy()?c.line:c.accent} flexShrink={0} marginTop={1} height={Math.min(7,Math.max(3,draft().split("\n").length+2))} paddingX={1}>
      <textarea ref={composer} focused={!dialog()||dialog()?.title==="Your input"} backgroundColor={c.bg} textColor={c.text} cursorColor={c.accent} placeholder="Ask OpenAgent…  / commands  @ files" flexGrow={1}
        onContentChange={()=>setDraft(composer?.plainText??"")} onSubmit={()=>{void send();}}
        keyBindings={[{name:"return",action:"submit"},{name:"return",meta:true,action:"newline"},{name:"return",shift:true,action:"newline"}]}/>
    </box>
    <box height={1} flexShrink={0} flexDirection="row"><text fg={c.accent}>{mode()}</text><text fg={c.muted}>{`  ${props.agent.session.selection?`${props.agent.session.selection.provider}/${props.agent.session.selection.model}`:props.modelLabel}  ·  ${status()}`}</text><box flexGrow={1}/><Show when={dimensions().width>65}><text fg={c.muted}>Enter send · Esc stop · ^P commands</text></Show></box>
  </box>;
}

export async function startTui(props:AppProps) {
  const {createCliRenderer}=await import("@opentui/core");
  const renderer=await createCliRenderer({exitOnCtrlC:false,targetFps:60,useMouse:true});
  await render(()=><App {...props} onExit={()=>{props.agent.abort();renderer.destroy();props.onExit?.();}}/>,renderer);
}
