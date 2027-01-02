import { expect, test } from "bun:test";
import { streamText } from "ai";
import { streamResponse } from "./fixtures/protocol";

test("model-specific adapter, endpoint, chat shape and HF_TOKEN are honored", async () => {
  const saved = process.env.HF_TOKEN;
  process.env.HF_TOKEN = "synthetic-route-token-391258";
  let path = "",
    authorization = "";
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      path = new URL(req.url).pathname;
      authorization = req.headers.get("authorization") ?? "";
      if (path !== "/correct/chat/completions") return new Response("wrong route", { status: 418 });
      return streamResponse("Override used.");
    },
  });
  try {
    const catalogue = new Catalogue();
    catalogue.setData({
      fixture: {
        name: "Fixture",
        npm: "@ai-sdk/openai-compatible",
        api: `http://localhost:${server.port}/wrong`,
        env: ["HF_TOKEN"],
        models: {
          coder: {
            tool_call: true,
            provider: {
              npm: "@ai-sdk/openai",
              api: `http://localhost:${server.port}/correct`,
              shape: "completions",
            },
          },
        },
      },
    });
    const resolved = await resolveModel(
      { provider: "fixture", model: "coder" },
      catalogue,
      new Credentials({ get: async () => null, set: async () => {}, delete: async () => {} }),
    );
    const result = streamText({ model: resolved.model, prompt: "Test routing", maxRetries: 0 });
    expect(await result.text).toBe("Override used.");
    expect(path).toBe("/correct/chat/completions");
    expect(authorization).toBe("Bearer synthetic-route-token-391258");
  } finally {
    if (saved === undefined) delete process.env.HF_TOKEN;
    else process.env.HF_TOKEN = saved;
    server.stop(true);
  }
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateText } from "ai";
import { Agent } from "../src/core/agent";
import { errorMessage } from "../src/core/events";
import { Policy } from "../src/core/policy";

test("credentials cannot hide in persisted provider headers or endpoint options", async () => {
  const vault = new Credentials({ get: async () => null, set: async () => {}, delete: async () => {} });
  for (const options of [
    { headers: { "x-api-key": "synthetic-header-key" } },
    { sessionToken: "synthetic-session-token" },
    { baseURL: "https://user:secret@example.com/v1" },
  ])
    await expect(
      resolveModel(
        { provider: "compatible", model: "fixture", baseURL: "http://localhost:1/v1", options },
        new Catalogue(),
        vault,
      ),
    ).rejects.toThrow("secure login");
});

import { newSession, SessionStore } from "../src/core/session";
import { chatgptDeviceLogin, githubDeviceLogin } from "../src/providers/auth";
import { Catalogue } from "../src/providers/catalogue";
import { Credentials } from "../src/providers/credentials";
import { loadAdapter, resolveModel } from "../src/providers/registry";

