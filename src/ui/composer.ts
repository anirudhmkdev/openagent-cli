export function shouldAttachPaste(text: string): boolean {
  if (text.length > 1000) return true;
  return text.split("\n").length > 6;
}
export function makePastePlaceholder(id: number, text: string): string {
  const lines = text.split("\n").length;
  return `[Pasted text #${id}: ${lines} lines, ${text.length} chars]`;
}
export function expandPastePlaceholders(text: string, attachments: ReadonlyMap<number, string>): string {
  return text.replace(
    /\[Pasted text #(\d+):[^\]]*\]/g,
    (match, raw) => attachments.get(Number(raw)) ?? match,
  );
}
export class PromptHistory {
  private entries: string[];
  private index = -1;
  private draft = "";
  constructor(initial: string[] = []) {
    this.entries = initial.filter((entry) => entry.trim()).slice(-100);
  }
  add(text: string) {
    if (!text.trim()) return;
    if (this.entries.at(-1) !== text) this.entries.push(text);
    if (this.entries.length > 100) this.entries.splice(0, this.entries.length - 100);
    this.index = -1;
    this.draft = "";
  }
  get size() {
    return this.entries.length;
  }
  get browsing() {
    return this.index !== -1;
  }
  reset() {
    this.index = -1;
    this.draft = "";
  }
  previous(current: string): string | undefined {
    if (!this.entries.length) return undefined;
    if (this.index === -1) {
      this.draft = current;
      this.index = this.entries.length - 1;
    } else if (this.index > 0) this.index--;
    return this.entries[this.index];
  }
  next(): string | undefined {
    if (this.index === -1) return undefined;
    if (this.index < this.entries.length - 1) {
      this.index++;
      return this.entries[this.index];
    }
    this.index = -1;
    return this.draft;
  }
}
