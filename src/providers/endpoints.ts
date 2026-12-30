import { registerSecret } from "../core/events";

export const endpointDefaults: Record<string, string> = {
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
};
export type EndpointModel = { id: string; name: string; context?: number; tools?: boolean };
export function validateBaseURL(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Provider base URL is invalid.");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((key) => /key|token|secret|password|signature|authorization/i.test(key))
  )
    throw new Error(
      "Provider base URLs must use HTTP(S) without embedded credentials or secret query parameters.",
    );
  return url;
}
async function request(url: string, key?: string, init?: RequestInit): Promise<any> {
  validateBaseURL(url);
  if (key) registerSecret(key);
  const response = await fetch(url, {
    ...init,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...init?.headers },
    signal: AbortSignal.timeout(4000),
    redirect: "error",
  });
  if (!response.ok)
    throw Object.assign(
      new Error(`Model endpoint returned HTTP ${response.status}. Check the server and its API key.`),
      { status: response.status },
    );
  if (Number(response.headers.get("content-length")) > 4_000_000)
    throw new Error("Model catalogue response is too large.");
  return response.json();
}
export async function listEndpointModels(
  provider: string,
  baseURL = endpointDefaults[provider],
  key?: string,
): Promise<EndpointModel[]> {
  if (!baseURL) throw new Error("Configure a compatible base URL first.");
  validateBaseURL(baseURL);
  const base = baseURL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  if (provider === "ollama") {
    const data = await request(`${base}/api/tags`, key);
    if (!Array.isArray(data.models)) throw new Error("Ollama returned an invalid model list.");
    return data.models
      .filter((m: any) => typeof m.name === "string")
      .map((m: any) => ({ id: m.name, name: m.name }));
  }
  if (provider === "lmstudio") {
    try {
      const data = await request(`${base}/api/v1/models`, key);
      if (!Array.isArray(data.models)) throw new Error("LM Studio returned an invalid model list.");
      return data.models
        .filter((m: any) => m.type === "llm" && typeof m.key === "string")
        .map((m: any) => ({
          id: m.key,
          name: m.display_name ?? m.key,
          context: m.loaded_instances?.[0]?.config?.context_length ?? m.max_context_length ?? undefined,
          tools: m.capabilities?.trained_for_tool_use,
        }));
    } catch (error: any) {
      if (error.status !== 404) throw error;
    }
  }
  const data = await request(`${baseURL.replace(/\/$/, "")}/models`, key);
  if (!Array.isArray(data.data)) throw new Error("The compatible endpoint returned an invalid model list.");
  return data.data
    .filter((m: any) => typeof m.id === "string")
    .map((m: any) => ({ id: m.id, name: m.id, context: m.context_length ?? undefined }));
}
export async function endpointModelInfo(
  provider: string,
  model: string,
  baseURL = endpointDefaults[provider],
  key?: string,
): Promise<EndpointModel | undefined> {
  if (!baseURL) return;
  if (provider === "ollama") {
    const base = baseURL.replace(/\/v1\/?$/, "").replace(/\/$/, "");
    const data = await request(`${base}/api/show`, key, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const context = Object.entries(data.model_info ?? {}).find(
      ([name, value]) => name.endsWith(".context_length") && typeof value === "number",
    )?.[1] as number | undefined;
    return {
      id: model,
      name: model,
      context,
      tools: Array.isArray(data.capabilities) ? data.capabilities.includes("tools") : undefined,
    };
  }
  return (await listEndpointModels(provider, baseURL, key)).find((m) => m.id === model);
}
