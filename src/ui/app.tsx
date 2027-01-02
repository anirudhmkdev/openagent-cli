import { basename } from "node:path";
import {
  DiffRenderable,
  type ScrollBoxRenderable,
  SyntaxStyle,
  type TextareaRenderable,
} from "@opentui/core";
import { extend, render, useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import type { Agent } from "../core/agent";
import { estimateTokens } from "../core/context";
import {
  type Action,
  type AgentEvent,
  type Decision,
  errorMessage,
  redact,
  registerSecret,
} from "../core/events";
import { startupMark } from "../core/profile";
import { defaultTitle } from "../core/session";
import {
  DEFAULT_SETTINGS,
  type Settings,
  type SettingsStore,
  sanitizeSettings,
  type ThemeName,
  toggleFavoriteModel,
  type Verbosity,
} from "../core/settings";
import { formatReport } from "../core/verification";
import { closestMenuCommand, filterMenuCommands, MENU_COMMANDS, menuCommandHelp } from "./command-menu";
import { resolveCommand } from "./commands";
import { expandPastePlaceholders, makePastePlaceholder, PromptHistory, shouldAttachPaste } from "./composer";
import {
  buildEntries,
  contextLines,
  type Entry,
  formatUsage,
  groupEntries,
  replyMetadata,
  searchEntries,
  thoughtEntry,
  timelineEntries,
} from "./transcript";

declare module "@opentui/solid" {
  interface OpenTUIComponents {
    diff: typeof DiffRenderable;
  }
}
type Dialog = {
  title: string;
  detail: string;
  options: { name: string; value: string; description?: string }[];
  resolve: (value: string) => void;
  secret?: boolean;
  shortcuts?: DialogShortcuts;
};
export type DialogShortcuts = {
  ctrlF?: (selected: string | undefined) => Promise<Dialog["options"] | undefined>;
  ctrlR?: () => Promise<Dialog["options"] | undefined>;
};
export type UiActions = {
  choose: (
    title: string,
    detail: string,
    options: Dialog["options"],
    shortcuts?: DialogShortcuts,
  ) => Promise<string>;
  refresh: () => void;
  secret: (title: string, detail: string) => Promise<string | undefined>;
  notice: (text: string) => void;
  signal: AbortSignal;
};
type Tab = { id: string; title: string; updatedAt: string };
export type AppProps = {
  agent: Agent;
  modelLabel: string;
  providerConnected?: boolean;
  mcpServerCount?: number;
  mcpStatus?: () => { name: string; status: "connected" | "failed" | "disconnected" }[];
  currentSelection?: () => { provider: string; model: string; baseURL?: string };
  hasCredential?: (provider: string) => boolean;
  version?: string;
  loadSessions?: () => Promise<Tab[]>;
  branch?: string;
  onExit?: () => void;
  onModeChange?: () => Promise<void>;
  onCommand?: (command: string, arg: string, ui: UiActions) => Promise<string | undefined>;
  contextLimit?: number;
  settings?: Settings;
  settingsStore?: SettingsStore;
};
extend({
  diff: DiffRenderable,
});
const palettes = {
  midnight: {
    bg: "#0c1117",
    panel: "#151b23",
    line: "#252c35",
    text: "#c5cdd7",
    muted: "#89939f",
    accent: "#bb9aff",
    warm: "#efbb7a",
    error: "#fa8b8b",
  },
  paper: {
    bg: "#f7f2e8",
    panel: "#ebe3d5",
    line: "#d4c8b6",
    text: "#262b31",
    muted: "#6d665c",
    accent: "#7047c2",
    warm: "#995a12",
    error: "#b42318",
  },
  contrast: {
    bg: "#000000",
    panel: "#151515",
    line: "#3d3d3d",
    text: "#ffffff",
    muted: "#c8c8c8",
    accent: "#d7b8ff",
    warm: "#ffd166",
    error: "#ff6b6b",
  },
};
type Palette = typeof palettes.midnight;
export const themes = Object.keys(palettes) as ThemeName[];
export function App(props: AppProps) {
  const renderer = useRenderer(),
    dimensions = useTerminalDimensions();
  const [settings, setSettings] = createSignal<Settings>({
    ...DEFAULT_SETTINGS,
    ...(props.settings ?? {}),
  });
  const [providerConnected, setProviderConnected] = createSignal(Boolean(props.providerConnected));
  const activePalette = () => palettes[settings().theme] ?? palettes.midnight;
  const c = new Proxy({} as Palette, {
    get: (_target, key) => activePalette()[key as keyof Palette],
  });
  const makeSyntax = (theme: ThemeName) =>
    SyntaxStyle.fromStyles(
      {
        default: {
          fg: palettes[theme].text,
        },
        "markup.heading": {
          fg: palettes[theme].accent,
          bold: true,
        },
        "markup.strong": {
          bold: true,
        },
        "markup.raw": {
          fg: palettes[theme].warm,
        },
        "punctuation.special": {
          fg: palettes[theme].muted,
        },
      },
      renderer.nativeScene,
    );
  const [syntax, setSyntax] = createSignal(makeSyntax(settings().theme));
  const transcript = () => buildEntries(props.agent.session.messages, props.agent.session.replies);
  const [entries, setEntries] = createSignal<Entry[]>(transcript());
  const [mcpExpanded, setMcpExpanded] = createSignal(false);
  const [frame, setFrame] = createSignal(0);
  const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
  const [stashedPrompts, setStashedPrompts] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false),
    [status, setStatus] = createSignal("Ready"),
    [revision, setRevision] = createSignal(0);
  createEffect(() => {
    if (!busy() || !settings().animations) return;
    const timer = setInterval(() => setFrame((n) => (n + 1) % spinner.length), 100);
    onCleanup(() => clearInterval(timer));
  });
  const [queuedPrompts, setQueuedPrompts] = createSignal<string[]>([]);
  const [dialog, setDialog] = createSignal<Dialog>(),
    [draft, setDraft] = createSignal("");
  const [expandedGroups, setExpandedGroups] = createSignal(new Set<string>());
  const [expandedCompactions, setExpandedCompactions] = createSignal(new Set<string>());
  const [expandedThoughts, setExpandedThoughts] = createSignal(new Set<string>());
  const [sessionTabs, setSessionTabs] = createSignal<Tab[]>([]);
  const [thinking, setThinking] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [search, setSearch] = createSignal<{ query: string; ids: string[]; index: number }>();
  const history = new PromptHistory(
    props.agent.session.messages.flatMap((message) => {
      if (message.role !== "user") return [];
      const text =
        typeof message.content === "string"
          ? message.content.split("\n\nMentioned project files")[0]!
          : message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      return text.startsWith("Conversation summary:") || !text.trim() ? [] : [text];
    }),
  );
  const pasteAttachments = new Map<number, string>();
  let pasteCounter = 0;
  const [query, setQuery] = createSignal(""),
    [selected, setSelected] = createSignal(0);
  const [detailOffset, setDetailOffset] = createSignal(0);
  const detailPageSize = () => Math.max(1, dimensions().height - 12);
  const detailLines = () => {
    const width = Math.max(1, dimensions().width - 8);
    return (dialog()?.detail ?? "")
      .replaceAll("\t", "    ")
      .split("\n")
      .flatMap((line) => {
        const chars = Array.from(line);
        const lines = [];
        let current = "",
          cells = 0;
        for (const char of chars) {
          const size = Bun.stringWidth(char);
          if (cells + size > width && current) {
            lines.push(current);
            current = "";
            cells = 0;
          }
          current += char;
          cells += size;
        }
        if (current) lines.push(current);
        return lines.length ? lines : [""];
      });
  };
  const previewComplete = () => detailOffset() + detailPageSize() >= detailLines().length;
  let dialogTail = Promise.resolve(),
    dialogEpoch = 0;
  const [suggestions, setSuggestions] = createSignal<string[]>([]);
  const [suggestionIndex, setSuggestionIndex] = createSignal(0);
  const [commandMenuDismissed, setCommandMenuDismissed] = createSignal(false);
  const slashOpen = () =>
    !dialog() && !commandMenuDismissed() && /^\/[a-z-]*$/i.test(draft()) && suggestions().length > 0;
  const [secretLength, setSecretLength] = createSignal(0);
  let secretValue = "",
    commandController: AbortController | undefined;
  let draftVersion = 0,
    disposed = false,
    drainingQueue = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let composer!: TextareaRenderable, scroll!: ScrollBoxRenderable;
  let stream = "",
    flushTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    disposed = true;
    dialogEpoch++;
    draftVersion++;
    if (flushTimer) clearTimeout(flushTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
    syntax().destroy();
    props.agent.abort();
    commandController?.abort();
    secretValue = "";
    const d = dialog();
    if (d) d.resolve("deny");
  });
  const append = (
    role: Entry["role"],
    text: string,
    id: string = crypto.randomUUID(),
    tool?: string,
    detail?: string,
  ) => {
    setEntries((prev) => [
      ...prev.slice(-250),
      {
        role,
        text,
        id,
        tool,
        detail,
      },
    ]);
    if (role === "system" || role === "you") scroll?.scrollTo(Infinity);
  };
  const currentTab = () => {
    const { id, title, createdAt, updatedAt } = props.agent.session;
    return { id, title: title === defaultTitle(createdAt) ? "New session" : title, updatedAt };
  };
  const visibleSessionTabs = () => {
    revision();
    const current = currentTab();
    const tabs = sessionTabs();
    if (!entries().length && !tabs.length) return [];
    if (!tabs.some((tab) => tab.id === current.id)) return [current, ...tabs].slice(0, 4);
    return tabs.map((tab) => (tab.id === current.id ? current : tab));
  };
  const showNotice = (message: string) => {
    setNotice(redact(message).replace(/\s+/g, " ").slice(0, 120));
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => setNotice(""), 6000);
  };
  const flush = () => {
    if (!stream) return;
    const delta = stream;
    stream = "";
    setEntries((prev) => {
      const last = prev.at(-1);
      return last?.role === "agent"
        ? [
            ...prev.slice(0, -1),
            {
              ...last,
              text: (last.text + delta).slice(-120_000),
            },
          ]
        : [
            ...prev,
            {
              id: crypto.randomUUID(),
              role: "agent",
              text: delta,
            },
          ];
    });
  };
  const receive = (e: AgentEvent) => {
    if (e.type === "text") {
      setThinking(false);
      stream += e.text;
      if (!flushTimer)
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          flush();
        }, 24);
      return;
    }
    flush();
    setRevision((n) => n + 1);
    if (e.type === "thought") {
      const thought = thoughtEntry(crypto.randomUUID(), e.text, e.durationMs);
      setEntries((previous) => {
        const answer = previous.at(-1);
        return answer?.role === "agent"
          ? [...previous.slice(0, -1), thought, answer]
          : [...previous, thought];
      });
    }
    if (e.type === "tool-call") {
      setThinking(false);
      const preview = JSON.stringify(e.input);
      append(
        "tool",
        `${e.tool}  ${preview.slice(0, 2000)}${preview.length > 2000 ? "… (full action available in permission preview)" : ""}`,
        e.id,
      );
    }
    if (e.type === "tool-result" && typeof (e.output as any)?.diff === "string") {
      const output = e.output as { path: string; diff: string };
      append("tool", `${e.tool} · ${e.durationMs.toFixed(0)}ms · ${output.path}`);
      append("diff", output.diff.slice(0, 24_000));
    } else if (e.type === "tool-result")
      append(
        "tool",
        `${e.tool} · ${e.durationMs.toFixed(0)}ms\n${typeof e.output === "string" ? e.output : JSON.stringify(e.output, null, 2)}`.slice(
          0,
          24_000,
        ),
      );
    if (e.type === "tool-error" || e.type === "error") {
      const missingKey = e.error.match(/No API key for ([^.]+)\./i);
      const message = missingKey ? `No API key for ${missingKey[1]}. Type /connect to add one.` : e.error;
      append("error", message);
      if (/mcp/i.test(e.error) && /(unauthori[sz]ed|authentication required|sign.?in|oauth)/i.test(e.error))
        showNotice("MCP authentication required · review the server configuration.");
    }
    if (e.type === "output") append("tool", `${e.tool} › ${e.text}`.slice(0, 4000));
    if (e.type === "todo") {
      props.agent.session.todos = e.items;
      setRevision((n) => n + 1);
    }
    if (e.type === "reply" && entries().at(-1)?.role === "agent")
      setEntries((previous) => [...previous, replyMetadata(e.reply)]);
    if (e.type === "status") {
      setThinking(e.text.startsWith("Step "));
      setStatus(e.text);
    }
    if (e.type === "context" && e.summary.memories.length)
      append("system", `Project memory included · ${e.summary.memories.join(", ")}`);
    if (e.type === "report")
      append(["failed", "blocked"].includes(e.report.status) ? "error" : "system", formatReport(e.report));
    if (e.type === "done") {
      dialogEpoch++;
      if (dialog()) finish("deny");
      if (e.interrupted) setQueuedPrompts([]);
      setBusy(false);
      setStatus(e.interrupted ? "Interrupted" : "Ready");
      setThinking(false);
    }
  };
  props.agent.options.emit = receive;
  const choose = async (
    title: string,
    detail: string,
    options: Dialog["options"],
    secret = false,
    shortcuts?: DialogShortcuts,
  ) => {
    const previous = dialogTail,
      epoch = dialogEpoch;
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    dialogTail = previous.then(() => turn);
    await previous;
    try {
      if (disposed || epoch !== dialogEpoch) return "deny";
      return await new Promise<string>((resolve) => {
        setQuery("");
        setSelected(
          title === "Permission required"
            ? Math.max(
                0,
                options.findIndex((o) => o.value === "deny"),
              )
            : 0,
        );
        setDetailOffset(0);
        secretValue = "";
        setSecretLength(0);
        setDialog({
          title,
          detail: redact(detail),
          options,
          resolve,
          secret,
          shortcuts,
        });
      });
    } finally {
      release();
    }
  };
  const visibleOptions = () => {
    const active = dialog();
    if (!active) return [];
    const filter = query().trim().toLowerCase();
    if (active.title === "Command palette") {
      return filterMenuCommands(filter).map((command) => ({
        name: `/${command.name}`,
        value: command.name,
        description: command.category,
      }));
    }
    return active.options.filter((option) =>
      `${option.name} ${option.value} ${option.description ?? ""}`.toLowerCase().includes(filter),
    );
  };
  const finish = (value: string) => {
    const d = dialog();
    if (
      d?.title === "Permission required" &&
      value !== "deny" &&
      (!previewComplete() || dimensions().width < 24 || dimensions().height < 8)
    )
      return;
    setDialog(undefined);
    secretValue = "";
    setSecretLength(0);
    d?.resolve(value);
  };
  props.agent.options.policy.prompt = async (action: Action) =>
    (await choose("Permission required", `${action.tool} · ${action.target}`, [
      {
        name: "Allow once",
        value: "once",
      },
      {
        name: "Always allow this action (session)",
        value: "always",
      },
      {
        name: "Deny",
        value: "deny",
      },
    ])) as Decision;
  props.agent.options.ask = async (question) => {
    const answer = await choose("Your input", question, []);
    if (answer === "deny") throw new Error("User cancelled the question.");
    return answer;
  };
  const applySettings = (next: Settings) => {
    const previousTheme = settings().theme;
    const clean = sanitizeSettings(next);
    setSettings(clean);
    if (clean.theme !== previousTheme) {
      const previous = syntax();
      setSyntax(makeSyntax(clean.theme));
      try {
        previous.destroy();
      } catch {
        /* The renderer may already have released the old style. */
      }
    }
    setRevision((n) => n + 1);
  };
  const persistSettings = async (next: Settings) => {
    const clean = props.settingsStore ? await props.settingsStore.save(next) : sanitizeSettings(next);
    applySettings(clean);
    return clean;
  };
  const toggleGroup = (id: string) =>
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleCompaction = (id: string) =>
    setExpandedCompactions((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleThought = (id: string) =>
    setExpandedThoughts((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const viewEntries = () => {
    revision();
    const list = entries();
    return settings().groupTools && !search()
      ? groupEntries(list, {
          verbosity: settings().verbosity,
          expanded: expandedGroups(),
        })
      : list;
  };
  const groupIds = () => {
    revision();
    if (!settings().groupTools) return [];
    return groupEntries(entries(), {
      verbosity: settings().verbosity,
      expanded: new Set<string>(),
    })
      .filter((entry) => entry.role === "tool-group")
      .map((entry) => entry.id);
  };
  const jumpToEntry = (id: string) => {
    const run = () => {
      if (disposed || (search() && search()?.ids[search()!.index] !== id)) return;
      try {
        scroll?.scrollChildIntoView(id, {
          align: "start",
          inset: 1,
        });
      } catch {
        /* Entry may be outside the current view. */
      }
    };
    queueMicrotask(run);
    setTimeout(run, 0);
  };
  const startFind = (arg: string) => {
    const query = arg.trim();
    if (!query) {
      setSearch(undefined);
      setStatus("Search cleared");
      return;
    }
    const matches = searchEntries(entries(), query);
    if (!matches.length) {
      setSearch(undefined);
      setStatus(`Find 0/0 · ${query}`);
      append("system", `No transcript matches for "${query}".`);
      return;
    }
    setSearch({
      query,
      ids: matches.map((entry) => entry.id),
      index: 0,
    });
    setStatus(`Find 1/${matches.length} · ${query}`);
    jumpToEntry(matches[0]!.id);
  };
  const cycleFind = (delta: number) => {
    const active = search();
    if (!active) return;
    const index = (active.index + delta + active.ids.length) % active.ids.length;
    setSearch({
      ...active,
      index,
    });
    setStatus(`Find ${index + 1}/${active.ids.length} · ${active.query}`);
    jumpToEntry(active.ids[index]!);
  };
  const openSettings = async () => {
    const current = settings();
    const choice = await choose(
      "Settings",
      "Local interface preferences are stored in your user settings file.",
      [
        {
          name: `Theme · ${current.theme}`,
          value: "theme",
          description: "cycle midnight / paper / contrast",
        },
        {
          name: `Sidebar · ${current.sidebar ? "shown" : "hidden"}`,
          value: "sidebar",
        },
        {
          name: `Tool grouping · ${current.groupTools ? "on" : "off"}`,
          value: "groupTools",
        },
        {
          name: `Verbosity · ${current.verbosity}`,
          value: "verbosity",
          description: "cycle quiet / normal / verbose",
        },
        {
          name: `Diff wrap · ${current.diffWrap ? "on" : "off"}`,
          value: "diffWrap",
        },
      ],
    );
    if (choice === "deny") return;
    const next = {
      ...current,
    };
    let summary = "";
    if (choice === "theme") {
      next.theme = themes[(themes.indexOf(current.theme) + 1) % themes.length]!;
      summary = `theme = ${next.theme}`;
    } else if (choice === "sidebar") {
      next.sidebar = !current.sidebar;
      summary = `sidebar = ${next.sidebar ? "shown" : "hidden"}`;
    } else if (choice === "groupTools") {
      next.groupTools = !current.groupTools;
      summary = `tool grouping = ${next.groupTools ? "on" : "off"}`;
    } else if (choice === "verbosity") {
      const order: Verbosity[] = ["quiet", "normal", "verbose"];
      next.verbosity = order[(order.indexOf(current.verbosity) + 1) % order.length]!;
      summary = `verbosity = ${next.verbosity}`;
    } else if (choice === "diffWrap") {
      next.diffWrap = !current.diffWrap;
      summary = `diff wrap = ${next.diffWrap ? "on" : "off"}`;
    }
    try {
      await persistSettings(next);
      append("system", `Settings updated: ${summary}.`);
      setStatus(`Settings · ${summary}`);
    } catch (error) {
      append("error", errorMessage(error));
    }
  };
  const openTimeline = async () => {
    const users = timelineEntries(entries());
    if (!users.length) {
      append("system", "No user messages in this transcript.");
      return;
    }
    const id = await choose(
      "Jump to message",
      "Choose a user message to bring into view.",
      users.map((entry, index) => ({
        name: `${index + 1}. ${entry.text.replace(/\s+/g, " ").slice(0, 90)}`,
        value: entry.id,
      })),
    );
    if (id === "deny") return;
    jumpToEntry(id);
    setStatus("Jumped to message");
  };
  const copyLatest = () => {
    const answer = [...entries()].reverse().find((entry) => entry.role === "agent" && entry.text.trim());
    if (!answer) {
      setStatus("Nothing to copy");
      return;
    }
    try {
      const copied = renderer.copyToClipboardOSC52(answer.text);
      setStatus(copied ? "Copied latest assistant answer" : "Clipboard transport unavailable");
    } catch {
      setStatus("Clipboard unavailable");
    }
  };
  const favoriteCurrent = async (arg: string) => {
    const selection = props.agent.session.selection;
    const key =
      arg.trim() ||
      (selection?.model
        ? `${selection.provider}/${selection.model}`
        : props.modelLabel.includes("/")
          ? props.modelLabel
          : "");
    if (!key.includes("/")) {
      append("error", "Select a model before favoriting it.");
      return;
    }
    try {
      const clean = await persistSettings(toggleFavoriteModel(settings(), key));
      const on = clean.favoriteModels.includes(key);
      append("system", `${on ? "Favorited" : "Removed favorite"}: ${key}.`);
    } catch (error) {
      append("error", errorMessage(error));
    }
  };
  const updateDraft = () => {
    const text = composer?.plainText ?? "";
    if (text !== draft()) setCommandMenuDismissed(false);
    setDraft(text);
    const version = ++draftVersion;
    const slash = text.match(/^\/([a-z-]*)$/i);
    if (slash) {
      setSuggestionIndex(0);
      setSuggestions(filterMenuCommands(text).map((command) => `/${command.name}`));
      return;
    }
    const mention = text.match(/(?:^|\s)@([^\s]*)$/);
    if (!mention) {
      setSuggestions([]);
      return;
    }
    setSuggestionIndex(0);
    void props.agent.workspace
      .files()
      .then((files) => {
        if (!disposed && version === draftVersion)
          setSuggestions(
            files
              .filter((file) => file.toLowerCase().startsWith((mention[1] ?? "").toLowerCase()))
              .slice(0, 5),
          );
      })
      .catch(() => setSuggestions([]));
  };
  const complete = async () => {
    const text = composer.plainText,
      mention = text.match(/(?:^|\s)@([^\s]*)$/);
    if (mention) {
      const file =
        suggestions()[suggestionIndex()] ??
        (await props.agent.workspace.files()).find((file) =>
          file.toLowerCase().startsWith((mention[1] ?? "").toLowerCase()),
        );
      if (file && !disposed && composer.plainText === text)
        composer.setText(
          text.slice(0, text.length - (mention[1] ?? "").length) +
            (/\s/.test(file) ? JSON.stringify(file) : file),
        );
    } else if (text.startsWith("/") && suggestions()[suggestionIndex()])
      composer.setText(`${suggestions()[suggestionIndex()]} `);
    updateDraft();
  };
  const runPrompt = async (input: string) => {
    append("you", redact(input));
    setThinking(true);
    setStatus("Thinking");
    setBusy(true);
    try {
      await props.agent.run(input);
    } catch {
      /* Agent emits its own error. */
    } finally {
      flush();
      setThinking(false);
      setBusy(false);
      setStatus("Ready");
      setRevision((n) => n + 1);
    }
  };
  const drainQueuedPrompts = async () => {
    if (drainingQueue || busy() || disposed) return;
    drainingQueue = true;
    try {
      while (!disposed && !busy() && queuedPrompts().length) {
        const [next, ...remaining] = queuedPrompts();
        if (!next) break;
        setQueuedPrompts(remaining);
        setStatus(`Running queued prompt (${remaining.length + 1} remaining)…`);
        await runPrompt(next);
      }
    } finally {
      drainingQueue = false;
    }
  };
  const send = async (control?: string, closing = false) => {
    let rawInput = control ?? composer.plainText.trim();
    if (
      !control &&
      slashOpen() &&
      (suggestionIndex() > 0 || !resolveCommand(rawInput.slice(1))) &&
      suggestions()[suggestionIndex()]
    )
      rawInput = suggestions()[suggestionIndex()]!;
    if (!rawInput) return;
    const input = expandPastePlaceholders(rawInput, pasteAttachments);
    if (dialog()?.title === "Your input") {
      finish(input);
      composer.clear();
      setDraft("");
      return;
    }
    if (busy() && !dialog()) {
      if (input.startsWith("/")) {
        setStatus("Slash commands cannot be queued; wait for the current action.");
        return;
      }
      if (queuedPrompts().length >= 10) {
        setStatus("Prompt queue full (10); clear it or wait for the current task.");
        return;
      }
      const queuedChars = queuedPrompts().reduce((total, prompt) => total + prompt.length, 0);
      if (input.length > 100_000 || queuedChars + input.length > 100_000) {
        setStatus("Prompt queue full (100,000 characters); clear it or wait for the current task.");
        return;
      }
      history.add(rawInput);
      setQueuedPrompts((previous) => [...previous, input]);
      composer.clear();
      setDraft("");
      setSuggestions([]);
      setSuggestionIndex(0);
      setStatus(`Queued prompt ${queuedPrompts().length}`);
      return;
    }
    if (busy() || dialog()) return;
    if (!control) history.add(rawInput);
    composer.clear();
    setDraft("");
    setSuggestions([]);
    setSuggestionIndex(0);
    if (input.startsWith("/")) {
      const [commandName, ...rest] = input.slice(1).split(/\s+/);
      const arg = rest.join(" ");
      const definition = resolveCommand(commandName ?? "");
      if (!definition) {
        const closest = closestMenuCommand(commandName ?? "");
        append(
          "error",
          `Unknown command: /${commandName}${closest ? `. Did you mean /${closest.name}?` : "."}`,
        );
        return;
      }
      const command = commandName ?? definition.name;
      if (command === "plan" || command === "build") {
        props.agent.options.policy.mode = command;
        setBusy(true);
        try {
          await props.onModeChange?.();
        } catch (error) {
          append("error", errorMessage(error));
        } finally {
          setBusy(false);
        }
        setRevision((n) => n + 1);
        append("system", `Switched to ${command} mode.`);
        await drainQueuedPrompts();
        return;
      }
      if (command === "exit") {
        props.onExit?.();
        return;
      }
      if (command === "help") {
        append("system", menuCommandHelp());
        return;
      }
      if (command === "find") {
        startFind(arg);
        return;
      }
      if (command === "timeline") {
        await openTimeline();
        return;
      }
      if (command === "copy") {
        copyLatest();
        return;
      }
      if (command === "top") {
        scroll?.scrollTo(0);
        return;
      }
      if (command === "bottom") {
        scroll?.scrollTo(Infinity);
        return;
      }
      if (command === "clear") {
        setEntries([]);
        setSearch(undefined);
        return;
      }
      if (command === "settings") {
        await openSettings();
        return;
      }
      if (command === "favorite") {
        await favoriteCurrent(arg);
        return;
      }
      if (command === "stash") {
        const prompt = arg.trim();
        const previous = stashedPrompts();
        if (!prompt) {
          if (!previous.length) {
            append("system", "No stashed prompts.");
            return;
          }
          const restored = await choose(
            "Stashed prompts",
            "Choose a prompt to restore to the composer.",
            previous
              .map((item, index) => ({
                name: `${index + 1}. ${redact(item).replace(/\s+/g, " ").slice(0, 100)}`,
                value: String(index),
              }))
              .reverse(),
          );
          if (restored !== "deny") {
            const index = Number(restored);
            composer.setText(previous[index] ?? "");
            setStashedPrompts(previous.filter((_, itemIndex) => itemIndex !== index));
            composer.gotoBufferEnd();
            updateDraft();
            setStatus("Restored stashed prompt");
          }
          return;
        }
        const totalChars = previous.reduce((total, item) => total + item.length, 0);
        if (previous.length >= 20 || totalChars + prompt.length > 100_000) {
          append("error", "Prompt stash is full (20 prompts or 100,000 characters).");
        } else {
          setStashedPrompts([...previous, prompt]);
          setStatus(`Stashed prompt ${previous.length + 1}`);
        }
        return;
      }
      if (command === "stashes") {
        const prompts = stashedPrompts();
        append(
          "system",
          prompts.length
            ? `STASHED PROMPTS\n${prompts.map((prompt, index) => `${index + 1}. ${redact(prompt).replace(/\s+/g, " ").slice(0, 100)}`).join("\n")}`
            : "No stashed prompts.",
        );
        return;
      }
      if (command === "pop" || command === "unstash") {
        const prompts = stashedPrompts();
        const prompt = prompts.at(-1);
        if (!prompt) {
          setStatus("No stashed prompts");
          return;
        }
        setStashedPrompts(prompts.slice(0, -1));
        composer.setText(prompt);
        composer.gotoBufferEnd();
        updateDraft();
        setStatus("Restored newest stashed prompt");
        return;
      }
      if (command === "usage") {
        const text = usageText();
        append("system", `USAGE\n${text}`);
        return;
      }
      let dispatchCommand = command;
      let dispatchArg = arg;
      if (command === "sessions" && !arg) {
        const action = await choose("Sessions", "Browse, search or delete saved sessions.", [
          {
            name: "List and resume",
            value: "resume",
          },
          {
            name: "Search sessions",
            value: "search",
          },
          {
            name: "Delete a session",
            value: "delete",
          },
        ]);
        if (action === "deny") return;
        if (action === "search") {
          const query = (
            await props.agent.options.ask?.("Search saved sessions by title or content.")
          )?.trim();
          if (!query) return;
          dispatchCommand = "search";
          dispatchArg = query;
        } else if (action === "delete") {
          const sessions = (await props.loadSessions?.()) ?? [];
          if (!sessions.length) {
            append("system", "No saved sessions in this project.");
            return;
          }
          const id = await choose(
            "Delete a session",
            "Choose the saved session to delete.",
            sessions.map((session) => ({
              name: `${session.title} · ${session.updatedAt.slice(0, 10)}`,
              value: session.id,
              description: session.id,
            })),
          );
          if (id === "deny") return;
          dispatchCommand = "delete-session";
          dispatchArg = id;
        }
      } else if (command === "checkpoints" && arg.trim()) {
        dispatchCommand = "checkpoint";
      } else if (command === "checkpoints" || command === "checkpoint") {
        if (command === "checkpoint") {
          dispatchCommand = "checkpoint";
        } else {
          const checkpoints = props.agent.session.checkpoints ?? [];
          if (!checkpoints.length) {
            append("system", "No checkpoints yet.");
            return;
          }
          const id = await choose(
            "Restore checkpoint",
            "Choose a checkpoint to restore.",
            checkpoints.map((point) => ({
              name: point.label,
              value: point.id,
            })),
          );
          if (id === "deny") return;
          const confirm = await choose(
            "Restore checkpoint?",
            "Restoring rewrites files to the selected checkpoint.",
            [
              {
                name: "Restore checkpoint",
                value: "restore",
              },
              {
                name: "Cancel",
                value: "deny",
              },
            ],
          );
          if (confirm !== "restore") return;
          dispatchCommand = "undo";
          dispatchArg = id;
        }
      } else if (command === "undo" || command === "redo") {
        const confirm = await choose(
          command === "undo" ? "Restore checkpoint?" : "Reapply changes?",
          command === "undo"
            ? "Restoring rewrites files to the selected checkpoint."
            : "Reapply the most recently undone changes.",
          [
            {
              name: command === "undo" ? "Restore checkpoint" : "Reapply changes",
              value: "restore",
            },
            {
              name: "Cancel",
              value: "deny",
            },
          ],
        );
        if (confirm !== "restore") return;
      }
      setBusy(true);
      commandController = new AbortController();
      setStatus(`Opening /${dispatchCommand}…`);
      const previous = visibleSessionTabs();
      const previousId = props.agent.session.id;
      const keepPrevious =
        !closing && dispatchCommand !== "delete-session" && props.agent.session.messages.length > 0;
      try {
        const actions: UiActions = {
          choose: (title, detail, options, shortcuts) => {
            let ctrlF = shortcuts?.ctrlF;
            let ctrlR = shortcuts?.ctrlR;
            if (["models", "model"].includes(dispatchCommand) && title === "Choose model") {
              const provider = detail.split(" · ")[0]?.trim() ?? "";
              ctrlF ??= async (selectedModel) => {
                if (!selectedModel || !provider) return;
                const key = `${provider}/${selectedModel}`;
                const next = await persistSettings(toggleFavoriteModel(settings(), key));
                return options.map((option) => {
                  const favorite = next.favoriteModels.includes(`${provider}/${option.value}`);
                  const name = option.name.replace(/^★\s*/, "");
                  return {
                    ...option,
                    name: `${favorite ? "★ " : ""}${name}`,
                  };
                });
              };
            }
            if (["models", "model"].includes(dispatchCommand) && !ctrlR) {
              ctrlR = async () => {
                const result = await props.onCommand?.("refresh", "", actions);
                if (result) append("system", `${result} Reopen /models to load refreshed options.`);
                return options;
              };
            }
            return choose(title, detail, options, false, {
              ctrlF,
              ctrlR,
            });
          },
          refresh: () => {
            setEntries(transcript());
            setExpandedGroups(new Set<string>());
            setSearch(undefined);
            const current = currentTab();
            if (current.id !== previousId) {
              const tabs = previous.filter((tab) => tab.id !== previousId || keepPrevious);
              setSessionTabs(
                tabs.some((tab) => tab.id === current.id) || (!tabs.length && !entries().length)
                  ? tabs
                  : [current, ...tabs].slice(0, 4),
              );
              setExpandedThoughts(new Set<string>());
            }
            setRevision((n) => n + 1);
          },
          secret: async (title, detail) => {
            const value = await choose(title, detail, [], true);
            return value === "deny" ? undefined : value;
          },
          notice: (text) => {
            append("system", redact(text));
            showNotice(text);
          },
          signal: commandController.signal,
        };
        const result = await props.onCommand?.(dispatchCommand, dispatchArg, actions);
        if (result) append("system", result);
        else if (!props.onCommand) append("error", `Unknown command: /${dispatchCommand}`);
        if (props.settingsStore && ["connect", "disconnect", "model", "models"].includes(dispatchCommand))
          applySettings(await props.settingsStore.load());
        if (dispatchCommand === "connect" && result?.startsWith("Credential saved securely"))
          setProviderConnected(true);
        if (dispatchCommand === "disconnect" && result?.startsWith("Removed the saved credential"))
          setProviderConnected(false);
        if (["models", "model"].includes(dispatchCommand) && result?.startsWith("Selected "))
          setProviderConnected(true);
        setRevision((n) => n + 1);
      } catch (e) {
        append("error", errorMessage(e));
      } finally {
        commandController = undefined;
        setBusy(false);
        setStatus("Ready");
        await drainQueuedPrompts();
      }
      return;
    }
    await runPrompt(input);
    await drainQueuedPrompts();
  };
  const beginConnect = () => {
    if (busy()) return;
    composer.setText("/connect");
    void send();
  };
  const openPalette = async () => {
    const choice = await choose("Command palette", "Choose an action", []);
    if (choice !== "deny") {
      composer.setText(`/${choice}`);
      await send();
    }
  };
  usePaste((event) => {
    if (dialog()?.secret) {
      event.preventDefault();
      event.stopPropagation();
      secretValue = (secretValue + new TextDecoder().decode(event.bytes).replace(/[\r\n\0]/g, "")).slice(
        0,
        8192,
      );
      setSecretLength(secretValue.length);
      return;
    }
    if (dialog() && dialog()?.title !== "Your input") return;
    const text = new TextDecoder().decode(event.bytes);
    if (!shouldAttachPaste(text)) return;
    event.preventDefault();
    event.stopPropagation();
    const id = ++pasteCounter;
    pasteAttachments.set(id, text);
    while (pasteAttachments.size > 50) {
      const oldest = pasteAttachments.keys().next().value;
      if (oldest === undefined) break;
      pasteAttachments.delete(oldest);
    }
    composer?.insertText(makePastePlaceholder(id, text));
    updateDraft();
  });
  useKeyboard((key) => {
    if (dialog()?.secret) {
      key.preventDefault();
      key.stopPropagation();
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        commandController?.abort();
        finish("deny");
        return;
      }
      if (key.name === "return") {
        const value = secretValue.trim();
        if (value) {
          registerSecret(value);
          finish(value);
        }
        return;
      }
      if (key.name === "backspace" || key.name === "delete") secretValue = secretValue.slice(0, -1);
      else if (!key.ctrl && !key.meta && !key.sequence.startsWith("\u001b") && key.sequence >= " ")
        secretValue = (secretValue + key.sequence).slice(0, 8192);
      setSecretLength(secretValue.length);
      return;
    }
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      const selection = renderer.getSelection();
      const selectedText = selection?.getSelectedText();
      if (selectedText) {
        try {
          if (renderer.copyToClipboardOSC52(selectedText)) {
            renderer.clearSelection();
            setStatus("Copied selection");
          } else {
            setStatus("Clipboard transport unavailable");
          }
        } catch {
          setStatus("Clipboard unavailable");
        }
        return;
      }
      if (busy()) {
        commandController?.abort();
        props.agent.abort();
        finish("deny");
      } else {
        props.onExit?.();
      }
      return;
    }
    if (key.name === "escape" || key.sequence === "\u001b") {
      if (slashOpen()) {
        key.preventDefault();
        setCommandMenuDismissed(true);
        setSuggestions([]);
        return;
      }
      key.preventDefault();
      props.agent.abort();
      commandController?.abort();
      if (dialog()) finish("deny");
      return;
    }
    if (dialog() && dialog()?.title !== "Your input") {
      if (key.ctrl && key.name === "f" && dialog()?.shortcuts?.ctrlF) {
        key.preventDefault();
        const selectedValue = visibleOptions()[selected()]?.value;
        void dialog()!.shortcuts!.ctrlF!(selectedValue)
          .then((options) => {
            if (options)
              setDialog((current) =>
                current
                  ? {
                      ...current,
                      options,
                    }
                  : current,
              );
          })
          .catch((error) => append("error", errorMessage(error)));
        return;
      }
      if (key.ctrl && key.name === "r" && dialog()?.shortcuts?.ctrlR) {
        key.preventDefault();
        void dialog()!.shortcuts!.ctrlR!()
          .then((options) => {
            if (options) {
              setDialog((current) =>
                current
                  ? {
                      ...current,
                      options,
                    }
                  : current,
              );
              setSelected(0);
            }
          })
          .catch((error) => append("error", errorMessage(error)));
        return;
      }
      if (key.name === "pageup" || key.name === "pagedown") {
        key.preventDefault();
        if (searchable()) {
          setSelected((n) =>
            Math.max(
              0,
              Math.min(visibleOptions().length - 1, n + (key.name === "pageup" ? -1 : 1) * optionHeight()),
            ),
          );
          return;
        }
        setDetailOffset((n) =>
          Math.max(
            0,
            Math.min(
              Math.max(0, detailLines().length - detailPageSize()),
              n + (key.name === "pageup" ? -1 : 1) * detailPageSize(),
            ),
          ),
        );
        return;
      }
      if (searchable() && (key.name === "home" || key.name === "end")) {
        key.preventDefault();
        setSelected(key.name === "home" ? 0 : Math.max(0, visibleOptions().length - 1));
        return;
      }
      if (key.name === "up" || key.name === "down") {
        key.preventDefault();
        setSelected((n) =>
          Math.max(0, Math.min(visibleOptions().length - 1, n + (key.name === "up" ? -1 : 1))),
        );
        return;
      }
      if (key.name === "return") {
        key.preventDefault();
        const option = visibleOptions()[selected()];
        if (option) finish(option.value);
        return;
      }
      if (!searchable() && /^[1-9]$/.test(key.name)) {
        const option = visibleOptions()[Number(key.name) - 1];
        if (option) {
          key.preventDefault();
          finish(option.value);
        }
        return;
      }
    }
    if (slashOpen() && ["home", "end", "pageup", "pagedown"].includes(key.name)) {
      key.preventDefault();
      const last = suggestions().length - 1;
      setSuggestionIndex((n) =>
        key.name === "home"
          ? 0
          : key.name === "end"
            ? last
            : Math.max(0, Math.min(last, n + (key.name === "pageup" ? -1 : 1) * menuHeight())),
      );
      return;
    }
    if (key.name === "tab" && !dialog()) {
      key.preventDefault();
      void complete().catch((error) => {
        if (!disposed) append("error", errorMessage(error));
      });
      return;
    }
    if (
      (slashOpen() || (!dialog() && suggestions().length > 0)) &&
      (key.name === "up" || key.name === "down")
    ) {
      key.preventDefault();
      setSuggestionIndex((n) =>
        Math.max(0, Math.min(suggestions().length - 1, n + (key.name === "up" ? -1 : 1))),
      );
      return;
    }
    if (!dialog() && composer.plainText.length === 0 && (key.name === "home" || key.name === "end")) {
      key.preventDefault();
      scroll?.scrollTo(key.name === "home" ? 0 : Infinity);
      return;
    }
    if (
      !dialog() &&
      suggestions().length === 0 &&
      !key.ctrl &&
      !key.meta &&
      (key.name === "up" || key.name === "down")
    ) {
      if (key.name === "up" && composer.logicalCursor.row === 0) {
        const value = history.previous(composer.plainText);
        if (value !== undefined) {
          key.preventDefault();
          composer.setText(value);
          composer.gotoBufferEnd();
          updateDraft();
          return;
        }
      }
      if (key.name === "down" && composer.logicalCursor.row === composer.lineCount - 1) {
        const value = history.next();
        if (value !== undefined) {
          key.preventDefault();
          composer.setText(value);
          composer.gotoBufferEnd();
          updateDraft();
          return;
        }
      }
    }
    if (key.ctrl && key.name === "f") {
      key.preventDefault();
      if (!dialog()) {
        composer.setText("/find ");
        composer.gotoBufferEnd();
        updateDraft();
      }
      return;
    }
    if ((key.ctrl || key.meta) && key.name === "g") {
      key.preventDefault();
      cycleFind(key.ctrl && !key.meta ? 1 : -1);
      return;
    }
    if (key.ctrl && key.name === "e") {
      key.preventDefault();
      const last = groupIds().at(-1);
      if (last) toggleGroup(last);
      return;
    }
    if (key.ctrl && key.meta && key.name.toLowerCase() === "q") {
      key.preventDefault();
      if (queuedPrompts().length) {
        setQueuedPrompts([]);
        setStatus("Queued prompts cleared");
      }
      return;
    }
    if (key.ctrl && key.name === "p") {
      key.preventDefault();
      if (!dialog() && !busy()) void openPalette();
    }
    if (key.ctrl && key.name === "l") {
      key.preventDefault();
      setEntries([]);
      setSearch(undefined);
    }
    if (key.name === "pageup") {
      key.preventDefault();
      scroll?.scrollBy(-Math.max(3, dimensions().height - 10));
    }
    if (key.name === "pagedown") {
      key.preventDefault();
      scroll?.scrollBy(Math.max(3, dimensions().height - 10));
    }
  });
  const usage = () => {
    revision();
    return props.agent.session.usage;
  };
  const mode = () => {
    revision();
    return props.agent.options.policy.mode.toUpperCase();
  };
  const todos = () => {
    revision();
    return props.agent.session.todos;
  };
  const files = () => {
    revision();
    return [...new Set(props.agent.workspace.changes.map((x) => x.path))];
  };
  const sidebarVisible = () => settings().sidebar && dimensions().width >= 95 && entries().length > 0;
  const mcp = () => {
    revision();
    return props.mcpStatus?.() ?? [];
  };
  const latest = () => {
    revision();
    const session = props.agent.session;
    const step = session.replies?.at(-1);
    return step && session.messages[step.messageIndex]?.role === "assistant" ? step : undefined;
  };
  const usageText = () =>
    formatUsage(
      usage(),
      estimateTokens(props.agent.session.messages),
      latest()?.contextLimit,
      Boolean(props.agent.options.prices),
      latest(),
    );
  const sidebarWidth = () => Math.min(34, Math.max(29, Math.floor(dimensions().width * 0.28)));
  const projectPath = () => {
    const width = sidebarWidth() - 4;
    const rows: string[] = [];
    let line = "";
    for (const part of props.agent.workspace.root.split(/(?<=[/\\])/)) {
      if (line && Bun.stringWidth(line + part) > width) {
        rows.push(line);
        line = "";
      }
      line += part;
    }
    rows.push(line);
    return rows.length > 3 ? ["…", ...rows.slice(-2)].join("\n") : rows.join("\n");
  };
  const mainWidth = () => dimensions().width - 2 - (sidebarVisible() ? sidebarWidth() + 1 : 0);
  const compactUsage = () => {
    const parts = contextLines(latest());
    if (!parts.length && (usage().inputTokens || usage().outputTokens))
      parts.push(`${(usage().inputTokens + usage().outputTokens).toLocaleString()} session tokens`);
    parts.push(
      busy()
        ? `${settings().animations ? spinner[frame()] : "●"} Processing · Esc interrupt`
        : "ctrl+p commands",
    );
    while (parts.length > 1 && Bun.stringWidth(parts.join(" · ")) > mainWidth() - 2) parts.shift();
    return parts.join(" · ");
  };
  const footerPath = () => {
    if (sidebarVisible()) return "";
    const path = `${basename(props.agent.workspace.root)}${props.branch ? ` · ${props.branch}` : ""}`;
    return path.slice(0, Math.max(0, mainWidth() - Bun.stringWidth(compactUsage()) - 4));
  };
  const activeModel = () => {
    revision();
    const current = props.currentSelection?.();
    const selection = current ?? props.agent.session.selection;
    if (
      current
        ? !current.model && !current.baseURL && !props.hasCredential?.(current.provider)
        : !providerConnected()
    )
      return "No model · /connect";
    const configured = props.modelLabel.split("/").slice(1).join("/");
    const model = selection ? selection.model : configured === "select a model" ? "" : configured;
    if (model) return `${selection?.provider ?? props.modelLabel.split("/")[0]}/${model}`;
    return current && props.hasCredential?.(current.provider)
      ? `${current.provider} · saved · /models`
      : "No model · /models";
  };
  const composerWidth = () => (entries().length === 0 ? Math.min(80, dimensions().width - 6) : "100%");
  const composerLeft = () =>
    entries().length === 0
      ? Math.max(1, Math.floor((dimensions().width - Math.min(80, dimensions().width - 6)) / 2))
      : 0;
  const menuHeight = () => Math.max(1, Math.min(9, Math.floor(dimensions().height / 2) - 4));
  const windowStart = (index: number, height: number, total: number) =>
    Math.min(Math.max(0, index - Math.floor(height / 2)), Math.max(0, total - height));
  const commandMenuRows = () => {
    const start = windowStart(suggestionIndex(), menuHeight(), suggestions().length);
    return suggestions()
      .slice(start, start + menuHeight())
      .map((value, offset) => ({
        command: MENU_COMMANDS.find((command) => `/${command.name}` === value)!,
        value,
        index: start + offset,
      }));
  };
  const searchable = () =>
    (dialog()?.options.length ?? 0) > 9 ||
    ["Connect provider", "Remove provider credential", "Command palette"].includes(dialog()?.title ?? "");
  const optionHeight = () =>
    Math.max(1, Math.min(12, dimensions().height - 8 - Math.min(detailPageSize(), detailLines().length)));
  const optionStart = () => windowStart(selected(), optionHeight(), visibleOptions().length);
  const homeComposerTop = () => Math.max(1, Math.floor(dimensions().height / 2) - 1);
  const runControlCommand = (command: string) => {
    if (busy() || dialog() || !composer) return;
    void send(command);
  };
  const selectSessionTab = (id: string) => {
    if (id !== props.agent.session.id) runControlCommand(`/sessions ${id}`);
  };
  const closeSessionTab = (id: string) => {
    if (busy() || dialog()) return;
    const tabs = visibleSessionTabs();
    if (id !== props.agent.session.id) {
      setSessionTabs(tabs.filter((tab) => tab.id !== id));
      return;
    }
    const index = tabs.findIndex((tab) => tab.id === id);
    const next = tabs[index + 1] ?? tabs[index - 1];
    void send(next ? `/sessions ${next.id}` : "/new", true);
  };
  return (
    <box width="100%" height="100%" backgroundColor={c.bg} flexDirection="column" paddingX={1}>
      <Show when={visibleSessionTabs().length > 0}>
        <box height={1} flexShrink={0} alignItems="center" flexDirection="row" gap={1} paddingX={1}>
          <For each={visibleSessionTabs()}>
            {(tab) => (
              <box
                flexDirection="row"
                gap={1}
                backgroundColor={tab.id === props.agent.session.id ? c.panel : undefined}
              >
                <text
                  fg={tab.id === props.agent.session.id ? c.text : c.muted}
                  onMouseDown={() => selectSessionTab(tab.id)}
                >
                  {tab.title
                    .replace(/\s+/g, " ")
                    .slice(
                      0,
                      Math.max(
                        2,
                        Math.min(18, Math.floor((dimensions().width - 19) / visibleSessionTabs().length) - 3),
                      ),
                    )}
                </text>
                <text fg={c.muted} onMouseDown={() => closeSessionTab(tab.id)}>
                  ×
                </text>
              </box>
            )}
          </For>
          <text fg={c.accent} onMouseDown={() => runControlCommand("/new")}>
            +
          </text>
          <box flexGrow={1} />
          <text fg={status() === "Ready" ? c.muted : c.warm}>
            {`${busy() ? "●" : "○"} ${status()}`.slice(
              0,
              Math.min(56, Math.max(12, dimensions().width - 35)),
            )}
          </text>
        </box>
      </Show>
      <box flexDirection="row" flexGrow={1} minHeight={0} gap={1}>
        <box flexDirection="column" flexGrow={1} minWidth={0} minHeight={0}>
          <scrollbox
            ref={scroll}
            flexGrow={1}
            minWidth={0}
            scrollX={false}
            scrollY
            stickyScroll
            stickyStart="bottom"
            scrollbarOptions={{ visible: false }}
            horizontalScrollbarOptions={{ visible: false }}
            verticalScrollbarOptions={{ visible: false }}
          >
            <For each={viewEntries()}>
              {(entry) => {
                const matched = () => search()?.ids.includes(entry.id) ?? false;
                const currentMatch = () => search()?.ids[search()!.index] === entry.id;
                const plainSystem = entry.role === "system" && !entry.text.includes("\n");
                const folded = () =>
                  entry.role === "compaction" && !expandedCompactions().has(entry.id) && !search();
                const compact = plainSystem || entry.role === "meta" || entry.role === "thought";
                const message = entry.role === "agent" || entry.role === "you";
                const highlight = () => matched() && entry.role !== "system";
                return (
                  <box
                    id={entry.id}
                    flexDirection="column"
                    marginTop={compact ? 0 : 1}
                    marginBottom={compact || entry.role === "agent" ? 0 : 1}
                    paddingX={plainSystem ? 0 : 2}
                    paddingY={entry.role === "you" ? 1 : 0}
                    backgroundColor={entry.role === "you" || highlight() ? c.panel : undefined}
                    border={entry.role === "error" || entry.role === "you" || highlight() ? ["left"] : false}
                    borderColor={
                      entry.role === "error"
                        ? c.error
                        : currentMatch()
                          ? c.warm
                          : entry.role === "you" || highlight()
                            ? c.accent
                            : undefined
                    }
                    onMouseDown={(event) => {
                      // Keep keyboard input in the composer when interacting with the scrollbox.
                      event.preventDefault();
                      if (entry.role === "tool-group") toggleGroup(entry.id);
                      else if (entry.role === "compaction") toggleCompaction(entry.id);
                    }}
                  >
                    <Show when={entry.role === "meta"}>
                      <text fg={c.muted}>{entry.text}</text>
                    </Show>
                    <Show when={entry.role === "thought"}>
                      <text fg={c.muted} onMouseDown={() => toggleThought(entry.id)}>
                        {expandedThoughts().has(entry.id) ? entry.text.replace("+", "−") : entry.text}
                      </text>
                      <Show when={expandedThoughts().has(entry.id)}>
                        <text fg={c.muted} wrapMode="word">
                          {entry.detail}
                        </text>
                      </Show>
                    </Show>
                    <Show when={plainSystem}>
                      <text fg={c.muted} height={1}>
                        {entry.text.replace(/\s+/g, " ").slice(0, Math.max(1, dimensions().width - 6))}
                      </text>
                    </Show>
                    <Show when={message}>
                      <markdown content={entry.text} syntaxStyle={syntax()} />
                    </Show>
                    <Show when={!compact && !message}>
                      <text
                        fg={entry.role === "error" ? c.error : entry.role === "system" ? c.muted : c.warm}
                      >
                        <b>{entry.role === "tool-group" ? "TOOLS" : entry.role.toUpperCase()}</b>
                      </text>
                      <Show
                        when={!folded()}
                        fallback={
                          <text
                            fg={c.muted}
                            wrapMode="word"
                          >{`▸ ${entry.text.split("\n").length} lines folded · click to expand.`}</text>
                        }
                      >
                        <Show
                          when={entry.role === "diff"}
                          fallback={
                            <text
                              fg={entry.role === "error" ? c.error : c.muted}
                              wrapMode="word"
                              onMouseDown={
                                entry.role === "error" && /No API key for /.test(entry.text)
                                  ? beginConnect
                                  : undefined
                              }
                            >
                              {entry.role === "tool-group" ? `▸ ${entry.text}` : entry.text}
                            </text>
                          }
                        >
                          <diff
                            diff={entry.text}
                            view="unified"
                            syntaxStyle={syntax()}
                            showLineNumbers
                            addedBg="#173429"
                            removedBg="#3b2429"
                            addedSignColor={c.accent}
                            removedSignColor={c.error}
                            wrapMode={settings().diffWrap ? "word" : "none"}
                          />
                        </Show>
                      </Show>
                    </Show>
                  </box>
                );
              }}
            </For>
            <Show when={thinking()}>
              <text fg={c.warm} marginTop={1} paddingLeft={2}>
                Thinking…
              </text>
            </Show>
          </scrollbox>
          <Show when={entries().length === 0}>
            <box
              position="absolute"
              top={Math.max(1, homeComposerTop() - 5)}
              left={0}
              width="100%"
              alignItems="center"
              flexDirection="column"
              gap={1}
            >
              <Show
                when={dimensions().width >= 65}
                fallback={
                  <text>
                    <span style={{ fg: c.accent, bold: true }}>OPEN</span>
                    <span style={{ fg: c.warm, bold: true }}>AGENT</span>
                  </text>
                }
              >
                <box flexDirection="row" gap={2}>
                  <ascii_font text="OPEN" font="tiny" color={c.accent} />
                  <ascii_font text="AGENT" font="tiny" color={c.warm} />
                </box>
              </Show>
            </box>
          </Show>
          <Show when={dialog()}>
            {(d) => (
              <box
                position="absolute"
                top={1}
                left={searchable() ? Math.max(1, Math.floor((dimensions().width - 76) / 2)) : 1}
                width={searchable() ? Math.min(76, dimensions().width - 2) : dimensions().width - 2}
                maxHeight={dimensions().height - 3}
                zIndex={1000}
                border={dimensions().height >= 12}
                borderColor={c.warm}
                backgroundColor={c.panel}
                paddingX={1}
                paddingY={dimensions().height >= 12 ? 1 : 0}
                flexDirection="column"
                flexShrink={0}
              >
                <text fg={c.warm} height={1}>
                  <b>{d().title}</b>
                </text>
                <text fg={c.text} height={Math.min(detailPageSize(), detailLines().length)} wrapMode="none">
                  {detailLines()
                    .slice(detailOffset(), detailOffset() + detailPageSize())
                    .join("\n")}
                </text>
                <Show when={d().secret}>
                  <text fg={c.accent} height={1}>
                    {secretLength()
                      ? "•".repeat(Math.min(32, secretLength()))
                      : "Type or paste your key (hidden)"}
                  </text>
                  <text fg={c.muted} height={1}>
                    Enter save · Backspace edit · Esc cancel
                  </text>
                </Show>
                <Show when={detailLines().length > detailPageSize()}>
                  <text
                    fg={c.warm}
                    height={1}
                  >{`PgUp/PgDn · ${detailOffset() + 1}–${Math.min(detailLines().length, detailOffset() + detailPageSize())}/${detailLines().length}${previewComplete() ? "" : " · Read full action before allowing"}`}</text>
                </Show>
                <Show when={searchable()}>
                  <input
                    focused
                    placeholder="Filter…"
                    value={query()}
                    onInput={(value) => {
                      setQuery(value);
                      setSelected(0);
                    }}
                  />
                  <text fg={c.muted} height={1}>
                    {visibleOptions().length
                      ? `${selected() + 1}/${visibleOptions().length} · ↑↓ move · Enter select · Esc close`
                      : "No matches"}
                  </text>
                </Show>
                <For each={visibleOptions().slice(optionStart(), optionStart() + optionHeight())}>
                  {(option) => (
                    <text
                      height={1}
                      fg={option.value === visibleOptions()[selected()]?.value ? c.accent : c.muted}
                      onMouseDown={() => finish(option.value)}
                    >
                      {`${option.value === visibleOptions()[selected()]?.value ? "›" : " "} ${!searchable() ? `${visibleOptions().indexOf(option) + 1} ` : ""}${option.name}${d().title === "Command palette" ? ` · ${option.description}` : ""}`.slice(
                        0,
                        Math.min(searchable() ? 70 : Infinity, dimensions().width - 7),
                      )}
                    </text>
                  )}
                </For>
              </box>
            )}
          </Show>
          <Show when={slashOpen()}>
            <box
              position="absolute"
              top={Math.max(
                0,
                (entries().length === 0 ? homeComposerTop() : dimensions().height - 9) -
                  commandMenuRows().length -
                  3,
              )}
              left={entries().length === 0 ? composerLeft() : 1}
              width={entries().length === 0 ? composerWidth() : mainWidth()}
              backgroundColor={c.panel}
              border
              borderColor={c.line}
              flexDirection="column"
              zIndex={900}
            >
              <text
                fg={c.muted}
                height={1}
              >{`Commands · ${suggestionIndex() + 1}/${suggestions().length} · ↑↓ move · Enter run · Esc close`}</text>
              <For each={commandMenuRows()}>
                {(row) => (
                  <text
                    height={1}
                    fg={row.index === suggestionIndex() ? c.text : c.muted}
                    onMouseDown={() => {
                      composer.setText(row.value);
                      updateDraft();
                      void send();
                    }}
                  >
                    {`${row.index === suggestionIndex() ? "›" : " "} ${row.value.padEnd(14)} ${row.command.category} · ${row.command.description}`.slice(
                      0,
                      dimensions().width - 6,
                    )}
                  </text>
                )}
              </For>
            </box>
          </Show>
          <Show when={!dialog() && !slashOpen() && suggestions().length > 0}>
            <text fg={c.muted} height={1}>
              {`${suggestions().slice(0, 4).join("  ·  ")}  [Tab]`.slice(0, dimensions().width - 4)}
            </text>
          </Show>
          <Show when={queuedPrompts().length > 0}>
            <text
              fg={c.warm}
              height={1}
            >{`Queued prompts: ${queuedPrompts().length} · FIFO · Ctrl+Alt+Q clears`}</text>
          </Show>
          <box
            position={entries().length === 0 ? "absolute" : "relative"}
            top={entries().length === 0 ? homeComposerTop() : undefined}
            left={entries().length === 0 ? composerLeft() : undefined}
            width={composerWidth()}
            border={["left"]}
            backgroundColor={c.panel}
            borderColor={busy() ? c.line : c.accent}
            flexShrink={0}
            marginTop={1}
            height={entries().length === 0 ? 6 : Math.min(8, Math.max(6, draft().split("\n").length + 5))}
            paddingX={2}
            paddingTop={1}
            paddingBottom={1}
            marginBottom={1}
            flexDirection="column"
          >
            <textarea
              ref={composer}
              focused={!dialog() || dialog()?.title === "Your input"}
              backgroundColor={c.panel}
              textColor={c.text}
              cursorColor={c.accent}
              placeholder="Ask anything…  / commands  @ files"
              flexGrow={1}
              onContentChange={updateDraft}
              onSubmit={() => {
                void send();
              }}
              keyBindings={[
                { name: "return", action: "submit" },
                { name: "return", meta: true, action: "newline" },
                { name: "return", shift: true, action: "newline" },
              ]}
            />
            <text fg={c.muted} height={1}>
              <span style={{ fg: c.accent }}>{mode()}</span>
              {` · ${activeModel()}`}
            </text>
          </box>
          <Show when={entries().length === 0 && dimensions().height >= 20}>
            <box
              position="absolute"
              top={homeComposerTop() + 7}
              left={composerLeft()}
              width={composerWidth()}
              flexDirection="row"
              alignItems="center"
            >
              <text fg={c.muted}>
                {`${basename(props.agent.workspace.root)}${props.branch ? ` · ${props.branch}` : ""}`.slice(
                  0,
                  Math.max(1, Number(composerWidth()) - Bun.stringWidth("Tab files · ctrl+p commands") - 2),
                )}
              </text>
              <box flexGrow={1} />
              <text fg={c.muted}>Tab files · ctrl+p commands</text>
            </box>
          </Show>
          <box height={1} flexShrink={0} flexDirection="row" paddingX={1}>
            <Show
              when={entries().length === 0}
              fallback={
                <>
                  <text fg={c.muted}>{footerPath()}</text>
                  <box flexGrow={1} />
                  <text fg={busy() ? c.accent : c.muted}>{compactUsage()}</text>
                </>
              }
            >
              <Show when={(props.mcpServerCount ?? 0) > 0}>
                <text fg={c.muted}>MCP {props.mcpServerCount} servers</text>
              </Show>
              <box flexGrow={1} />
              <text fg={c.muted}>OpenAgent v{props.version ?? "0.1.0"}</text>
            </Show>
          </box>
        </box>
        <Show when={sidebarVisible()}>
          <box
            width={sidebarWidth()}
            flexShrink={0}
            backgroundColor={c.panel}
            paddingX={2}
            paddingY={1}
            flexDirection="column"
          >
            <scrollbox
              flexGrow={1}
              minHeight={0}
              scrollbarOptions={{ visible: false }}
              contentOptions={{ gap: 1 }}
            >
              <text fg={c.text}>
                <b>{visibleSessionTabs().find((tab) => tab.id === props.agent.session.id)?.title}</b>
              </text>
              <Show when={latest() || usage().inputTokens || usage().outputTokens}>
                <box flexDirection="column">
                  <text fg={c.accent}>
                    <b>CONTEXT</b>
                  </text>
                  <text fg={c.muted}>{usageText()}</text>
                </box>
              </Show>
              <Show when={mcp().length}>
                <text
                  fg={c.accent}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    setMcpExpanded(!mcpExpanded());
                  }}
                >
                  {mcpExpanded() ? "▾" : "▸"} MCP ·{" "}
                  {mcp().filter((server) => server.status === "connected").length}/{mcp().length} connected
                </text>
                <Show when={mcpExpanded()}>
                  <For each={mcp()}>
                    {(server) => (
                      <text
                        fg={
                          server.status === "connected"
                            ? c.accent
                            : server.status === "failed"
                              ? c.error
                              : c.muted
                        }
                      >
                        {server.name} · {server.status}
                      </text>
                    )}
                  </For>
                </Show>
              </Show>
              <Show when={todos().length}>
                <text fg={c.accent}>
                  <b>PLAN</b>
                </text>
                <For each={todos()}>
                  {(item) => (
                    <text
                      fg={item.status === "done" ? c.accent : c.text}
                    >{`${item.status === "done" ? "✓" : item.status === "in_progress" ? "●" : "○"} ${item.text}`}</text>
                  )}
                </For>
              </Show>
              <Show when={files().length}>
                <text fg={c.accent}>
                  <b>CHANGED FILES</b>
                </text>
                <For each={files().slice(-12)}>{(file) => <text fg={c.warm}>{file}</text>}</For>
              </Show>
            </scrollbox>
            <box flexShrink={0} flexDirection="column" paddingTop={1}>
              <text fg={c.muted} wrapMode="char">
                {projectPath()}
              </text>
              <Show when={props.branch}>
                <text fg={c.text} wrapMode="char">
                  ⎇ {props.branch}
                </text>
              </Show>
            </box>
          </box>
        </Show>
      </box>
      <Show when={notice()}>
        <box
          position="absolute"
          top={1}
          left={Math.max(1, dimensions().width - 54)}
          width={Math.min(52, dimensions().width - 2)}
          border
          borderColor={c.warm}
          backgroundColor={c.panel}
          paddingX={1}
          zIndex={1100}
        >
          <text fg={c.warm} wrapMode="word">
            {notice()}
          </text>
        </box>
      </Show>
      <Show when={entries().length === 0 && status() !== "Ready"}>
        <text position="absolute" top={0} right={1} fg={c.muted}>
          {status().slice(0, 36)}
        </text>
      </Show>
    </box>
  );
}
export async function startTui(props: AppProps) {
  const { createCliRenderer } = await import("@opentui/core");
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    targetFps: 60,
    useMouse: true,
  });
  startupMark("renderer-created");
  renderer.once("frame", () => startupMark("first-frame"));
  await render(
    () => (
      <App
        {...props}
        onExit={() => {
          props.agent.abort();
          renderer.destroy();
          props.onExit?.();
        }}
      />
    ),
    renderer,
  );
}
