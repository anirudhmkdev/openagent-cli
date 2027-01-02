export type CommandCategory =
  "Model" | "Mode" | "Session" | "Changes" | "Inspect" | "Transcript" | "Settings and help";
export type CommandName =
  | "connect"
  | "plan"
  | "build"
  | "models"
  | "sessions"
  | "new"
  | "undo"
  | "redo"
  | "fork"
  | "rename"
  | "export"
  | "import"
  | "checkpoints"
  | "map"
  | "remember"
  | "memory"
  | "forget"
  | "report"
  | "context"
  | "impact"
  | "code-search"
  | "review"
  | "debug"
  | "compact"
  | "skills"
  | "agents"
  | "status"
  | "reload"
  | "stash"
  | "find"
  | "timeline"
  | "copy"
  | "clear"
  | "settings"
  | "help"
  | "exit";
export type CommandDefinition = {
  name: CommandName;
  aliases?: string[];
  description: string;
  category: CommandCategory;
  usage: string;
};
export const COMMANDS: CommandDefinition[] = [
  { name: "remember", usage: "/remember", category: "Inspect", description: "Save a project note" },
  { name: "memory", usage: "/memory", category: "Inspect", description: "Manage project memory" },
  { name: "forget", usage: "/forget", category: "Inspect", description: "Remove a project note" },
  { name: "report", usage: "/report", category: "Inspect", description: "Show the latest task report" },
  {
    name: "context",
    usage: "/context",
    category: "Inspect",
    description: "Inspect retrieved project context",
  },
  {
    name: "impact",
    usage: "/impact",
    category: "Inspect",
    description: "Show symbol references and downstream files",
  },
  {
    name: "code-search",
    usage: "/code-search",
    category: "Inspect",
    description: "Find relevant source excerpts",
  },
  { name: "review", usage: "/review", category: "Inspect", description: "Review Git changes" },
  {
    name: "debug",
    usage: "/debug",
    category: "Inspect",
    description: "Reproduce and repair a failing check",
  },

  {
    name: "connect",
    aliases: ["disconnect"],
    usage: "/connect [provider]",
    category: "Model",
    description: "Manage provider accounts and keys; choose to add or remove.",
  },
  { name: "plan", usage: "/plan", category: "Mode", description: "Switch to read-only Plan mode" },
  {
    name: "build",
    usage: "/build",
    category: "Mode",
    description: "Switch to Build mode with explicit permission",
  },
  {
    name: "models",
    aliases: ["model", "favorite", "refresh"],
    usage: "/models [provider/model-id]",
    category: "Model",
    description: "Pick a model; Ctrl+F favorites the selection and Ctrl+R refreshes the catalogue.",
  },
  {
    name: "stash",
    aliases: ["stashes", "pop", "unstash"],
    usage: "/stash [prompt]",
    category: "Transcript",
    description: "Stash a prompt, or list and restore a stashed prompt.",
  },
  {
    name: "sessions",
    aliases: ["resume", "search", "delete-session"],
    usage: "/sessions [ID]",
    category: "Session",
    description: "List, search, resume or delete this project's saved sessions.",
  },
  {
    name: "new",
    usage: "/new",
    category: "Session",
    description: "Start a new session after saving the current one",
  },
  {
    name: "fork",
    usage: "/fork [message-index]",
    category: "Session",
    description: "Fork at a complete user-exchange boundary",
  },
  {
    name: "rename",
    usage: "/rename [title]",
    category: "Session",
    description: "Rename the current session",
  },
  {
    name: "export",
    usage: "/export [json|markdown]",
    category: "Session",
    description: "Write a redacted public transcript to the exports folder",
  },
  {
    name: "import",
    usage: "/import [file]",
    category: "Session",
    description: "Import a validated local session export as a new session",
  },
  {
    name: "checkpoints",
    aliases: ["checkpoint"],
    usage: "/checkpoints [label]",
    category: "Changes",
    description: "List and restore checkpoints, or create one with a label.",
  },
  {
    name: "undo",
    usage: "/undo",
    category: "Changes",
    description: "Restore changes after confirmation.",
  },
  {
    name: "redo",
    usage: "/redo",
    category: "Changes",
    description: "Reapply the most recently undone changes.",
  },
  {
    name: "compact",
    usage: "/compact",
    category: "Changes",
    description: "Summarize older complete exchanges.",
  },
  {
    name: "status",
    aliases: ["usage"],
    usage: "/status",
    category: "Inspect",
    description: "Show model, mode, session, integrations, tokens and cost.",
  },
  {
    name: "map",
    usage: "/map",
    category: "Inspect",
    description: "Show a compact project symbol and import map",
  },
  { name: "skills", usage: "/skills", category: "Inspect", description: "List discovered project skills" },
  { name: "agents", usage: "/agents", category: "Inspect", description: "List discovered custom agents" },
  {
    name: "reload",
    usage: "/reload",
    category: "Inspect",
    description: "Close integrations and reload trusted config on the next task",
  },
  {
    name: "find",
    usage: "/find [text]",
    category: "Transcript",
    description: "Find transcript text; Ctrl+G / Alt+G cycle matches",
  },
  {
    name: "timeline",
    aliases: ["top", "bottom"],
    usage: "/timeline",
    category: "Transcript",
    description: "Jump to any message, including the top and bottom; Home and End do the same.",
  },
  {
    name: "copy",
    usage: "/copy",
    category: "Transcript",
    description: "Copy the latest assistant answer to the terminal clipboard",
  },
  {
    name: "clear",
    usage: "/clear",
    category: "Transcript",
    description: "Clear the visible transcript without deleting saved history",
  },
  {
    name: "settings",
    usage: "/settings",
    category: "Settings and help",
    description: "Adjust theme, sidebar, tool grouping and diff wrapping",
  },
  {
    name: "help",
    usage: "/help",
    category: "Settings and help",
    description: "Show grouped commands and keybindings.",
  },
  {
    name: "exit",
    aliases: ["quit"],
    usage: "/exit",
    category: "Settings and help",
    description: "Exit OpenAgent",
  },
];
const byName = new Map<string, CommandDefinition>();
for (const command of COMMANDS) {
  byName.set(command.name, command);
  for (const alias of command.aliases ?? []) byName.set(alias, command);
}
export function resolveCommand(name: string): CommandDefinition | undefined {
  return byName.get(name.replace(/^\//, ""));
}
export function filterCommands(input: string): CommandDefinition[] {
  const query = input.replace(/^\//, "").toLowerCase();
  return COMMANDS.filter((command) => command.name.startsWith(query));
}
export function commandNames(): string[] {
  return COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])]);
}
export function commandHelp(): string {
  const categories: CommandCategory[] = [
    "Model",
    "Mode",
    "Session",
    "Changes",
    "Inspect",
    "Transcript",
    "Settings and help",
  ];
  const lines: string[] = [];
  for (const category of categories) {
    lines.push(`[${category}]`);
    for (const command of COMMANDS.filter((command) => command.category === category))
      lines.push(`  ${command.usage} — ${command.description}`);
    lines.push("");
  }
  lines.push(
    "Ctrl+P commands · Ctrl+F find · Ctrl+G next match · Alt+G previous match · Ctrl+E toggle latest tool group · Ctrl+Alt+Q clear queue · Ctrl+L clear view",
    "Tab complete · Esc interrupt · Enter send · Alt+Enter newline · Ctrl+C interrupt or exit",
  );
  return lines.join("\n");
}
export function commandNamesLine(): string {
  return COMMANDS.map((command) => `/${command.name}`).join(" · ");
}
