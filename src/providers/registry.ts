import { createRequire } from "node:module";
import { join } from "node:path";
import type { LanguageModel } from "ai";
import { validateProviderOptions as validateOptions } from "../core/config";
import { registerSecret } from "../core/events";
import type { Catalogue, ModelInfo } from "./catalogue";
import type { Credential } from "./credentials";
import { Credentials } from "./credentials";
import { endpointModelInfo, validateBaseURL } from "./endpoints";

export type Selection = {
  provider: string;
  model: string;
  baseURL?: string;
  apiKey?: string;
  options?: Record<string, unknown>;
  adapter?: string;
  factory?: string;
};
export type ResolvedModel = { model: LanguageModel; info?: ModelInfo; provider: string };
const factoryNames: Record<string, string> = {
  "@ai-sdk/openai": "createOpenAI",
  "@ai-sdk/openai-compatible": "createOpenAICompatible",
  "@ai-sdk/anthropic": "createAnthropic",
  "@ai-sdk/google": "createGoogleGenerativeAI",
  "@ai-sdk/amazon-bedrock": "createAmazonBedrock",
  "@ai-sdk/amazon-bedrock/mantle": "createBedrockMantle",
  "@ai-sdk/alibaba": "createAlibaba",
  "@ai-sdk/google-vertex": "createVertex",
  "@ai-sdk/google-vertex/anthropic": "createVertexAnthropic",
  "@ai-sdk/azure": "createAzure",
  "@ai-sdk/gateway": "createGateway",
  "@ai-sdk/cohere": "createCohere",
  "@ai-sdk/mistral": "createMistral",
  "@ai-sdk/perplexity": "createPerplexity",
  "@ai-sdk/xai": "createXai",
  "@ai-sdk/deepinfra": "createDeepInfra",
  "@ai-sdk/groq": "createGroq",
  "@ai-sdk/togetherai": "createTogetherAI",
  "@ai-sdk/cerebras": "createCerebras",
  "@openrouter/ai-sdk-provider": "createOpenRouter",
  "watsonx-ai-provider": "createWatsonx",
};
export async function loadAdapter(
  npm: string,
  factory?: string,
  projectRoot = process.cwd(),
): Promise<(options: any) => any> {
  // Only package specifiers: never fetch/evaluate a URL or a catalogue-supplied file path.
  if (!/^(?:@[a-z0-9_-][a-z0-9._-]*\/)?[a-z0-9_-][a-z0-9._-]*(?:\/[a-z0-9_-][a-z0-9._-]*)?$/i.test(npm))
    throw new Error(`Invalid adapter package: ${npm}`);
  let resolved: string;
  try {
    resolved = createRequire(import.meta.url).resolve(npm);
  } catch (error: any) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    if (process.env.OPENAGENT_TRUST_PROJECT_ADAPTERS !== "1")
      throw new Error(
        `Adapter ${npm} is unavailable in the OpenAgent installation. Project adapter loading requires explicit OPENAGENT_TRUST_PROJECT_ADAPTERS=1 after reviewing its code.`,
      );
    try {
      const require = createRequire(join(projectRoot, "package.json"));
      resolved = require.resolve(npm);
    } catch {
      throw new Error(
        `Adapter ${npm} is not installed. Install its current AI SDK-compatible version in your project with bun add ${npm
          .split("/")
          .slice(0, npm.startsWith("@") ? 2 : 1)
          .join("/")}, or configure an OpenAI-compatible --base-url.`,
      );
    }
  }
  // A package that resolved but threw during import must never select a different implementation.
  const module: any = await import(resolved);
  const name = factory ?? factoryNames[npm];
  if (name && typeof module[name] === "function") return module[name];
  const factories = Object.entries(module).filter(
    ([key, value]) =>
      /^create[A-Z]/.test(key) &&
      typeof value === "function" &&
      !/(Error|Stream|Transport|Fetch|Config)/.test(key),
  );
  if (factories.length === 1) return factories[0]?.[1] as (options: any) => any;
  throw new Error(
    `Adapter ${npm} needs an explicit factory name in provider configuration. Available factories: ${factories.map(([name]) => name).join(", ")}.`,
  );
}
export async function resolveModel(
  selection: Selection,
  catalogue: Catalogue,
  credentials = new Credentials(),
): Promise<ResolvedModel> {
  validateOptions(selection.options);
  const { provider, model: id } = selection;
  if (!id.trim()) throw new Error("Select a model ID with --model or /models.");
  const local = provider === "ollama" || provider === "lmstudio";
  const compatible = local || provider === "compatible" || Boolean(selection.baseURL);
  const meta = catalogue.provider(provider);
  if (
    !meta &&
    !compatible &&
    !selection.adapter &&
    !["openai", "anthropic", "google", "chatgpt", "github-copilot"].includes(provider)
  )
    throw new Error(`Unknown provider ${provider}. Refresh Models.dev or configure --base-url.`);
  let info = catalogue.model(provider, id);
  if (info && info.tools === false)
    throw new Error(`${info.name} does not advertise tool calling; choose a coding-capable model.`);
  const envNames = meta?.env ?? [`${provider.toUpperCase().replaceAll("-", "_")}_API_KEY`];
  if (selection.baseURL) validateBaseURL(selection.baseURL);
  const adapterName = selection.adapter ?? info?.route?.npm ?? meta?.npm;
  const cloud =
    adapterName?.startsWith("@ai-sdk/amazon-bedrock") || adapterName?.startsWith("@ai-sdk/google-vertex");
  let key = provider === "chatgpt" ? undefined : (selection.apiKey ?? process.env.OPENAGENT_API_KEY);
  for (const env of envNames.filter(
    (name) =>
      /(?:^|_)(?:API_KEY|APIKEY|KEY|TOKEN|PAT|SECRET|SECRET_ACCESS_KEY|ACCESS_KEY_ID|ACCESS_KEY|PASSWORD|BEARER_TOKEN)$/i.test(
        name,
      ) && !/^(?:GOOGLE_APPLICATION_CREDENTIALS)$/.test(name),
  ))
    if (provider !== "chatgpt" && !key && process.env[env]) key = process.env[env];
  let saved: Credential | null = null;
  if (!key) {
    try {
      saved = await credentials.get(provider);
    } catch (error) {
      if (!compatible && !cloud) throw error;
    }
  }
  if (!key && saved?.type === "api") key = saved.key;
  let baseURL = selection.baseURL ?? info?.route?.api ?? meta?.api;
  let npm =
    selection.adapter ??
    info?.route?.npm ??
    meta?.npm ??
    { openai: "@ai-sdk/openai", anthropic: "@ai-sdk/anthropic", google: "@ai-sdk/google" }[
      provider as "openai"
    ];
  const options: Record<string, any> = { ...selection.options };
  if (provider === "chatgpt") {
    if (!saved) throw new Error("Sign in first: openagent login chatgpt");
    const { refreshChatgpt } = await import("./auth");
    const auth = await refreshChatgpt(credentials, saved);
    if (auth.type !== "oauth") throw new Error("ChatGPT requires OAuth credentials.");
    const { createOpenAI } = await import("@ai-sdk/openai");
    const native = createOpenAI({
      apiKey: auth.access,
      baseURL: "https://chatgpt.com/backend-api/codex",
      headers: {
        ...(auth.accountId ? { "ChatGPT-Account-Id": auth.accountId } : {}),
        originator: "openagent",
      },
      fetch: (async (input: any, init: any) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        body.store = false;
        delete body.max_output_tokens;
        return fetch(input, { ...init, body: JSON.stringify(body) });
      }) as typeof fetch,
    });
    return { model: native.responses(id), info, provider };
  }
  if (provider === "github-copilot") {
    const github = key ?? (saved?.type === "oauth" ? saved.access : undefined);
    if (!github)
      throw new Error("Sign in first: openagent login github-copilot, or set COPILOT_GITHUB_TOKEN.");
    const { copilotToken } = await import("./auth");
    const token = await copilotToken(github);
    key = token.key;
    baseURL = token.baseURL;
    npm = selection.adapter ?? info?.route?.npm ?? "@ai-sdk/openai-compatible";
    options.headers = {
      "User-Agent": "OpenAgent/0.3.0",
      "X-Initiator": "user",
      "Copilot-Integration-Id": "openagent",
    };
  }
  if (local || provider === "compatible") {
    npm = "@ai-sdk/openai-compatible";
    baseURL =
      selection.baseURL ??
      (provider === "ollama"
        ? "http://localhost:11434/v1"
        : provider === "lmstudio"
          ? "http://localhost:1234/v1"
          : undefined);
  } else if (selection.baseURL && !selection.adapter) npm = "@ai-sdk/openai-compatible";
  if (npm === "@ai-sdk/openai-compatible" && !baseURL)
    throw new Error(`Provider ${provider} needs a --base-url.`);
  if (baseURL)
    baseURL = baseURL.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_match, name) => {
      const value = process.env[name];
      if (!value)
        throw new Error(`Provider ${provider} requires environment setting ${name} for its endpoint.`);
      if (!/^[a-zA-Z0-9._-]+$/.test(value))
        throw new Error(
          `Provider endpoint setting ${name} must contain only letters, digits, dots, hyphens or underscores.`,
        );
      return value;
    });
  if (baseURL) validateBaseURL(baseURL);
  if (key) registerSecret(key);
  // Native cloud SDKs own their established environment/identity credential chain.
  if (!key && !saved && !local && !compatible && !cloud && provider !== "github-copilot")
    throw new Error(
      `No API key for ${provider}. Run openagent login ${provider} or set ${envNames.join(" / ")}.`,
    );
  if (!npm)
    throw new Error(`No AI SDK adapter metadata for ${provider}; configure adapter/factory or --base-url.`);
  const factory = await loadAdapter(npm, selection.factory);
  if (npm === "@ai-sdk/azure") {
    options.resourceName ??= process.env.AZURE_RESOURCE_NAME;
    options.apiVersion ??= process.env.AZURE_API_VERSION;
    if (!baseURL && !options.resourceName)
      throw new Error(
        "Azure requires AZURE_RESOURCE_NAME, provider-options.resourceName, or an explicit base URL.",
      );
  }
  if (npm.startsWith("@ai-sdk/amazon-bedrock"))
    options.region ??= process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  if (npm.startsWith("@ai-sdk/google-vertex")) {
    options.project ??= process.env.GOOGLE_VERTEX_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
    options.location ??= process.env.GOOGLE_VERTEX_LOCATION ?? "us-central1";
  }
  const native = factory({
    ...options,
    ...(key ? { apiKey: key } : {}),
    ...(baseURL ? { baseURL } : {}),
    name: provider,
    includeUsage: true,
  });
  if (local) {
    try {
      const details = await endpointModelInfo(provider, id, baseURL, key);
      if (details) {
        if (details.tools === false) throw new Error(`${details.name} does not advertise tool calling.`);
        info = {
          id,
          provider,
          name: details.name,
          context: details.context ?? 0,
          output: 0,
          cost: {},
          tools: details.tools,
        };
      }
    } catch (error: any) {
      if (error.message?.includes("does not advertise")) throw error;
    }
  }
  const shape = info?.route?.shape;
  if (shape && !["responses", "completions"].includes(shape))
    throw new Error(
      `Model protocol ${shape} is not supported by this coding route; configure a supported adapter/model.`,
    );
  if (shape === "responses" && typeof native.responses !== "function")
    throw new Error(
      `Adapter ${npm} does not expose the required Responses API. Select a compatible adapter or another model.`,
    );
  const model =
    shape === "responses"
      ? native.responses(id)
      : shape === "completions" && typeof native.chat === "function"
        ? native.chat(id)
        : typeof native.languageModel === "function"
          ? native.languageModel(id)
          : typeof native.chatModel === "function"
            ? native.chatModel(id)
            : native(id);
  return { model, info, provider };
}
