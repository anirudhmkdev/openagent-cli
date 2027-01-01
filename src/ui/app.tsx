import { basename } from "node:path";
import {
  DiffRenderable,
  type ScrollBoxRenderable,
  SyntaxStyle,
  type TextareaRenderable,
} from "@opentui/core";
import { extend, render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import type { ModelMessage } from "ai";
import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Agent } from "../core/agent";
import { type Action, type AgentEvent, type Decision, errorMessage } from "../core/events";
import { startupMark } from "../core/profile";
import { formatReport } from "../core/verification";

extend({ diff: DiffRenderable });
declare module "@opentui/solid" {
  interface OpenTUIComponents {
    diff: typeof DiffRenderable;
  }
}
const commands = [
  "plan",
  "build",
  "models",
  "sessions",
  "new",
  "undo",
  "checkpoints",
  "checkpoint",
  "map",
  "compact",
  "usage",
  "memory",
  "remember",
  "forget",
  "report",
  "context",
  "impact",
  "search",
  "review",
  "debug",
  "skills",
  "agents",
  "refresh",
  "delete-session",
  "help",
  "exit",
];

const c = {
  bg: "#11171c",
  panel: "#182127",
  line: "#2c3b43",
  text: "#dbe7e8",
  muted: "#81969f",
  accent: "#68dbb5",
  warm: "#efbb7a",
  error: "#fa8b8b",
};
type Entry = { id: string; role: "you" | "agent" | "tool" | "diff" | "error" | "system"; text: string };
function historyEntries(messages: ModelMessage[]): Entry[] {
  const entries: Entry[] = [];
  for (const [index, message] of messages.entries()) {
    if (typeof message.content === "string") {
      entries.push({
        id: String(index),
        role: message.role === "user" ? "you" : "agent",
        text: message.content.split("\n\nMentioned project files")[0]!,
      });
      continue;
    }
    for (const [partIndex, part] of message.content.entries()) {
      const id = `${index}-${partIndex}`;
      if (part.type === "text")
        entries.push({ id, role: message.role === "user" ? "you" : "agent", text: part.text });
      else if (part.type === "tool-call")
        entries.push({ id, role: "tool", text: `${part.toolName} ${JSON.stringify(part.input)}` });
      else if (part.type === "tool-result") {
        const output = part.output as any,
          value = output?.value;
        entries.push({
          id,
          role: "tool",
          text: `${part.toolName} ${typeof value === "string" ? value : JSON.stringify(value ?? output, null, 2)}`.slice(
            0,
            24000,
          ),
        });
        if (typeof value?.diff === "string")
          entries.push({ id: `${id}-diff`, role: "diff", text: value.diff.slice(0, 24000) });
      }
    }
  }
  return entries.slice(-250);
}
type Dialog = {
  title: string;
  detail: string;
  options: { name: string; value: string; description?: string }[];
  resolve: (value: string) => void;
};
export type UiActions = {
  choose: (title: string, detail: string, options: Dialog["options"]) => Promise<string>;
  refresh: () => void;
};
export type AppProps = {
  agent: Agent;
  modelLabel: string;
  branch?: string;
  onExit?: () => void;
  onCommand?: (command: string, arg: string, ui: UiActions) => Promise<string | undefined>;
  contextLimit?: number;
};

