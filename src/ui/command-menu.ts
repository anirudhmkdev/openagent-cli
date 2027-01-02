import { COMMANDS, type CommandDefinition } from "./commands";

export type MenuCategory =
  "Model" | "Mode" | "Session" | "Changes" | "Inspect" | "Transcript" | "Settings and help";
export type MenuCommand = Omit<CommandDefinition, "category" | "description" | "usage"> & {
  category: MenuCategory;
  description: string;
  usage: string;
};

const aliases: Record<string, string[]> = {
  connect: ["disconnect"],
  models: ["model", "favorite", "refresh"],
  sessions: ["resume", "search", "delete-session"],
  checkpoints: ["checkpoint"],
  status: ["usage"],
  stash: ["stashes", "pop", "unstash"],
  timeline: ["top", "bottom"],
};

const details: Record<string, { category: MenuCategory; usage: string; description: string }> = {
  connect: {
    category: "Model",
    usage: "/connect [provider]",
    description: "Connect a provider or manage saved credentials.",
  },
  plan: { category: "Mode", usage: "/plan", description: "Switch to read-only Plan mode." },
  build: { category: "Mode", usage: "/build", description: "Switch to Build mode." },
  models: {
    category: "Model",
    usage: "/models [provider/model-id]",
    description: "Pick a model; Ctrl+F favorites the selection and Ctrl+R refreshes the catalogue.",
  },
  sessions: {
    category: "Session",
    usage: "/sessions [ID]",
    description: "List, search, resume or delete this project's saved sessions.",
  },
  new: { category: "Session", usage: "/new", description: "Start a new session." },
  fork: {
    category: "Session",
    usage: "/fork [message-index]",
    description: "Fork at a complete user-exchange boundary.",
  },
  rename: { category: "Session", usage: "/rename [title]", description: "Rename the current session." },
  export: {
    category: "Session",
    usage: "/export [json|markdown]",
    description: "Export a redacted transcript.",
  },
  import: { category: "Session", usage: "/import [file]", description: "Import a validated session export." },
  checkpoints: {
    category: "Changes",
    usage: "/checkpoints [label]",
    description: "List and restore checkpoints, or create one with a label.",
  },
  undo: { category: "Changes", usage: "/undo", description: "Restore a checkpoint after confirmation." },
  redo: { category: "Changes", usage: "/redo", description: "Reapply the most recently undone changes." },
  compact: { category: "Changes", usage: "/compact", description: "Summarize older exchanges." },
  status: {
    category: "Inspect",
    usage: "/status",
    description: "Show model, mode, session, integrations, tokens and cost.",
  },
  map: { category: "Inspect", usage: "/map", description: "Show the project symbol and import map." },
  skills: { category: "Inspect", usage: "/skills", description: "List discovered project skills." },
  agents: { category: "Inspect", usage: "/agents", description: "List discovered custom agents." },
  reload: {
    category: "Inspect",
    usage: "/reload",
    description: "Reload trusted configuration on the next task.",
  },
  stash: {
    category: "Transcript",
    usage: "/stash [prompt]",
    description: "Stash text, or list and restore a stashed prompt.",
  },
  find: { category: "Transcript", usage: "/find [text]", description: "Find text in the transcript." },
  copy: { category: "Transcript", usage: "/copy", description: "Copy the latest assistant response." },
  clear: { category: "Transcript", usage: "/clear", description: "Clear the view without deleting history." },
  timeline: {
    category: "Transcript",
    usage: "/timeline",
    description: "Jump to any message, including the top and bottom; Home and End do the same.",
  },
  settings: {
    category: "Settings and help",
    usage: "/settings",
    description: "Adjust theme, sidebar, tool grouping and diff wrapping.",
  },
  help: {
    category: "Settings and help",
    usage: "/help",
    description: "Show grouped commands and keybindings.",
  },
  exit: { category: "Settings and help", usage: "/exit", description: "Exit OpenAgent." },
};

const order = [
  "connect",
  "models",
  "plan",
  "build",
  "sessions",
  "new",
  "fork",
  "rename",
  "export",
  "import",
  "checkpoints",
  "undo",
  "redo",
  "compact",
  "status",
  "map",
  "remember",
  "memory",
  "forget",
  "report",
  "context",
  "impact",
  "code-search",
  "review",
  "debug",

  "skills",
  "agents",
  "reload",
  "stash",
  "find",
  "copy",
  "clear",
  "timeline",
  "settings",
  "help",
  "exit",
];

const categories: MenuCategory[] = [
  "Model",
  "Mode",
  "Session",
  "Changes",
  "Inspect",
  "Transcript",
  "Settings and help",
];

export const MENU_COMMANDS: MenuCommand[] = order.map((name) => {
  const command = COMMANDS.find((entry) => entry.name === name);
  const detail = details[name] ?? command;
  if (!command || !detail) throw new Error(`Missing slash command definition: ${name}`);
  return {
    ...command,
    ...detail,
    aliases: [...new Set([...(command.aliases ?? []), ...(aliases[name] ?? [])])],
  };
});

export function filterMenuCommands(input: string): MenuCommand[] {
  const query = input.replace(/^\//, "").toLowerCase();
  const matches = MENU_COMMANDS.filter((command) =>
    [command.name, ...(command.aliases ?? []), command.category, command.description].some((value) =>
      value.toLowerCase().includes(query),
    ),
  );
  return matches.sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)));
}

export function menuCommandHelp(): string {
  const lines: string[] = [];
  for (const category of categories) {
    const commands = MENU_COMMANDS.filter((command) => command.category === category);
    if (!commands.length) continue;
    lines.push(`[${category}]`);
    for (const command of commands) lines.push(`  ${command.usage} — ${command.description}`);
    lines.push("");
  }
  lines.push(
    "Ctrl+P commands · Ctrl+F find · Ctrl+G next match · Alt+G previous match · Ctrl+E toggle latest tool group · Ctrl+Alt+Q clear queue · Ctrl+L clear view",
    "Tab complete · Esc close menu or interrupt · Enter send · Alt+Enter newline · Ctrl+C interrupt or exit",
  );
  return lines.join("\n");
}

export function closestMenuCommand(input: string): MenuCommand | undefined {
  const query = input.replace(/^\//, "").toLowerCase();
  if (!query) return undefined;
  const distance = (left: string, right: string) => {
    const row = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i++) {
      let previous = row[0]!;
      row[0] = i;
      for (let j = 1; j <= right.length; j++) {
        const current = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (left[i - 1] === right[j - 1] ? 0 : 1));
        previous = current;
      }
    }
    return row[right.length]!;
  };
  const match = MENU_COMMANDS.map((command) => ({ command, distance: distance(query, command.name) })).sort(
    (left, right) => left.distance - right.distance || left.command.name.localeCompare(right.command.name),
  )[0];
  return match && match.distance <= Math.max(2, Math.floor(query.length * 0.35)) ? match.command : undefined;
}
