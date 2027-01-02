import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ModelInfo = {
  id: string;
  provider: string;
  name: string;
  context: number;
  output: number;
  cost: { input?: number; output?: number };
  tools?: boolean;
  status?: string;
  releaseDate?: string;
  route?: { npm?: string; api?: string; shape?: string };
};
export type ProviderInfo = {
  id: string;
  name: string;
  npm: string;
  api?: string;
  env: string[];
  models: Record<string, any>;
};
export class Catalogue {
  private data: Record<string, ProviderInfo> = {};
  updatedAt = 0;
  private staleFlag = true;
  get stale() {
    return this.staleFlag || Date.now() - this.updatedAt > 86_400_000;
  }
  set stale(value: boolean) {
    this.staleFlag = value;
  }
  lastError?: string;
  private refreshing?: Promise<void>;
  constructor(
    readonly cacheFile = join(
      process.env.OPENAGENT_CACHE_DIR ?? join(homedir(), ".cache", "openagent"),
      "models.json",
    ),
    readonly url = "https://models.dev/api.json",
  ) {}
  setData(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("Invalid Models.dev catalogue.");
    const result: Record<string, ProviderInfo> = {};
    for (const [id, value] of Object.entries(raw)) {
      const p = value as any;
      if (!p || typeof p.name !== "string" || typeof p.models !== "object" || !p.models) continue;
      result[id] = {
        id,
        name: p.name,
        npm: typeof p.npm === "string" ? p.npm : "",
        api: p.api,
        env: Array.isArray(p.env) ? p.env.filter((s: unknown) => typeof s === "string") : [],
        models: p.models,
      };
    }
    if (!Object.keys(result).length) throw new Error("Models.dev returned no valid providers.");
    this.data = result;
  }
  async load() {
    try {
      const cache = JSON.parse(await readFile(this.cacheFile, "utf8"));
      this.setData(cache.data);
      this.updatedAt = cache.updatedAt ?? 0;
      this.stale = Date.now() - this.updatedAt > 86_400_000;
    } catch {
      this.stale = true;
    }
  }
  async refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }
  private async doRefresh() {
    try {
      const response = await fetch(this.url, { signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.setData(await response.json());
      this.updatedAt = Date.now();
      this.stale = false;
      this.lastError = undefined;
      await mkdir(dirname(this.cacheFile), { recursive: true });
      const temp = `${this.cacheFile}.${crypto.randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify({ updatedAt: this.updatedAt, data: this.data }));
      await rename(temp, this.cacheFile);
    } catch (error) {
      this.stale = true;
      this.lastError = error instanceof Error ? error.message : String(error);
      if (!this.providers().length) {
        await this.load();
        this.stale = true;
      }
      if (!this.providers().length)
        throw new Error(
          `Cannot load Models.dev: ${this.lastError}. Check connectivity or configure --base-url.`,
        );
    }
  }
  providers(): ProviderInfo[] {
    return Object.values(this.data).sort((a, b) => a.name.localeCompare(b.name));
  }
  provider(id: string): ProviderInfo | undefined {
    return this.data[id];
  }
  models(provider?: string): ModelInfo[] {
    const result: ModelInfo[] = [];
    for (const p of this.providers().filter((p) => !provider || p.id === provider))
      for (const [id, m] of Object.entries(p.models)) {
        if (m.modalities?.output && !m.modalities.output.includes("text")) continue;
        result.push({
          id,
          provider: p.id,
          name: m.name ?? id,
          context: m.limit?.context ?? 0,
          output: m.limit?.output ?? 0,
          cost: { input: m.cost?.input, output: m.cost?.output },
          tools: m.tool_call === true,
          status: m.status,
          releaseDate: m.release_date,
          route:
            m.provider && typeof m.provider === "object"
              ? {
                  npm: typeof m.provider.npm === "string" ? m.provider.npm : undefined,
                  api: typeof m.provider.api === "string" ? m.provider.api : undefined,
                  shape: typeof m.provider.shape === "string" ? m.provider.shape : undefined,
                }
              : undefined,
        });
      }
    return result.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));
  }
  model(provider: string, id: string) {
    return this.models(provider).find((m) => m.id === id);
  }
}
