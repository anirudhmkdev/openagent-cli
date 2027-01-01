import { secrets } from "bun";
import { registerSecret } from "../core/events";
export type Credential =
  | { type: "api"; key: string }
  | {
      type: "oauth";
      access: string;
      refresh?: string;
      expiresAt: number;
      accountId?: string;
      clientId?: string;
    };
export type SecretStore = {
  get: (options: { service: string; name: string }) => Promise<string | null>;
  set: (options: { service: string; name: string; value: string }) => Promise<unknown>;
  delete: (options: { service: string; name: string }) => Promise<unknown>;
};
export class Credentials {
  constructor(private backend: SecretStore = secrets) {}
  async get(provider: string): Promise<Credential | null> {
    let text: string | null;
    try {
      text = await this.backend.get({ service: "OpenAgent", name: provider });
    } catch {
      throw new Error(
        "OS credential store unavailable. Unlock your keychain or use an ephemeral provider API key environment variable.",
      );
    }
    if (!text) return null;
    let credential: Credential;
    try {
      credential = JSON.parse(text);
    } catch {
      throw new Error(`Invalid saved credential for ${provider}; sign in again.`);
    }
    if (credential.type === "api" && typeof credential.key === "string") registerSecret(credential.key);
    else if (credential.type === "oauth" && typeof credential.access === "string") {
      registerSecret(credential.access);
      if (credential.refresh) registerSecret(credential.refresh);
    } else throw new Error(`Invalid saved credential for ${provider}; sign in again.`);
    return credential;
  }
  async set(provider: string, credential: Credential) {
    if (credential.type === "api") {
      if (!credential.key.trim()) throw new Error("API key cannot be empty.");
      registerSecret(credential.key);
    } else {
      registerSecret(credential.access);
      if (credential.refresh) registerSecret(credential.refresh);
    }
    try {
      const value = JSON.stringify(credential);
      await this.backend.set({ service: "OpenAgent", name: provider, value });
      if ((await this.backend.get({ service: "OpenAgent", name: provider })) !== value)
        throw new Error("Credential verification failed.");
    } catch {
      throw new Error("Could not save credential in OS credential store. No plaintext fallback was written.");
    }
  }
  async delete(provider: string) {
    await this.backend.delete({ service: "OpenAgent", name: provider });
  }
}
