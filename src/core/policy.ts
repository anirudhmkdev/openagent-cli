import { abortable } from "./async";
import type { Action, Decision, Mode } from "./events";

export type PermissionLevel = "prompt" | "auto" | "deny";
export class Policy {
  beforeAction?: (action: Action) => Promise<void>;
  private grants = new Set<string>();
  private pending = Promise.resolve();
  constructor(
    public mode: Mode = "build",
    public level: PermissionLevel = "prompt",
    public prompt?: (action: Action) => Promise<Decision>,
  ) {}

  async authorize(action: Action, signal?: AbortSignal): Promise<void> {
    await this.approve(action, signal);
    signal?.throwIfAborted();
    if (action.kind !== "read" && action.kind !== "network") await this.beforeAction?.(action);
    signal?.throwIfAborted();
  }
  private async approve(action: Action, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (action.kind === "read") return;
    if (this.mode === "plan" && action.kind !== "network")
      throw new Error(`Plan mode blocks ${action.tool}; switch to Build to make changes.`);
    const key = JSON.stringify(action);
    if (this.level === "deny") throw new Error(`Permission denied: ${action.tool} ${action.target}`);
    if (this.level === "auto" || this.grants.has(key)) return;
    if (!this.prompt)
      throw new Error(
        `Permission required: ${action.tool} ${action.target}. Use --allow or an interactive terminal.`,
      );
    // Serialize prompts so concurrent tool calls cannot overwrite each other's approval dialog.
    const previous = this.pending;
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.pending = previous.then(() => turn);
    try {
      await abortable(previous, signal);
      signal?.throwIfAborted();
      if (this.grants.has(key)) return;
      const answer = await abortable(this.prompt(action), signal);
      signal?.throwIfAborted();
      if (answer === "deny") throw new Error(`Permission denied: ${action.tool} ${action.target}`);
      if (answer === "always") this.grants.add(key);
    } finally {
      release();
    }
  }
  clearGrants() {
    this.grants.clear();
  }
}
