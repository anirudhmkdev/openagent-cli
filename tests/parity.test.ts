import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandMentions } from "../src/core/context";
import { DEFAULT_SETTINGS, SettingsStore } from "../src/core/settings";
import { Workspace } from "../src/core/workspace";
import { closestMenuCommand, filterMenuCommands } from "../src/ui/command-menu";
import { COMMANDS, commandHelp, commandNames, filterCommands, resolveCommand } from "../src/ui/commands";
import { expandPastePlaceholders, PromptHistory, shouldAttachPaste } from "../src/ui/composer";
import {
  buildEntries,
  formatUsage,
  groupEntries,
  searchEntries,
  timelineEntries,
} from "../src/ui/transcript";

test("command registry is the single source for aliases, help and filtering", () => {
  for (const command of COMMANDS) {
    expect(resolveCommand(command.name)).toBe(command);
    for (const alias of command.aliases ?? []) expect(resolveCommand(alias)).toBe(command);
  }
  expect(commandNames()).toHaveLength(COMMANDS.length + 15);
  expect(new Set(commandNames()).size).toBe(commandNames().length);
  expect(filterCommands("/mo").map((command) => command.name)).toEqual(["models"]);
  expect(filterCommands("/po")).toEqual([]);
  expect(filterCommands("/")).toHaveLength(COMMANDS.length);
  expect(closestMenuCommand("modles")?.name).toBe("models");
  expect(filterMenuCommands("/disconnect")[0]?.name).toBe("connect");
  expect(filterMenuCommands("session").some((command) => command.name === "fork")).toBe(true);
  const help = commandHelp();
  expect(help).toContain("/sessions [ID]");
  expect(help).toContain("/find");
  expect(help).toContain("[Changes]");
  expect(help).not.toContain("/resume");
  expect(help).not.toContain("/delete-session");
  expect(help.match(/^\s+\/\S+/gm)).toHaveLength(COMMANDS.length);
  expect(COMMANDS.every((c) => c.description && c.category)).toBe(true);
});

test("transcript entries support search, message timeline landmarks and tool grouping", () => {
  const messages: any[] = [
    { role: "user", content: "Find the parser bug" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Inspecting parser." },
        { type: "tool-call", toolCallId: "1", toolName: "read", input: { path: "a.ts" } },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "1",
          toolName: "read",
          output: { type: "text", value: "needle alpha" },
        },
      ],
    },
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: "2", toolName: "read", input: { path: "b.ts" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "2",
          toolName: "read",
          output: { type: "text", value: "needle beta" },
        },
      ],
    },
    { role: "assistant", content: "Done." },
    { role: "user", content: "Second request" },
    { role: "assistant", content: "Conversation summary:\nOlder work." },
  ];
  const entries = buildEntries(messages);
  expect(entries.filter((e) => e.role === "compaction")).toHaveLength(1);
  expect(searchEntries(entries, "needle")).toHaveLength(2);
  expect(searchEntries(entries, "PARSER").length).toBeGreaterThan(0);
  expect(entries.filter((e) => e.role === "you")).toHaveLength(2);
  expect(timelineEntries(entries).length).toBeGreaterThan(2);
  expect(timelineEntries(entries).some((entry) => entry.role === "agent")).toBe(true);

  const grouped = groupEntries(entries, { verbosity: "normal", expanded: new Set() });
  const group = grouped.find((e) => e.role === "tool-group");
  expect(group).toBeDefined();
  expect(group!.text).toContain("4 tool events");
  expect(group!.text).toContain("Ctrl+E toggles the latest group");
  expect(groupEntries(entries, { verbosity: "verbose", expanded: new Set() })).toEqual(entries);
  const expanded = groupEntries(entries, {
    verbosity: "normal",
    expanded: new Set([group!.id]),
  });
  expect(expanded.some((e) => e.role === "tool" && e.text.includes("needle alpha"))).toBe(true);
});

test("usage formatting distinguishes estimates and surfaces cache tokens", () => {
  const text = formatUsage(
    { inputTokens: 1200, outputTokens: 80, cost: 0.012, cacheReadTokens: 700, cacheWriteTokens: 50 },
    2400,
    128000,
    true,
  );
  expect(text).toContain("Cache read 700");
  expect(text).toContain("Cache write 50");
  expect(text).toContain("~2,400 est");
  expect(text).toContain("$0.0120");
  expect(formatUsage({ inputTokens: 1, outputTokens: 1, cost: 0 }, 2, undefined, false)).toContain(
    "unpriced",
  );
});

test("large pastes become exact-payload placeholders and history navigates boundaries", () => {
  expect(shouldAttachPaste("short")).toBe(false);
  expect(shouldAttachPaste("line\n".repeat(12))).toBe(true);
  expect(shouldAttachPaste("x".repeat(1200))).toBe(true);
  const payload = `${"exact payload ".repeat(300)}\n`;
  const shown = "Review [Pasted text #1: 10 lines, 4200 chars]";
  expect(expandPastePlaceholders(shown, new Map([[1, payload]]))).toBe(`Review ${payload}`);
  const history = new PromptHistory();
  history.add("first");
  history.add("second");
  expect(history.previous("draft")).toBe("second");
  expect(history.previous("")).toBe("first");
  expect(history.next()).toBe("second");
  expect(history.next()).toBe("draft");
  expect(new PromptHistory(["a"]).previous("")).toBe("a");
});

test("persisted settings round-trip, bound data and sanitize unknown themes", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-settings-"));
  try {
    const store = new SettingsStore(join(root, "settings.json"));
    expect((await store.load()).theme).toBe(DEFAULT_SETTINGS.theme);
    await store.save({
      ...DEFAULT_SETTINGS,
      theme: "paper",
      sidebar: false,
      verbosity: "quiet",
      groupTools: false,
      favoriteModels: ["openai/a", "openai/a", 3 as any],
      recentModels: ["openai/b"],
      connectedProviders: ["anthropic", "anthropic", "not a provider"],
    });
    const loaded = await store.load();
    expect(loaded.theme).toBe("paper");
    expect(loaded.sidebar).toBe(false);
    expect(loaded.favoriteModels).toEqual(["openai/a"]);
    expect(loaded.recentModels).toEqual(["openai/b"]);
    expect(loaded.connectedProviders).toEqual(["anthropic"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("agent and skill mentions are not mistaken for file paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "oa-mentions-"));
  try {
    const command = await expandMentions("Use @agent:reviewer and @skill:test", new Workspace(root));
    expect(command).toBe("Use @agent:reviewer and @skill:test");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
