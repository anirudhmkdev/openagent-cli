import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Catalogue } from "../src/providers/catalogue";
import { Credentials } from "../src/providers/credentials";
import { resolveModel } from "../src/providers/registry";
import { errorMessage } from "../src/core/events";
import { generateText } from "ai";
import { githubDeviceLogin, chatgptDeviceLogin } from "../src/providers/auth";

const metadata={test:{id:"test",name:"Fixture",npm:"@ai-sdk/openai-compatible",api:"http://localhost:1/v1",env:["TEST_KEY"],models:{coder:{id:"coder",name:"Coder",tool_call:true,limit:{context:32000,output:4096},cost:{input:1.5,output:6},modalities:{output:["text"]}}}}};
test("catalogue refresh validates metadata, caches and exposes stale data offline",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"oa-catalogue-"));
  let online=true;
  const server=Bun.serve({port:0,fetch:()=>online?Response.json(metadata):new Response("offline",{status:503})});
  try {
    const cat=new Catalogue(join(dir,"models.json"),`http://localhost:${server.port}`);
    await cat.refresh();expect(cat.models("test")[0]?.context).toBe(32000);
    expect(cat.models("test")[0]?.cost.output).toBe(6);
    online=false;await cat.refresh();expect(cat.stale).toBe(true);expect(cat.providers()[0]?.id).toBe("test");
    const cached=new Catalogue(join(dir,"models.json"),`http://localhost:${server.port}`);await cached.load();expect(cached.models("test")).toHaveLength(1);
  } finally {server.stop();await rm(dir,{recursive:true,force:true});}
});

test("credentials use OS store contract and redact retrieved keys from errors",async()=>{
  const values=new Map<string,string>();
  const credentials=new Credentials({get:async o=>values.get(o.name)??null,set:async o=>{values.set(o.name,o.value);},delete:async o=>values.delete(o.name)});
  await credentials.set("fixture",{type:"api",key:"sensitive-fixture-credential-123"});
  expect((await credentials.get("fixture"))?.type).toBe("api");
  expect(errorMessage(new Error("oops sensitive-fixture-credential-123"))).not.toContain("sensitive-fixture");
  await credentials.delete("fixture");expect(await credentials.get("fixture")).toBeNull();
});

test("compatible model retries a transient HTTP failure through AI SDK",async()=>{
  let calls=0;const bodies:any[]=[];
  const server=Bun.serve({port:0,async fetch(req){calls++;bodies.push(await req.json());return calls===1?new Response("temporary",{status:429,headers:{"retry-after":"0"}}):Response.json({id:"1",object:"chat.completion",created:1,model:"coder",choices:[{index:0,message:{role:"assistant",content:"live protocol"},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:2,total_tokens:3}});}});
  try {
    const cat=new Catalogue();cat.setData(metadata);
    const result=await resolveModel({provider:"compatible",model:"coder",baseURL:`http://localhost:${server.port}/v1`},cat,new Credentials());
    expect((await generateText({model:result.model,prompt:"hello",maxRetries:2})).text).toBe("live protocol");
    expect(calls).toBe(2);expect(bodies[0].model).toBe("coder");
  }finally{server.stop();}
},10000);

test("GitHub device auth polls pending state and stores only validated credentials",async()=>{
  let polls=0,announced="";
  const values=new Map<string,string>();
  const credentials=new Credentials({get:async o=>values.get(o.name)??null,set:async o=>{values.set(o.name,o.value);},delete:async o=>values.delete(o.name)});
  const server=Bun.serve({port:0,fetch(req){if(req.url.endsWith("/login/device/code"))return Response.json({device_code:"dev",user_code:"ABCD",verification_uri:"https://github.com/login/device",interval:0,expires_in:100});polls++;return Response.json(polls===1?{error:"authorization_pending"}:{access_token:"github-fixture-token-123",token_type:"bearer",scope:"read:user"});}});
  try {
    await githubDeviceLogin(credentials,message=>{announced=message;},new AbortController().signal,{baseURL:`http://localhost:${server.port}`,clientId:"fixture",minimumIntervalMs:1});
    expect(announced).toContain("ABCD");expect(polls).toBe(2);expect((await credentials.get("github-copilot"))?.type).toBe("oauth");
  }finally{server.stop();}
});

test("ChatGPT device flow exchanges authorization code and stores refresh credentials",async()=>{
  const values=new Map<string,string>();let announced="";
  const credentials=new Credentials({get:async o=>values.get(o.name)??null,set:async o=>{values.set(o.name,o.value);},delete:async o=>values.delete(o.name)});
  const server=Bun.serve({port:0,async fetch(req){
    if(req.url.endsWith("/deviceauth/usercode"))return Response.json({device_auth_id:"fixture-device",user_code:"WXYZ",interval:"0"});
    if(req.url.endsWith("/deviceauth/token"))return Response.json({authorization_code:"fixture-code",code_verifier:"fixture-verifier",code_challenge:"fixture-challenge"});
    const body=new URLSearchParams(await req.text());
    if(body.get("code")!=="fixture-code"||body.get("code_verifier")!=="fixture-verifier")return new Response("wrong exchange",{status:400});
    return Response.json({access_token:"chatgpt-fixture-access",refresh_token:"chatgpt-fixture-refresh",expires_in:3600});
  }});
  try {
    await chatgptDeviceLogin(credentials,message=>{announced=message;},new AbortController().signal,{issuer:`http://localhost:${server.port}`,clientId:"fixture",minimumIntervalMs:1});
    expect(announced).toContain("WXYZ");const auth=await credentials.get("chatgpt");
    expect(auth?.type).toBe("oauth");if(auth?.type==="oauth")expect(auth.refresh).toBe("chatgpt-fixture-refresh");
  }finally{server.stop();}
});
