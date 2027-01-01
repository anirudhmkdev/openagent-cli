/** Provider settings may be persisted; credentials belong only in the vault/environment. */
export function validateProviderOptions(value: unknown, headers = false, seen = new WeakSet<object>()): void {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw new Error("Provider options cannot contain cycles.");
  seen.add(value);
  for (const [name, child] of Object.entries(value)) {
    if (
      /^(?:api[-_]?key|access[-_]?key[-_]?id|secret[-_]?access[-_]?key|authorization|password|token|access[-_]?token|refresh[-_]?token|session[-_]?token|token[-_]?provider|credentials|secret|client[-_]?secret|cookie)$/i.test(
        name,
      ) ||
      (headers && /key|token|auth|cookie|password|secret|signature/i.test(name))
    )
      throw new Error(
        "Use secure login or provider environment variables; credentials cannot be supplied in provider options.",
      );
    if (/url$|endpoint$/i.test(name) && typeof child === "string") {
      let url: URL;
      try {
        url = new URL(child);
      } catch {
        throw new Error(`Invalid provider endpoint option ${name}.`);
      }
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        [...url.searchParams.keys()].some((k) => /key|token|secret|password|signature|authorization/i.test(k))
      )
        throw new Error("Use secure login; provider endpoint options cannot embed credentials.");
    }
    validateProviderOptions(child, headers || name.toLowerCase() === "headers", seen);
  }
  seen.delete(value);
}
