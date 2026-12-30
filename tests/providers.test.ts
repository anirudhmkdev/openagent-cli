import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateText } from "ai";
import { errorMessage } from "../src/core/events";
import { chatgptDeviceLogin, githubDeviceLogin } from "../src/providers/auth";
import { Catalogue } from "../src/providers/catalogue";
import { Credentials } from "../src/providers/credentials";
import { resolveModel } from "../src/providers/registry";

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
