#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { startupMark } from "./core/profile";
import { Project } from "./core/project";
import { formatReport } from "./core/verification";
import { Workspace } from "./core/workspace";
import { manageMemory, showMemory } from "./memory/suggestions";

startupMark("entry");

const args = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
    print: { type: "boolean", short: "p" },
    task: { type: "string" },
    cwd: { type: "string" },
    model: { type: "string" },
    provider: { type: "string" },
    "base-url": { type: "string" },
    plan: { type: "boolean" },
    allow: { type: "boolean" },
    verify: { type: "boolean" },
    staged: { type: "boolean" },
    base: { type: "string" },
    repro: { type: "string" },
    setup: { type: "boolean" },
    live: { type: "boolean" },
    sandbox: { type: "string" },
    json: { type: "boolean" },
    resume: { type: "string" },
    refresh: { type: "boolean" },
    "key-stdin": { type: "boolean" },
    adapter: { type: "string" },
    factory: { type: "string" },
    "provider-options": { type: "string" },
    config: { type: "string" },
  },
});
if (args.values.version) {
  console.log("OpenAgent 0.3.0");
  process.exit(0);
}
if (args.values.help) {
  console.log(`openagent impact NAME|PATH           Show definitions, references and dependent tests
openagent search QUERY               Find related source excerpts
openagent context QUERY              Preview the retrieval budget and sources
openagent memory search|review|approve|reject|refresh|remove|export
openagent review [--staged | --base REF]  Read-only AI review
openagent debug "problem" [--repro COMMAND]  Reproduce, repair and rerun checks\n`);
  console.log(`openagent doctor [--setup] [--live]   Check setup, save project defaults, optionally test inference (may incur charges)
openagent setup                       Alias for doctor --setup
openagent remember "note"             Save project context for future tasks
openagent memory | forget ID          List or remove notes
openagent report SESSION_ID           Last task report
--verify                              Require passing checks, including for tasks with no observed changes\n`);
  console.log(
    `OpenAgent — terminal coding agent\n\nopenagent                        Start in the current project\nopenagent -p "task"              Run one task and exit\nopenagent models [provider]      Current Models.dev catalogue\nopenagent login PROVIDER         Store an API key in the OS credential store\nopenagent login chatgpt          ChatGPT device sign-in\nopenagent login github-copilot   GitHub device sign-in\nopenagent logout PROVIDER        Remove saved credentials\nopenagent sessions               List this project's sessions\n\n--cwd PATH  --provider ID  --model ID  --base-url URL\n--plan              Read-only planning\n--allow             Explicitly authorize tool mutations in headless mode\n--sandbox host      Explicitly use the host shell (no OS isolation)\n--json              Emit newline-delimited agent events\n--resume ID         Resume a session in this project\n--refresh           Refresh the catalogue\n--key-stdin         Read login API key from stdin without echo\n--adapter PACKAGE   Use an installed AI SDK adapter\n--factory NAME      Adapter factory export\n--provider-options JSON  Native SDK configuration (never put keys here)\n\nKeys: provider environment variable, OPENAGENT_API_KEY, or OS credential store.\nOAuth client registration: OPENAGENT_CHATGPT_CLIENT_ID / OPENAGENT_GITHUB_CLIENT_ID.`,
  );
  process.exit(0);
}

