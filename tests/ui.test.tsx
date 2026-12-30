import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { App } from "../src/ui/app";
import { Agent } from "../src/core/agent";
import { Policy } from "../src/core/policy";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

test("terminal renders project, mode and multiline composer at wide and narrow widths", async () => {
  const agent=new Agent({root:process.cwd(),model:createOpenAICompatible({name:"test",baseURL:"http://localhost:1"})("test"),policy:new Policy(),emit:()=>{},persist:false});
  const ui=await testRender(()=><App agent={agent} modelLabel="test/model" branch="feat/openagent"/>,{width:110,height:30});
  try {
    await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("OPENAGENT");
    expect(ui.captureCharFrame()).toContain("BUILD");
    expect(ui.captureCharFrame()).toContain("PLAN");
    await ui.mockInput.typeText("hello");await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("hello");
    ui.resize(45,20);await ui.renderOnce();
    expect(ui.captureCharFrame()).toContain("OPENAGENT");
  } finally {await ui.dispose();}
});