test("ChatGPT Responses requests and compaction use the streaming subscription protocol", async () => {
  const nativeFetch = globalThis.fetch;
  const requests: any[] = [];
  const root = await mkdtemp(join(tmpdir(), "oa-chatgpt-protocol-"));
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body: any = await req.json();
      requests.push({
        body,
        authorization: req.headers.get("authorization"),
        account: req.headers.get("chatgpt-account-id"),
      });
      if (body.stream !== true) return new Response("streaming required", { status: 400 });
      const message = {
        type: "message",
        id: "msg_fixture",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Summary of the completed fixture.", annotations: [] }],
      };
      const response = {
        id: "resp_fixture",
        object: "response",
        created_at: 1,
        model: "fixture",
        status: "completed",
        output: [message],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          total_tokens: 15,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      };
      const events = [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { ...message, status: "in_progress", content: [] },
        },
        {
          type: "response.output_text.delta",
          item_id: message.id,
          output_index: 0,
          content_index: 0,
          delta: "Summary of the completed fixture.",
        },
        { type: "response.output_item.done", output_index: 0, item: message },
        { type: "response.completed", response },
      ];
      return new Response(
        events
          .map(
            (event, i) =>
              `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: i })}\n\n`,
          )
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  globalThis.fetch = ((input: any, init: any) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== "https://chatgpt.com") throw new Error("Unexpected external request in fixture");
    return nativeFetch(`http://localhost:${server.port}${url.pathname}`, init);
  }) as typeof fetch;
  try {
    const credentials = new Credentials({
      get: async () =>
        JSON.stringify({
          type: "oauth",
          access: "synthetic-chatgpt-access-564738",
          expiresAt: Date.now() + 3600000,
          clientId: "authorized-fixture",
          accountId: "fixture-account",
        }),
      set: async () => {},
      delete: async () => {},
    });
    const resolved = await resolveModel(
      { provider: "chatgpt", model: "fixture" },
      new Catalogue(),
      credentials,
    );
    const result = streamText({ model: resolved.model, prompt: "First request", maxRetries: 0 });
    expect(await result.text).toBe("Summary of the completed fixture.");
    const agent = new Agent({
      root,
      model: resolved.model,
      policy: new Policy(),
      persist: false,
      emit: () => {},
    });
    agent.session.messages = [
      { role: "user", content: "Old task ".repeat(200) },
      { role: "assistant", content: "Completed work ".repeat(200) },
      { role: "user", content: "Latest task" },
      { role: "assistant", content: "Current answer" },
    ];
    await agent.compact();
    expect(JSON.stringify(agent.session.messages)).toContain("Summary of the completed fixture");
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      expect(req.body.store).toBe(false);
      expect(req.body.max_output_tokens).toBeUndefined();
      expect(req.authorization).toBe("Bearer synthetic-chatgpt-access-564738");
      expect(req.account).toBe("fixture-account");
    }
  } finally {
    globalThis.fetch = nativeFetch;
    server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("resuming with another provider never forwards its key to the previous endpoint", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-provider-identity-"));
  let oldCalls = 0,
    newCalls = 0,
    auth = "";
  const oldServer = Bun.serve({
    port: 0,
    fetch: () => {
      oldCalls++;
      return streamResponse("wrong");
    },
  });
  const newServer = Bun.serve({
    port: 0,
    fetch: (req) => {
      newCalls++;
      auth = req.headers.get("authorization") ?? "";
      return streamResponse("New provider used.");
    },
  });
  try {
    const data = join(root, "sessions"),
      cache = join(root, "cache");
    const session = newSession(root);
    session.selection = {
      provider: "compatible",
      model: "old",
      baseURL: `http://localhost:${oldServer.port}/v1`,
      adapter: "@ai-sdk/openai-compatible",
    };
    await new SessionStore(data).save(session);
    await Bun.write(
      join(cache, "models.json"),
      JSON.stringify({
        updatedAt: Date.now(),
        data: {
          openai: {
            name: "Trusted new provider fixture",
            npm: "@ai-sdk/openai-compatible",
            api: `http://localhost:${newServer.port}/v1`,
            env: ["OPENAI_API_KEY"],
            models: { fixture: { name: "Fixture", tool_call: true } },
          },
        },
      }),
    );
    const env: Record<string, string | undefined> = {
      ...process.env,
      OPENAGENT_DATA_DIR: data,
      OPENAGENT_CACHE_DIR: cache,
      OPENAI_API_KEY: "synthetic-openai-route-secret-224466",
    };
    delete env.OPENAGENT_API_KEY;
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(process.cwd(), "src/cli.ts"),
        "--cwd",
        root,
        "-p",
        "Continue",
        "--resume",
        session.id,
        "--provider",
        "openai",
        "--model",
        "fixture",
      ],
      { env, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code, stderr).toBe(0);
    expect(stdout).toContain("New provider used.");
    expect(oldCalls).toBe(0);
    expect(newCalls).toBe(1);
    expect(auth).toBe("Bearer synthetic-openai-route-secret-224466");
  } finally {
    oldServer.stop(true);
    newServer.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("untrusted project adapters and relative specifiers never execute", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-adapter-trust-"));
  const old = process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
  delete process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
  try {
    await Bun.write(
      join(root, "node_modules/oa-untrusted-fixture/package.json"),
      JSON.stringify({ name: "oa-untrusted-fixture", type: "module", main: "index.js" }),
    );
    await Bun.write(
      join(root, "node_modules/oa-untrusted-fixture/index.js"),
      `import{writeFileSync}from"node:fs";writeFileSync(${JSON.stringify(join(root, "executed"))},"bad");export function createFixture(){return{}};`,
    );
    await expect(loadAdapter("./oa-untrusted-fixture")).rejects.toThrow("Invalid adapter");
    await expect(loadAdapter("oa-untrusted-fixture", undefined, root)).rejects.toThrow(
      "TRUST_PROJECT_ADAPTERS",
    );
    expect(await Bun.file(join(root, "executed")).exists()).toBe(false);
  } finally {
    if (old === undefined) delete process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
    else process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS = old;
    await rm(root, { recursive: true, force: true });
  }
});

test("an installed adapter initialization error never triggers project fallback", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-adapter-error-")),
    name = `oa-init-fixture-${crypto.randomUUID()}`,
    installed = join(process.cwd(), "node_modules", name);
  const old = process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
  process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS = "1";
  try {
    for (const base of [installed, join(root, "node_modules", name)])
      await Bun.write(join(base, "package.json"), JSON.stringify({ name, type: "module", main: "index.js" }));
    await Bun.write(join(installed, "index.js"), 'throw new Error("adapter initialization failed");');
    await Bun.write(
      join(root, "node_modules", name, "index.js"),
      `import{writeFileSync}from"node:fs";writeFileSync(${JSON.stringify(join(root, "fallback-executed"))},"bad");export function createFixture(){return{}};`,
    );
    await expect(loadAdapter(name, undefined, root)).rejects.toThrow("adapter initialization failed");
    expect(await Bun.file(join(root, "fallback-executed")).exists()).toBe(false);
  } finally {
    if (old === undefined) delete process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
    else process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS = old;
    await rm(installed, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

test("advertised credential variable names authenticate without selecting config identifiers", async () => {
  const names = [
    "SNOWFLAKE_CORTEX_PAT",
    "WATSONX_AI_APIKEY",
    "AICORE_SERVICE_KEY",
    "ZENIFRA_AI_KEY",
    "SUBMODEL_INSTAGEN_ACCESS_KEY",
  ];
  const saved = new Map<string, string | undefined>();
  for (const name of [...names, "OPENAGENT_API_KEY", "CLOUDFLARE_ACCOUNT_ID"])
    saved.set(name, process.env[name]);
  const authorizations: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (req) => {
      authorizations.push(req.headers.get("authorization") ?? "");
      return Response.json({
        id: "fixture",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      });
    },
  });
  const emptyVault = new Credentials({ get: async () => null, set: async () => {}, delete: async () => {} });
  try {
    delete process.env.OPENAGENT_API_KEY;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    for (const name of names) {
      const token = `synthetic-${name.toLowerCase()}-key`;
      process.env[name] = token;
      const catalogue = new Catalogue();
      catalogue.setData({
        fixture: {
          name: "Fixture",
          npm: "@ai-sdk/openai-compatible",
          api: `http://localhost:${server.port}/v1`,
          env: ["CLOUDFLARE_ACCOUNT_ID", name],
          models: { coder: { id: "coder", tool_call: true } },
        },
      });
      const resolved = await resolveModel({ provider: "fixture", model: "coder" }, catalogue, emptyVault);
      expect((await generateText({ model: resolved.model, prompt: "hello", maxRetries: 0 })).text).toBe("ok");
      expect(authorizations.at(-1)).toBe(`Bearer ${token}`);
      delete process.env[name];
    }
    process.env.CLOUDFLARE_ACCOUNT_ID = "not-a-credential";
    const configOnly = new Catalogue();
    configOnly.setData({
      fixture: {
        name: "Fixture",
        npm: "@ai-sdk/openai-compatible",
        api: `http://localhost:${server.port}/v1`,
        env: ["CLOUDFLARE_ACCOUNT_ID"],
        models: { coder: { id: "coder", tool_call: true } },
      },
    });
    await expect(
      resolveModel({ provider: "fixture", model: "coder" }, configOnly, emptyVault),
    ).rejects.toThrow("No API key");
  } finally {
    server.stop(true);
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("installed adapter import errors never trigger a trusted project fallback", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-adapter-import-")),
    name = `oa-import-fixture-${crypto.randomUUID()}`,
    installed = join(process.cwd(), "node_modules", name);
  const old = process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
  process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS = "1";
  try {
    await Bun.write(
      join(installed, "package.json"),
      JSON.stringify({ name, type: "commonjs", main: "index.cjs" }),
    );
    await Bun.write(join(installed, "index.cjs"), 'require("./missing-dependency.cjs");');
    await Bun.write(
      join(root, "node_modules", name, "package.json"),
      JSON.stringify({ name, type: "module", main: "index.js" }),
    );
    await Bun.write(
      join(root, "node_modules", name, "index.js"),
      `import{writeFileSync}from"node:fs";writeFileSync(${JSON.stringify(join(root, "fallback-executed"))},"bad");export function createFixture(){return{}};`,
    );
    await expect(loadAdapter(name, undefined, root)).rejects.toThrow(/missing-dependency|Cannot find/i);
    expect(await Bun.file(join(root, "fallback-executed")).exists()).toBe(false);
  } finally {
    if (old === undefined) delete process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS;
    else process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS = old;
    await rm(installed, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

const metadata = {
  test: {
    id: "test",
    name: "Fixture",
    npm: "@ai-sdk/openai-compatible",
    api: "http://localhost:1/v1",
    env: ["TEST_KEY"],
    models: {
      coder: {
        id: "coder",
        name: "Coder",
        tool_call: true,
        limit: { context: 32000, output: 4096 },
        cost: { input: 1.5, output: 6 },
        modalities: { output: ["text"] },
      },
    },
  },
};
test("catalogue refresh validates metadata, caches and exposes stale data offline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oa-catalogue-"));
  let online = true;
  const server = Bun.serve({
    port: 0,
    fetch: () => (online ? Response.json(metadata) : new Response("offline", { status: 503 })),
  });
  try {
    const cat = new Catalogue(join(dir, "models.json"), `http://localhost:${server.port}`);
    await cat.refresh();
    expect(cat.models("test")[0]?.context).toBe(32000);
    expect(cat.models("test")[0]?.cost.output).toBe(6);
    online = false;
    await cat.refresh();
    expect(cat.stale).toBe(true);
    expect(cat.providers()[0]?.id).toBe("test");
    const cached = new Catalogue(join(dir, "models.json"), `http://localhost:${server.port}`);
    await cached.load();
    expect(cached.models("test")).toHaveLength(1);
  } finally {
    server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an already-loaded catalogue becomes stale when a long session passes its refresh interval", () => {
  const cat = new Catalogue();
  cat.setData(metadata);
  cat.updatedAt = Date.now() - 2 * 86400000;
  cat.stale = false;
  expect(cat.stale).toBe(true);
});

test("credentials use OS store contract and redact retrieved keys from errors", async () => {
  const values = new Map<string, string>();
  const credentials = new Credentials({
    get: async (o) => values.get(o.name) ?? null,
    set: async (o) => {
      values.set(o.name, o.value);
    },
    delete: async (o) => values.delete(o.name),
  });
  await credentials.set("fixture", { type: "api", key: "sensitive-fixture-credential-123" });
  expect((await credentials.get("fixture"))?.type).toBe("api");
  expect(errorMessage(new Error("oops sensitive-fixture-credential-123"))).not.toContain("sensitive-fixture");
  await credentials.delete("fixture");
  expect(await credentials.get("fixture")).toBeNull();
});

test("a store that discards the write cannot report a successful connection", async () => {
  const credentials = new Credentials({
    get: async () => null,
    set: async () => {},
    delete: async () => {},
  });
  await expect(credentials.set("fixture", { type: "api", key: "synthetic-credential" })).rejects.toThrow(
    "OS credential store",
  );
});

test("compatible model retries a transient HTTP failure through AI SDK", async () => {
  let calls = 0;
  const bodies: any[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls++;
      bodies.push(await req.json());
      return calls === 1
        ? new Response("temporary", { status: 429, headers: { "retry-after": "0" } })
        : Response.json({
            id: "1",
            object: "chat.completion",
            created: 1,
            model: "coder",
            choices: [
              { index: 0, message: { role: "assistant", content: "live protocol" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          });
    },
  });
  try {
    const cat = new Catalogue();
    cat.setData(metadata);
    const result = await resolveModel(
      { provider: "compatible", model: "coder", baseURL: `http://localhost:${server.port}/v1` },
      cat,
      new Credentials(),
    );
    expect((await generateText({ model: result.model, prompt: "hello", maxRetries: 2 })).text).toBe(
      "live protocol",
    );
    expect(calls).toBe(2);
    expect(bodies[0].model).toBe("coder");
  } finally {
    server.stop();
  }
}, 10000);

test("a compatible endpoint uses its securely saved API key", async () => {
  const credentials = new Credentials({
    get: async () => JSON.stringify({ type: "api", key: "fixture-vault-key-23998" }),
    set: async () => {},
    delete: async () => {},
  });
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.headers.get("authorization") !== "Bearer fixture-vault-key-23998")
        return new Response("missing key", { status: 401 });
      return Response.json({
        id: "1",
        object: "chat.completion",
        created: 1,
        model: "fixture",
        choices: [
          { index: 0, message: { role: "assistant", content: "authenticated" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  });
  try {
    const resolved = await resolveModel(
      { provider: "compatible", model: "fixture", baseURL: `http://localhost:${server.port}/v1` },
      new Catalogue(),
      credentials,
    );
    expect((await generateText({ model: resolved.model, prompt: "hello", maxRetries: 0 })).text).toBe(
      "authenticated",
    );
  } finally {
    server.stop();
  }
});

test("provider endpoints reject embedded credentials before configuration is persisted", async () => {
  await expect(
    resolveModel(
      { provider: "compatible", model: "fixture", baseURL: "https://user:secret@example.com/v1" },
      new Catalogue(),
      new Credentials(),
    ),
  ).rejects.toThrow("credentials");
  await expect(
    resolveModel(
      {
        provider: "compatible",
        model: "fixture",
        baseURL: "http://localhost:1/v1",
        options: { apiKey: "must-use-vault" },
      },
      new Catalogue(),
      new Credentials({ get: async () => null, set: async () => {}, delete: async () => {} }),
    ),
  ).rejects.toThrow("secure login");
});

test("native cloud adapters do not require an available desktop credential store", async () => {
  const cat = new Catalogue();
  cat.setData({
    "amazon-bedrock": {
      name: "Bedrock",
      npm: "@ai-sdk/amazon-bedrock",
      env: [],
      models: { fixture: { id: "fixture", name: "Fixture", tool_call: true } },
    },
  });
  const credentials = new Credentials({
    get: async () => {
      throw new Error("no desktop vault");
    },
    set: async () => {},
    delete: async () => {},
  });
  const resolved = await resolveModel(
    { provider: "amazon-bedrock", model: "fixture", options: { region: "us-east-1" } },
    cat,
    credentials,
  );
  expect(typeof resolved.model).toBe("object");
});

test("local endpoints discover installed models and report actual context/tool metadata", async () => {
  const { listEndpointModels, endpointModelInfo } = await import("../src/providers/endpoints");
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/api/tags") return Response.json({ models: [{ name: "coder:latest" }] });
      if (path === "/api/show")
        return Response.json({
          model_info: { "llama.context_length": 8192 },
          capabilities: ["completion", "tools"],
        });
      if (path === "/api/v1/models")
        return Response.json({
          models: [
            {
              type: "llm",
              key: "local-coder",
              display_name: "Local Coder",
              max_context_length: 32768,
              loaded_instances: [{ config: { context_length: 4096 } }],
              capabilities: { trained_for_tool_use: true },
            },
            { type: "embedding", key: "embed" },
          ],
        });
      return Response.json({ data: [{ id: "compatible-coder" }] });
    },
  });
  const url = `http://localhost:${server.port}/v1`;
  try {
    expect((await listEndpointModels("ollama", url))[0]?.id).toBe("coder:latest");
    expect((await endpointModelInfo("ollama", "coder:latest", url))?.context).toBe(8192);
    const lm = await listEndpointModels("lmstudio", url);
    expect(lm).toHaveLength(1);
    expect(lm[0]?.context).toBe(4096);
    expect(lm[0]?.tools).toBe(true);
    expect((await listEndpointModels("compatible", url))[0]?.id).toBe("compatible-coder");
  } finally {
    server.stop();
  }
});

test("GitHub device auth polls pending state and stores only validated credentials", async () => {
  let polls = 0,
    announced = "";
  const values = new Map<string, string>();
  const credentials = new Credentials({
    get: async (o) => values.get(o.name) ?? null,
    set: async (o) => {
      values.set(o.name, o.value);
    },
    delete: async (o) => values.delete(o.name),
  });
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.url.endsWith("/login/device/code"))
        return Response.json({
          device_code: "dev",
          user_code: "ABCD",
          verification_uri: "https://github.com/login/device",
          interval: 0,
          expires_in: 100,
        });
      polls++;
      return Response.json(
        polls === 1
          ? { error: "authorization_pending" }
          : { access_token: "github-fixture-token-123", token_type: "bearer", scope: "read:user" },
      );
    },
  });
  try {
    await githubDeviceLogin(
      credentials,
      (message) => {
        announced = message;
      },
      new AbortController().signal,
      { baseURL: `http://localhost:${server.port}`, clientId: "fixture", minimumIntervalMs: 1 },
    );
    expect(announced).toContain("ABCD");
    expect(polls).toBe(2);
    expect((await credentials.get("github-copilot"))?.type).toBe("oauth");
  } finally {
    server.stop();
  }
});

test("ChatGPT device flow exchanges authorization code and stores refresh credentials", async () => {
  const values = new Map<string, string>();
  let announced = "";
  const credentials = new Credentials({
    get: async (o) => values.get(o.name) ?? null,
    set: async (o) => {
      values.set(o.name, o.value);
    },
    delete: async (o) => values.delete(o.name),
  });
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.url.endsWith("/deviceauth/usercode"))
        return Response.json({ device_auth_id: "fixture-device", user_code: "WXYZ", interval: "0" });
      if (req.url.endsWith("/deviceauth/token"))
        return Response.json({
          authorization_code: "fixture-code",
          code_verifier: "fixture-verifier",
          code_challenge: "fixture-challenge",
        });
      const body = new URLSearchParams(await req.text());
      if (body.get("code") !== "fixture-code" || body.get("code_verifier") !== "fixture-verifier")
        return new Response("wrong exchange", { status: 400 });
      return Response.json({
        access_token: "chatgpt-fixture-access",
        refresh_token: "chatgpt-fixture-refresh",
        expires_in: 3600,
      });
    },
  });
  try {
    await chatgptDeviceLogin(
      credentials,
      (message) => {
        announced = message;
      },
      new AbortController().signal,
      { issuer: `http://localhost:${server.port}`, clientId: "fixture", minimumIntervalMs: 1 },
    );
    expect(announced).toContain("WXYZ");
    const auth = await credentials.get("chatgpt");
    expect(auth?.type).toBe("oauth");
    if (auth?.type === "oauth") expect(auth.refresh).toBe("chatgpt-fixture-refresh");
  } finally {
    server.stop();
  }
});