async function hiddenInput(): Promise<string> {
  if (args.values["key-stdin"]) return (await Bun.stdin.text()).trim();
  if (!process.stdin.isTTY) throw new Error("Use --key-stdin to pipe a key, or run login in a terminal.");
  process.stderr.write("API key (hidden): ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const done = (error?: Error) => {
      process.stdin.off("data", data);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write("\n");
      error ? reject(error) : resolve(value.trim());
    };
    const data = (chunk: Buffer) => {
      for (const char of chunk.toString()) {
        if (char === "\u0003") {
          done(new Error("Sign-in cancelled"));
          return;
        }
        if (char === "\r" || char === "\n") {
          done();
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    process.stdin.on("data", data);
  });
}

async function main() {
  const root = resolve(args.values.cwd ?? process.cwd()),
    [command, arg] = args.positionals;
  if (!args.values.print && !args.values.task && ["login", "logout"].includes(command ?? "")) {
    const { Credentials } = await import("./providers/credentials");
    const credentials = new Credentials();
    if (!arg) throw new Error("Specify a provider: openagent login openai");
    if (command === "logout") {
      await credentials.delete(arg);
      console.log(`Signed out of ${arg}.`);
      return;
    }
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    if (arg === "chatgpt" || arg === "github-copilot") {
      const auth = await import("./providers/auth");
      await (arg === "chatgpt" ? auth.chatgptDeviceLogin : auth.githubDeviceLogin)(
        credentials,
        (message) => console.log(message),
        controller.signal,
      );
    } else await credentials.set(arg, { type: "api", key: await hiddenInput() });
    console.log(`Credential saved securely for ${arg}.`);
    return;
  }
  const [
    { Agent },
    { Policy },
    { SessionStore, newSession },
    { Catalogue },
    { resolveModel },
    { Credentials },
  ] = await Promise.all([
    import("./core/agent"),
    import("./core/policy"),
    import("./core/session"),
    import("./providers/catalogue"),
    import("./providers/registry"),
    import("./providers/credentials"),
  ]);
  const store = new SessionStore(),
    catalogue = new Catalogue(),
    credentials = new Credentials();
  startupMark("core-loaded");
  let catalogueLoaded = false;
  const ensureCatalogue = async (force = false) => {
    if (!catalogueLoaded) {
      await catalogue.load();
      catalogueLoaded = true;
    }
    if (force || !catalogue.providers().length || catalogue.stale) await catalogue.refresh();
  };
  const endpointKey = async (provider: string) => {
    const value = process.env.OPENAGENT_API_KEY ?? process.env[`${provider.toUpperCase()}_API_KEY`];
    if (value) return value;
    const saved = await credentials.get(provider).catch(() => null);
    return saved?.type === "api" ? saved.key : undefined;
  };
  if (!args.values.print && !args.values.task && command === "models") {
    if (arg && ["ollama", "lmstudio", "compatible"].includes(arg)) {
      const { listEndpointModels } = await import("./providers/endpoints");
      const models = await listEndpointModels(arg, args.values["base-url"], await endpointKey(arg));
      if (args.values.json) console.log(JSON.stringify({ provider: arg, models }));
      else
        for (const m of models)
          console.log(
            `${arg}/${m.id}\t${m.context ?? "unknown"} context\t${m.tools === false ? "no tools" : m.tools ? "tools" : "tool support unverified"}`,
          );
      return;
    }
    await ensureCatalogue(args.values.refresh);
    if (args.values.json)
      console.log(
        JSON.stringify({
          updatedAt: catalogue.updatedAt,
          stale: catalogue.stale,
          models: catalogue.models(arg),
        }),
      );
    else {
      console.log(
        `Models.dev · ${catalogue.stale ? "STALE cache" : "current"} · ${new Date(catalogue.updatedAt).toISOString()}`,
      );
      for (const m of catalogue.models(arg))
        console.log(
          `${m.provider}/${m.id}\t${m.context.toLocaleString()} context\t$${m.cost.input ?? "?"}/$${m.cost.output ?? "?"} per M\t${m.tools ? "tools" : "no tools"}`,
        );
    }
    return;
  }
  if (!args.values.print && !args.values.task && command === "sessions") {
    for (const s of await store.list(root)) console.log(`${s.id}\t${s.title}\t${s.updatedAt}`);
    return;
  }
  const session = args.values.resume ? await store.load(args.values.resume, root) : undefined;
  const project = new Project(root, store.directory);
  const subcommand = !args.values.print && !args.values.task ? command : undefined;
  const argument = args.positionals.slice(1).join(" ");
  const inspect = async (
    name: string,
    query: string,
    workspace: Workspace,
    history?: typeof session,
    limit?: number,
  ) => {
    if (name === "context") {
      const { retrieve } = await import("./intelligence/context");
      return !query && history?.lastContext
        ? history.lastContext
        : (await retrieve(workspace, project, query, history, limit)).summary;
    }
    if (!query) throw new Error("Provide a symbol, path or search query.");
    const { indexFor } = await import("./intelligence/indexer");
    const index = await indexFor(workspace).refresh();
    return name === "impact" ? index.impact(query) : index.search(query);
  };
  if (subcommand && ["context", "impact", "search"].includes(subcommand)) {
    const result = await inspect(subcommand, argument, new Workspace(root), session);
    console.log(JSON.stringify(result, null, args.values.json ? 0 : 2));
    return;
  }
  if (subcommand && ["remember", "memory", "forget"].includes(subcommand)) {
    const result = await manageMemory(project, store, subcommand, argument);
    console.log(
      args.values.json || argument === "export"
        ? JSON.stringify(typeof result === "string" ? { message: result } : result)
        : showMemory(result),
    );
    return;
  }
  if ((args.values.base || args.values.staged) && subcommand !== "review")
    throw new Error("--base and --staged require review.");
  if (args.values.repro && subcommand !== "debug") throw new Error("--repro requires debug.");
  if (subcommand === "debug" && (args.values.plan || !argument))
    throw new Error('Use openagent debug "problem" in Build mode.');
  if (subcommand === "report") {
    const report = (arg ? await store.load(arg, root) : session)?.lastReport;
    if (!report) throw new Error("No report found. Use openagent report SESSION_ID.");
    console.log(args.values.json ? JSON.stringify(report) : formatReport(report));
    return;
  }
  const diagnostic = subcommand === "doctor" || subcommand === "setup";
  if (!diagnostic && (args.values.live || args.values.setup))
    throw new Error("Use openagent doctor --setup or --live.");
  if (args.values.plan && args.values.verify) throw new Error("--verify requires Build mode.");
  const defaults = await project.defaults();
  const provider =
    args.values.provider ??
    session?.selection?.provider ??
    process.env.OPENAGENT_PROVIDER ??
    defaults?.provider ??
    "openai";
  const prior = session?.selection?.provider === provider ? session.selection : undefined;
  const saved = defaults?.provider === provider ? defaults : undefined;
  let selection: import("./providers/registry").Selection = {
    provider,
    model: args.values.model ?? prior?.model ?? process.env.OPENAGENT_MODEL ?? saved?.model ?? "",
    baseURL: args.values["base-url"] ?? (prior ? prior.baseURL : saved?.baseURL),
    adapter: args.values.adapter ?? prior?.adapter,
    factory: args.values.factory ?? prior?.factory,
    options: args.values["provider-options"] ? JSON.parse(args.values["provider-options"]) : undefined,
  };
  const sandbox = args.values.sandbox ?? "workspace";
  if (!["host", "restricted", "workspace", "readonly"].includes(sandbox))
    throw new Error("--sandbox must be host, workspace or readonly.");
  let runtime: import("./integrations/runtime").Runtime | undefined;
  const resolveSelection = async (signal?: AbortSignal) => {
    const local = ["ollama", "lmstudio", "compatible"].includes(selection.provider);
    if (!selection.baseURL && !local) await ensureCatalogue();
    signal?.throwIfAborted();
    if (!selection.model) {
      if (local) {
        const { listEndpointModels } = await import("./providers/endpoints");
        const models = await listEndpointModels(
          selection.provider,
          selection.baseURL,
          await endpointKey(selection.provider),
        );
        selection.model =
          models.find((m) => m.tools === true)?.id ?? models.find((m) => m.tools !== false)?.id ?? "";
      } else {
        selection.model =
          catalogue
            .models(selection.provider)
            .filter((m) => m.tools && m.status !== "deprecated")
            .sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? ""))[0]?.id ?? "";
      }
      if (!selection.model)
        throw new Error(`No tool-capable model found for ${selection.provider}. Choose --model.`);
    }
    return resolveModel(selection, catalogue, credentials);
  };
  const reviewChanges = async (options: import("./review/reviewer").ReviewOptions) => {
    const { changes, review } = await import("./review/reviewer");
    const { files, skipped } = await changes(new Workspace(root), options);
    const findings = files.length ? await review((await resolveSelection()).model, files) : [];
    return { files: files.map((f) => f.path), skipped, findings };
  };
  if (subcommand === "review") {
    const { formatReview } = await import("./review/reviewer");
    const result = await reviewChanges({ base: args.values.base, staged: args.values.staged });
    console.log(args.values.json ? JSON.stringify(result) : formatReview(result));
    if (result.skipped && !result.files.length) process.exitCode = 1;
    return;
  }
  if (diagnostic) {
    const { doctor } = await import("./doctor");
    const setup = Boolean(args.values.setup || subcommand === "setup");
    const result = await doctor({
      project,
      selection,
      setup,
      live: Boolean(args.values.live),
      plan: Boolean(args.values.plan),
      config: args.values.config,
      level: sandbox as import("./integrations/sandbox").SandboxLevel,
      resolve: async () => {
        if (setup && args.values["key-stdin"])
          await credentials.set(selection.provider, { type: "api", key: await hiddenInput() });
        try {
          return await resolveSelection();
        } catch (error) {
          if (
            !setup ||
            !process.stdin.isTTY ||
            args.values.json ||
            !(error instanceof Error && error.message.startsWith("No API key"))
          )
            throw error;
          await credentials.set(selection.provider, { type: "api", key: await hiddenInput() });
          return resolveSelection();
        }
      },
    });
    console.log(
      args.values.json
        ? JSON.stringify(result)
        : result.checks.map((c) => `[${c.status}] ${c.name} · ${c.detail}`).join("\n"),
    );
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const agent = new Agent({
    root,
    policy: new Policy(args.values.plan ? "plan" : "build", args.values.allow ? "auto" : "prompt"),
    sandbox: args.values.sandbox === "host" ? "host" : "restricted",
    store,
    session,
    requireVerification: args.values.verify,
    prepareRun: async (signal) => {
      const resolved = await resolveSelection(signal);
      signal?.throwIfAborted();
      agent.model = resolved.model;
      const rates = resolved.info?.cost;
      agent.options.prices =
        typeof rates?.input === "number" && typeof rates.output === "number"
          ? { input: rates.input, output: rates.output }
          : undefined;
      agent.options.contextLimit = resolved.info?.context;
      agent.session.selection = {
        provider: selection.provider,
        model: selection.model,
        baseURL: selection.baseURL,
        adapter: selection.adapter,
        factory: selection.factory,
      };
      if (!runtime) {
        const { Runtime } = await import("./integrations/runtime");
        runtime = new Runtime(
          agent,
          sandbox as import("./integrations/sandbox").SandboxLevel,
          args.values.config,
        );
      }
      signal?.throwIfAborted();
      await runtime.initialize(signal);
    },
    emit: (e) => {
      if (args.values.json) {
        process.stdout.write(`${JSON.stringify(e)}\n`);
        return;
      }
      if (e.type === "text") process.stdout.write(e.text);
      else if (e.type === "report") console.error(`\n${formatReport(e.report)}`);
      else if (e.type === "tool-call") console.error(`\n→ ${e.tool} ${JSON.stringify(e.input)}`);
      else if (e.type === "tool-result") console.error(`← ${e.tool} ${JSON.stringify(e.output)}`);
      else if (e.type === "error" || e.type === "tool-error") console.error(e.error);
      else if (e.type === "output") process.stderr.write(e.text);
    },
  });
  process.on("SIGINT", () => agent.abort());
  const task = args.values.task ?? args.positionals.join(" ");
  if (args.values.print || args.values.task || subcommand === "debug") {
    if (!task) throw new Error('Provide a task: openagent -p "your task"');
    try {
      if (subcommand === "debug") await agent.run(argument, { repro: args.values.repro });
      else await agent.run(task);
      if (!args.values.json) console.log();
    } finally {
      await runtime?.close();
    }
    return;
  }
  if (!process.stdin.isTTY)
    throw new Error('Interactive mode needs a terminal. Use openagent -p "task" for headless mode.');
  const [branch, { startTui }] = await Promise.all([
    Bun.$`git -C ${root} branch --show-current`.quiet().nothrow().text(),
    import("./ui/app"),
  ]);
  startupMark("branch-loaded");
  startupMark("ui-loaded");
  const getRuntime = async () => {
    if (!runtime) {
      const { Runtime } = await import("./integrations/runtime");
      runtime = new Runtime(
        agent,
        sandbox as import("./integrations/sandbox").SandboxLevel,
        args.values.config,
      );
    }
    return runtime;
  };
  const profiles = new Map<string, import("./providers/registry").Selection>([
    [selection.provider, { ...selection }],
  ]);
  await startTui({
    agent,
    modelLabel: `${selection.provider}/${selection.model || "select a model"}`,
    branch: branch.trim(),
    onExit: () => {
      void runtime?.close();
    },
    onCommand: async (command, arg, ui) => {
      if (["remember", "memory", "forget"].includes(command)) {
        const result = await manageMemory(project, store, command, arg, agent.session);
        return arg === "export" ? JSON.stringify(result, null, 2) : showMemory(result);
      }
      if (["context", "impact", "search"].includes(command)) {
        const result = await inspect(
          command,
          arg,
          agent.workspace,
          agent.session,
          agent.options.contextLimit,
        );
        if ("budget" in result) return (await import("./intelligence/context")).formatContext(result);
        return JSON.stringify(result, null, 2);
      }
      if (command === "debug") {
        if (!arg || agent.options.policy.mode !== "build")
          throw new Error("Use /debug <problem> in Build mode.");
        await agent.run(arg, {});
        return;
      }
      if (command === "review") {
        const { formatReview } = await import("./review/reviewer");
        return formatReview(
          await reviewChanges(
            arg === "--staged" ? { staged: true } : { base: arg.replace(/^--base\s+/, "") || undefined },
          ),
        );
      }
      if (command === "report")
        return agent.session.lastReport
          ? formatReport(agent.session.lastReport)
          : "No task report in this session.";
      if (command === "new") {
        await agent.save();
        agent.options.policy.clearGrants();
        agent.session = newSession(root);
        agent.workspace.changes = agent.session.changes;
        ui.refresh();
        return "Started a new session.";
      }
      if (command === "sessions" || command === "resume") {
        const sessions = await store.list(root);
        if (!sessions.length) return "No saved sessions in this project.";
        const id =
          arg ||
          (await ui.choose(
            "Resume session",
            "Sessions are bound to this project",
            sessions.map((s) => ({ name: `${s.title} · ${s.updatedAt.slice(0, 10)}`, value: s.id })),
          ));
        if (id === "deny") return;
        await agent.save();
        agent.session = await store.load(id, root);
        agent.options.policy.clearGrants();
        agent.workspace.changes = agent.session.changes;
        if (agent.session.selection) selection = { ...agent.session.selection };
        ui.refresh();
        return `Resumed ${agent.session.title}.`;
      }
      if (command === "delete-session") {
        const id = arg || agent.session.id;
        const decision = await ui.choose("Delete session?", id, [
          { name: "Delete saved history", value: "delete" },
          { name: "Cancel", value: "deny" },
        ]);
        if (decision === "delete") {
          await store.delete(id, root);
          if (id === agent.session.id) {
            agent.options.policy.clearGrants();
            agent.session = newSession(root);
            agent.workspace.changes = agent.session.changes;
          }
          ui.refresh();
          return "Session deleted.";
        }
        return;
      }
      if (command === "map") {
        const { projectMap } = await import("./core/context");
        return projectMap(agent.workspace);
      }
      if (command === "checkpoint") {
        const point = (await getRuntime()).checkpoint(arg || "Manual checkpoint");
        await agent.save();
        return `Checkpoint ${point.id} created.`;
      }
      if (command === "undo" || command === "checkpoints") {
        const power = await getRuntime();
        let id = arg;
        if (command === "checkpoints") {
          const entries = agent.session.checkpoints ?? [];
          if (!entries.length) return "No checkpoints yet.";
          id = await ui.choose(
            "Restore checkpoint",
            "Refuses to overwrite later external changes",
            entries.map((p) => ({ name: p.label, value: p.id })),
          );
          if (id === "deny") return;
        }
        const result = await power.restore(id);
        return `Restored ${result.checkpoint}: ${result.files.join(", ") || "no file changes"}.`;
      }
      if (command === "compact") {
        await agent.options.prepareRun?.();
        await agent.compact();
        ui.refresh();
        return "Conversation compacted; latest exchange retained.";
      }
      if (command === "skills" || command === "agents") {
        const ext = (await getRuntime()).extensions;
        await ext.discover();
        return command === "skills"
          ? ext.skills.map((s) => `${s.name} · ${s.description}`).join("\n") || "No project skills found."
          : ext.agents.map((a) => `${a.name} · ${a.mode} · ${a.description}`).join("\n") ||
              "No custom agents found.";
      }
      if (command === "refresh") {
        await ensureCatalogue(true);
        return `Models.dev refreshed: ${catalogue.providers().length} providers.`;
      }
      if (command === "models" || command === "model") {
        if (arg) {
          const split = arg.indexOf("/");
          if (split < 1) throw new Error("Use /model provider/model-id");
          const provider = arg.slice(0, split);
          profiles.set(selection.provider, { ...selection });
          selection = {
            ...(profiles.get(provider) ?? {}),
            provider,
            model: arg.slice(split + 1),
            baseURL: profiles.get(provider)?.baseURL,
          };
        } else {
          await ensureCatalogue().catch(() => {});
          profiles.set(selection.provider, { ...selection });
          const extra = [
            { name: "Ollama (local)", value: "ollama" },
            { name: "LM Studio (local)", value: "lmstudio" },
            ...(profiles.has("compatible")
              ? [{ name: "Configured compatible endpoint", value: "compatible" }]
              : []),
          ];
          const provider = await ui.choose(
            "Choose provider",
            `Models.dev · ${catalogue.stale ? "stale cache" : "current"}`,
            [
              ...catalogue
                .providers()
                .filter((p) => !["ollama", "lmstudio", "compatible"].includes(p.id))
                .map((p) => ({ name: p.name, value: p.id, description: p.id })),
              ...extra,
            ],
          );
          if (provider === "deny") return;
          if (["ollama", "lmstudio", "compatible"].includes(provider)) {
            const { listEndpointModels } = await import("./providers/endpoints"),
              profile = profiles.get(provider),
              models = await listEndpointModels(provider, profile?.baseURL, await endpointKey(provider));
            const model = await ui.choose(
              "Choose model",
              `${provider} · metadata from the configured server`,
              models
                .filter((m) => m.tools !== false)
                .map((m) => ({
                  name: `${m.name} · ${m.context ?? "unknown"} context${m.tools === undefined ? " · tools unverified" : ""}`,
                  value: m.id,
                })),
            );
            if (model === "deny") return;
            selection = { ...profile, provider, model };
          } else {
            const models = catalogue.models(provider).filter((m) => m.tools && m.status !== "deprecated");
            const model = await ui.choose(
              "Choose model",
              `${provider} · prices per million tokens`,
              models.map((m) => ({
                name: `${m.name} · ${m.context.toLocaleString()} · $${m.cost.input ?? "?"}/$${m.cost.output ?? "?"}`,
                value: m.id,
                description: m.id,
              })),
            );
            if (model === "deny") return;
            selection = { provider, model };
          }
        }
        agent.session.selection = {
          provider: selection.provider,
          model: selection.model,
          baseURL: selection.baseURL,
          adapter: selection.adapter,
          factory: selection.factory,
        };
        await agent.save();
        return `Selected ${selection.provider}/${selection.model}; conversation retained.`;
      }
      if (command === "usage")
        return `${agent.session.usage.inputTokens} input · ${agent.session.usage.outputTokens} output · $${agent.session.usage.cost.toFixed(5)} estimated.`;
      throw new Error(`Unknown command: /${command}`);
    },
  });
}
main().catch(async (error) => {
  const { errorMessage } = await import("./core/events");
  console.error(errorMessage(error));
  process.exitCode = 1;
});
