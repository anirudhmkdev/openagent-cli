import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ThemeName = "midnight" | "paper" | "contrast";
export type Verbosity = "quiet" | "normal" | "verbose";
export type Settings = {
  theme: ThemeName;
  sidebar: boolean;
  diffWrap: boolean;
  animations: boolean;
  verbosity: Verbosity;
  groupTools: boolean;
  favoriteModels: string[];
  recentModels: string[];
  connectedProviders?: string[];
};
export const DEFAULT_SETTINGS: Settings = {
  theme: "midnight",
  sidebar: true,
  diffWrap: true,
  animations: true,
  verbosity: "normal",
  groupTools: true,
  favoriteModels: [],
  recentModels: [],
};
const themes = new Set<ThemeName>(["midnight", "paper", "contrast"]);
const verbosities = new Set<Verbosity>(["quiet", "normal", "verbose"]);
function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string => typeof item === "string" && item.length > 0 && item.length < 240,
      ),
    ),
  ].slice(0, 20);
}
export function sanitizeSettings(value: unknown): Settings {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    theme: themes.has(raw.theme as ThemeName) ? (raw.theme as ThemeName) : DEFAULT_SETTINGS.theme,
    sidebar: typeof raw.sidebar === "boolean" ? raw.sidebar : DEFAULT_SETTINGS.sidebar,
    diffWrap: typeof raw.diffWrap === "boolean" ? raw.diffWrap : DEFAULT_SETTINGS.diffWrap,
    animations: typeof raw.animations === "boolean" ? raw.animations : DEFAULT_SETTINGS.animations,
    verbosity: verbosities.has(raw.verbosity as Verbosity)
      ? (raw.verbosity as Verbosity)
      : DEFAULT_SETTINGS.verbosity,
    groupTools: typeof raw.groupTools === "boolean" ? raw.groupTools : DEFAULT_SETTINGS.groupTools,
    favoriteModels: strings(raw.favoriteModels),
    recentModels: strings(raw.recentModels),
    connectedProviders: Array.isArray(raw.connectedProviders)
      ? strings(raw.connectedProviders).filter((id) => /^[a-zA-Z0-9_.-]{1,100}$/.test(id))
      : undefined,
  };
}
export class SettingsStore {
  readonly file: string;
  constructor(file = join(SettingsStore.defaultDirectory(), "settings.json")) {
    this.file = file;
  }
  static defaultDirectory() {
    return process.env.OPENAGENT_DATA_DIR ?? join(homedir(), ".local", "share", "openagent");
  }
  async load(): Promise<Settings> {
    try {
      return sanitizeSettings(JSON.parse(await readFile(this.file, "utf8")));
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  async save(settings: Settings): Promise<Settings> {
    const clean = sanitizeSettings(settings);
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(clean, null, 2), { flag: "wx", mode: 0o600 });
      await rename(temp, this.file);
    } finally {
      await unlink(temp).catch(() => {});
    }
    return clean;
  }
}
export function updateRecentModel(settings: Settings, key: string): Settings {
  return {
    ...settings,
    recentModels: [key, ...settings.recentModels.filter((item) => item !== key)].slice(0, 10),
  };
}
export function toggleFavoriteModel(settings: Settings, key: string): Settings {
  const exists = settings.favoriteModels.includes(key);
  return {
    ...settings,
    favoriteModels: exists
      ? settings.favoriteModels.filter((item) => item !== key)
      : [...settings.favoriteModels, key].slice(0, 20),
  };
}