export function App(props: AppProps) {
  const renderer = useRenderer(),
    dimensions = useTerminalDimensions();
  const [entries, setEntries] = createSignal<Entry[]>(historyEntries(props.agent.session.messages));
  const [busy, setBusy] = createSignal(false),
    [status, setStatus] = createSignal("Ready"),
    [revision, setRevision] = createSignal(0);
  const [dialog, setDialog] = createSignal<Dialog>(),
    [draft, setDraft] = createSignal("");
  const [query, setQuery] = createSignal(""),
    [selected, setSelected] = createSignal(0);
  let dialogTail = Promise.resolve(),
    dialogEpoch = 0;
  const [suggestions, setSuggestions] = createSignal<string[]>([]);
  let draftVersion = 0,
    disposed = false;
  let composer!: TextareaRenderable, scroll!: ScrollBoxRenderable;
  let stream = "",
    flushTimer: ReturnType<typeof setTimeout> | undefined;
  const syntax = SyntaxStyle.fromStyles(
    {
      default: { fg: c.text },
      "markup.heading": { fg: c.accent, bold: true },
      "markup.strong": { bold: true },
      "markup.raw": { fg: c.warm },
      "punctuation.special": { fg: c.muted },
    },
    renderer.nativeScene,
  );
  onCleanup(() => {
    disposed = true;
    dialogEpoch++;
    draftVersion++;
    if (flushTimer) clearTimeout(flushTimer);
    syntax.destroy();
    props.agent.abort();
    const d = dialog();
    if (d) d.resolve("deny");
  });
  const append = (role: Entry["role"], text: string, id: string = crypto.randomUUID()) =>
    setEntries((prev) => [...prev.slice(-250), { role, text, id }]);
  const flush = () => {
    if (!stream) return;
    const delta = stream;
    stream = "";
    setEntries((prev) => {
      const last = prev.at(-1);
      return last?.role === "agent"
        ? [...prev.slice(0, -1), { ...last, text: (last.text + delta).slice(-120_000) }]
        : [...prev, { id: crypto.randomUUID(), role: "agent", text: delta }];
    });
  };
  const receive = (e: AgentEvent) => {
    if (e.type === "text") {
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
    if (e.type === "tool-call") append("tool", `${e.tool}  ${JSON.stringify(e.input)}`, e.id);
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
    if (e.type === "tool-error" || e.type === "error") append("error", e.error);
    if (e.type === "output") append("tool", `${e.tool} › ${e.text}`.slice(0, 4000));
    if (e.type === "status") setStatus(e.text);
    if (e.type === "context" && e.summary.memories.length)
      append("system", `Project memory included · ${e.summary.memories.join(", ")}`);
    if (e.type === "report")
      append(["failed", "blocked"].includes(e.report.status) ? "error" : "system", formatReport(e.report));
    if (e.type === "done") {
      dialogEpoch++;
      if (dialog()) finish("deny");
      setBusy(false);
      setStatus(e.interrupted ? "Interrupted" : "Ready");
    }
  };
  props.agent.options.emit = receive;
  const choose = async (title: string, detail: string, options: Dialog["options"]) => {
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
        setSelected(0);
        setDialog({ title, detail, options, resolve });
      });
    } finally {
      release();
    }
  };
  const visibleOptions = () =>
    dialog()
      ?.options.filter((o) =>
        `${o.name} ${o.description ?? ""}`.toLowerCase().includes(query().toLowerCase()),
      )
      .slice(0, 100) ?? [];
  const finish = (value: string) => {
    const d = dialog();
    setDialog(undefined);
    d?.resolve(value);
  };
  props.agent.options.policy.prompt = async (action: Action) =>
    (await choose("Permission required", `${action.tool} · ${action.target}`, [
      { name: "Allow once", value: "once" },
      { name: "Always allow this action (session)", value: "always" },
      { name: "Deny", value: "deny" },
    ])) as Decision;
  props.agent.options.ask = async (question: string) => {
    const answer = await choose("Your input", question, []);
    if (answer === "deny") throw new Error("User cancelled the question.");
    return answer;
  };
  const updateDraft = () => {
    const text = composer?.plainText ?? "";
    setDraft(text);
    const version = ++draftVersion;
    const slash = text.match(/^\/(\w*)$/);
    if (slash) {
      setSuggestions(
        commands.filter((command) => command.startsWith(slash[1]!)).map((command) => `/${command}`),
      );
      return;
    }
    const mention = text.match(/(?:^|\s)@([^\s]*)$/);
    if (!mention) {
      setSuggestions([]);
      return;
    }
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
      const file = (await props.agent.workspace.files()).find((file) =>
        file.toLowerCase().startsWith((mention[1] ?? "").toLowerCase()),
      );
      if (file && !disposed) composer.setText(text.slice(0, text.length - (mention[1] ?? "").length) + file);
    } else if (text.startsWith("/") && suggestions()[0]) composer.setText(`${suggestions()[0]} `);
    updateDraft();
  };
  const send = async () => {
    const input = composer.plainText.trim();
    if (!input) return;
    if (dialog()?.title === "Your input") {
      finish(input);
      composer.clear();
      setDraft("");
      return;
    }
    if (busy() || dialog()) return;
    composer.clear();
    setDraft("");
    setSuggestions([]);
    if (input.startsWith("/")) {
      const [command, ...rest] = input.slice(1).split(/\s+/);
      const arg = rest.join(" ");
      if (command === "plan" || command === "build") {
        props.agent.options.policy.mode = command;
        setRevision((n) => n + 1);
        append("system", `Switched to ${command} mode.`);
        return;
      }
      if (command === "exit" || command === "quit") {
        props.onExit?.();
        return;
      }
      if (command === "help") {
        append(
          "system",
          `${commands.map((command) => `/${command}`).join(" · ")}\nCtrl+P commands · Ctrl+L clear view · Tab complete · Esc interrupt · Enter send · Alt+Enter newline`,
        );
        return;
      }
      setBusy(true);
      setStatus(`Opening ${command}…`);
      try {
        const result = await props.onCommand?.(command ?? "", arg, {
          choose,
          refresh: () => {
            setEntries(historyEntries(props.agent.session.messages));
            setRevision((n) => n + 1);
          },
        });
        if (result) append("system", result);
        else if (!props.onCommand) append("error", `Unknown command: /${command}`);
        setRevision((n) => n + 1);
      } catch (e) {
        append("error", errorMessage(e));
      } finally {
        setBusy(false);
        setStatus("Ready");
      }
      return;
    }
    append("you", input);
    setBusy(true);
    try {
      await props.agent.run(input);
    } catch {
      /* Agent emits its own error. */
    } finally {
      flush();
      setBusy(false);
      setRevision((n) => n + 1);
    }
  };
  const palette = async () => {
    const choice = await choose(
      "Command palette",
      "Choose an action",
      commands.map((name) => ({ name: `/${name}`, value: name })),
    );
    if (choice !== "deny") {
      composer.setText(`/${choice}`);
      await send();
    }
  };
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      if (busy()) {
        props.agent.abort();
        finish("deny");
      } else {
        props.onExit?.();
      }
      return;
    }
    if (key.name === "escape") {
      key.preventDefault();
      props.agent.abort();
      if (dialog()) finish("deny");
      return;
    }
    if (dialog() && dialog()?.title !== "Your input") {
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
      if ((dialog()?.options.length ?? 0) <= 9 && /^[1-9]$/.test(key.name)) {
        const option = visibleOptions()[Number(key.name) - 1];
        if (option) {
          key.preventDefault();
          finish(option.value);
        }
        return;
      }
    }
    if (key.name === "tab" && !dialog()) {
      key.preventDefault();
      void complete().catch((error) => {
        if (!disposed) append("error", errorMessage(error));
      });
      return;
    }
    if (key.ctrl && key.name === "p") {
      key.preventDefault();
      if (!dialog() && !busy()) void palette();
    }
    if (key.ctrl && key.name === "l") {
      key.preventDefault();
      setEntries([]);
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
  const context = () => Math.ceil(JSON.stringify(props.agent.session.messages).length / 4);
  return (
    <box width="100%" height="100%" backgroundColor={c.bg} flexDirection="column" paddingX={1}>
      <box height={3} flexShrink={0} alignItems="center" flexDirection="row" border={false}>
        <text fg={c.accent}>
          <b>◈ OPENAGENT</b>
        </text>
        <text
          fg={c.muted}
        >{`   ${basename(props.agent.workspace.root)}${props.branch ? `  ⎇ ${props.branch}` : ""}`}</text>
        <box flexGrow={1} />
        <text fg={c.warm}>{busy() ? "● working" : "○ ready"}</text>
      </box>
      <box flexDirection="row" flexGrow={1} minHeight={0} gap={1}>
        <scrollbox
          ref={scroll}
          flexGrow={1}
          minWidth={0}
          stickyScroll
          stickyStart="bottom"
          scrollbarOptions={{ visible: true }}
        >
          <Show when={entries().length === 0}>
            <box flexDirection="column" paddingTop={2} paddingLeft={2} gap={1}>
              <text fg={c.text}>
                <b>Make something work.</b>
              </text>
              <text fg={c.muted}>Explore a codebase, fix a bug, or build an idea.</text>
              <text fg={c.muted}>Your tools, permissions, and progress stay visible.</text>
              <text fg={c.accent}>/help to explore · Ctrl+P for commands</text>
            </box>
          </Show>
          <For each={entries()}>
            {(entry) => (
              <box flexDirection="column" marginBottom={1} paddingX={1}>
                <text
                  fg={
                    entry.role === "you"
                      ? c.accent
                      : entry.role === "error"
                        ? c.error
                        : entry.role === "tool"
                          ? c.warm
                          : c.muted
                  }
                >
                  <b>{entry.role.toUpperCase()}</b>
                </text>
                <Show
                  when={entry.role === "agent" || entry.role === "you"}
                  fallback={
                    <Show
                      when={entry.role === "diff"}
                      fallback={
                        <text fg={entry.role === "error" ? c.error : c.muted} wrapMode="word">
                          {entry.text}
                        </text>
                      }
                    >
                      <diff
                        diff={entry.text}
                        view="unified"
                        syntaxStyle={syntax}
                        showLineNumbers
                        addedBg="#173429"
                        removedBg="#3b2429"
                        addedSignColor={c.accent}
                        removedSignColor={c.error}
                        wrapMode="word"
                      />
                    </Show>
                  }
                >
                  <markdown content={entry.text} syntaxStyle={syntax} />
                </Show>
              </box>
            )}
          </For>
        </scrollbox>
        <Show when={dimensions().width >= 95}>
          <box width={29} flexShrink={0} backgroundColor={c.panel} flexDirection="column" padding={1} gap={1}>
            <text fg={c.accent}>
              <b>PLAN</b>
            </text>
            <Show when={todos().length} fallback={<text fg={c.muted}>A plan appears as work begins.</text>}>
              <For each={todos()}>
                {(item) => (
                  <text
                    fg={item.status === "done" ? c.accent : c.text}
                  >{`${item.status === "done" ? "✓" : item.status === "in_progress" ? "●" : "○"} ${item.text}`}</text>
                )}
              </For>
            </Show>
            <text fg={c.accent}>
              <b>CHANGED FILES</b>
            </text>
            <Show when={files().length} fallback={<text fg={c.muted}>No edits yet</text>}>
              <For each={files().slice(-12)}>{(file) => <text fg={c.warm}>{file}</text>}</For>
            </Show>
            <box flexGrow={1} />
            <text fg={c.accent}>
              <b>CONTEXT</b>
            </text>
            <text
              fg={c.muted}
            >{`~${context().toLocaleString()} tokens${props.agent.options.contextLimit ? ` / ${props.agent.options.contextLimit.toLocaleString()}` : ""}\n${usage().inputTokens.toLocaleString()} in · ${usage().outputTokens.toLocaleString()} out\n$${usage().cost.toFixed(4)} estimated${props.agent.options.prices ? "" : " · unpriced"}`}</text>
          </box>
        </Show>
      </box>
      <Show when={dialog()}>
        {(d) => (
          <box
            border
            borderColor={c.warm}
            backgroundColor={c.panel}
            paddingX={1}
            paddingY={1}
            flexDirection="column"
            flexShrink={0}
          >
            <text fg={c.warm}>
              <b>{d().title}</b>
            </text>
            <text fg={c.text} maxHeight={3}>
              {d().detail.slice(0, 2000)}
            </text>
            <Show when={d().options.length > 9}>
              <input
                focused
                placeholder="Filter…"
                value={query()}
                onInput={(value) => {
                  setQuery(value);
                  setSelected(0);
                }}
              />
            </Show>
            <For
              each={visibleOptions().slice(
                Math.max(0, selected() - Math.max(2, Math.min(7, dimensions().height - 14))),
                Math.max(Math.min(8, dimensions().height - 11), selected() + 1),
              )}
            >
              {(option) => (
                <text
                  fg={option.value === visibleOptions()[selected()]?.value ? c.accent : c.muted}
                  onMouseDown={() => finish(option.value)}
                  height={1}
                >
                  {`${option.value === visibleOptions()[selected()]?.value ? "›" : " "} ${d().options.length <= 9 ? `${visibleOptions().indexOf(option) + 1} ` : ""}${option.name}`.slice(
                    0,
                    dimensions().width - 7,
                  )}
                </text>
              )}
            </For>
          </box>
        )}
      </Show>
      <Show when={!dialog() && suggestions().length > 0}>
        <text fg={c.muted} height={1}>
          {`${suggestions().slice(0, 4).join("  ·  ")}  [Tab]`.slice(0, dimensions().width - 4)}
        </text>
      </Show>
      <box
        border
        borderColor={busy() ? c.line : c.accent}
        flexShrink={0}
        marginTop={1}
        height={Math.min(7, Math.max(3, draft().split("\n").length + 2))}
        paddingX={1}
      >
        <textarea
          ref={composer}
          focused={!dialog() || dialog()?.title === "Your input"}
          backgroundColor={c.bg}
          textColor={c.text}
          cursorColor={c.accent}
          placeholder="Ask OpenAgent…  / commands  @ files"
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
      </box>
      <box height={1} flexShrink={0} flexDirection="row">
        <text fg={c.accent}>{mode()}</text>
        <text
          fg={c.muted}
        >{`  ${props.agent.session.selection ? `${props.agent.session.selection.provider}/${props.agent.session.selection.model}` : props.modelLabel}  ·  ${status()}`}</text>
        <box flexGrow={1} />
        <Show when={dimensions().width > 65}>
          <text fg={c.muted}>Enter send · Esc stop · ^P commands</text>
        </Show>
      </box>
    </box>
  );
}

export async function startTui(props: AppProps) {
  const { createCliRenderer } = await import("@opentui/core");
  const renderer = await createCliRenderer({ exitOnCtrlC: false, targetFps: 60, useMouse: true });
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
