import { jsonSchema, tool, type ToolSet } from "ai";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { safe, type Emit } from "../core/events";
import type { Policy } from "../core/policy";

export type McpConfig={command?:string;args?:string[];url?:string;env?:Record<string,string>;cwd?:string};
export class McpConnections {
  private clients:Client[]=[];
  async connect(name:string,config:McpConfig,policy:Policy,emit:Emit):Promise<ToolSet> {
    await policy.authorize({kind:"extension",tool:"mcp:connect",target:`${name}: ${config.command??config.url}`});
    const {Client}=await import("@modelcontextprotocol/sdk/client/index.js");
    const client=new Client({name:"OpenAgent",version:"0.1.0"});
    let transport;
    if(config.command) {
      const {StdioClientTransport}=await import("@modelcontextprotocol/sdk/client/stdio.js");
      const env:Record<string,string>={};for(const key of ["PATH","Path","SystemRoot","HOME","USERPROFILE","TEMP","TMP"])if(process.env[key])env[key]=process.env[key]!;
      for(const [key,variable] of Object.entries(config.env??{})) {if(!process.env[variable])throw new Error(`MCP environment reference ${variable} is unset.`);env[key]=process.env[variable]!;}
      transport=new StdioClientTransport({command:config.command,args:config.args,env,cwd:config.cwd,stderr:"pipe"});
    }else if(config.url){const {StreamableHTTPClientTransport}=await import("@modelcontextprotocol/sdk/client/streamableHttp.js");transport=new StreamableHTTPClientTransport(new URL(config.url));}
    else throw new Error(`MCP ${name} needs command or url.`);
    try {await client.connect(transport);this.clients.push(client);const definitions=await client.listTools();const result:ToolSet={};
      for(const definition of definitions.tools) {
        const key=`mcp_${name}_${definition.name}`.replace(/[^a-zA-Z0-9_]/g,"_");
        result[key]=tool({description:definition.description??definition.name,inputSchema:jsonSchema(definition.inputSchema as any),execute:async(input:any,options:any)=>{
          const action={kind:"extension" as const,tool:key,target:JSON.stringify(input)};
          await policy.authorize(action,options.abortSignal);
          const id=options.toolCallId??crypto.randomUUID(),start=performance.now();emit(safe({type:"tool-call",id,tool:key,input}));
          try{const output=safe(await client.callTool({name:definition.name,arguments:input},undefined,{signal:options.abortSignal,timeout:60_000}));emit({type:"tool-result",id,tool:key,output,durationMs:performance.now()-start});return output;}
          catch(error){emit({type:"tool-error",id,tool:key,error:String(error)});throw error;}
        }});
      }return result;
    }catch(error){await client.close();throw error;}
  }
  async close() {await Promise.all(this.clients.map(client=>client.close()));this.clients=[];}
}
