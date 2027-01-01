import { setTimeout as delay } from "node:timers/promises";
import { registerSecret } from "../core/events";
import type { Credential, Credentials } from "./credentials";

async function json(response: Response): Promise<any> {
  if (!response.ok)
    throw new Error(
      `Authentication failed: HTTP ${response.status}. Check your account permissions and try again.`,
    );
  return response.json();
}
const headers = {
  Accept: "application/json",
  "Content-Type": "application/json",
  "User-Agent": "OpenAgent/0.2.0",
};
export async function githubDeviceLogin(
  credentials: Credentials,
  announce: (message: string) => void,
  signal: AbortSignal,
  options: { baseURL?: string; clientId?: string; minimumIntervalMs?: number } = {},
) {
  const base = options.baseURL ?? "https://github.com",
    clientId = options.clientId ?? process.env.OPENAGENT_GITHUB_CLIENT_ID;
  if (!clientId)
    throw new Error(
      "Set OPENAGENT_GITHUB_CLIENT_ID to your registered OAuth app client ID with device flow enabled, then run openagent login github-copilot. Alternatively set COPILOT_GITHUB_TOKEN.",
    );
  const device = await json(
    await fetch(`${base}/login/device/code`, {
      method: "POST",
      headers,
      body: JSON.stringify({ client_id: clientId, scope: "read:user offline_access" }),
      signal,
    }),
  );
  if (!device.device_code || !device.user_code || !device.verification_uri)
    throw new Error("Invalid GitHub device authorization response.");
  registerSecret(device.device_code);
  announce(
    `Open ${device.verification_uri} and enter ${device.user_code}. Complete this only if you started this OpenAgent sign-in.`,
  );
  let interval = Math.max(options.minimumIntervalMs ?? 1000, Number(device.interval ?? 5) * 1000);
  const deadline = Date.now() + Math.min(900, Number(device.expires_in ?? 900)) * 1000;
  while (Date.now() < deadline) {
    await delay(interval, undefined, { signal });
    const token = await json(
      await fetch(`${base}/login/oauth/access_token`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          client_id: clientId,
          device_code: device.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }),
        signal,
      }),
    );
    if (token.access_token) {
      await credentials.set("github-copilot", {
        type: "oauth",
        access: token.access_token,
        refresh: token.refresh_token,
        expiresAt: token.expires_in ? Date.now() + Number(token.expires_in) * 1000 : 0,
        clientId,
      });
      return;
    }
    if (token.error === "slow_down") {
      interval += 5000;
      continue;
    }
    if (token.error !== "authorization_pending")
      throw new Error(`GitHub sign-in failed: ${token.error ?? "invalid response"}.`);
  }
  throw new Error("GitHub sign-in expired. Run login again.");
}

export async function chatgptDeviceLogin(
  credentials: Credentials,
  announce: (message: string) => void,
  signal: AbortSignal,
  options: { issuer?: string; clientId?: string; minimumIntervalMs?: number } = {},
) {
  const issuer = options.issuer ?? "https://auth.openai.com",
    clientId = options.clientId ?? process.env.OPENAGENT_CHATGPT_CLIENT_ID;
  if (!clientId)
    throw new Error(
      "Set OPENAGENT_CHATGPT_CLIENT_ID to an authorized ChatGPT/Codex OAuth client ID, then run openagent login chatgpt. OpenAgent does not impersonate another application's OAuth identity.",
    );
  const device = await json(
    await fetch(`${issuer}/api/accounts/deviceauth/usercode`, {
      method: "POST",
      headers,
      body: JSON.stringify({ client_id: clientId }),
      signal,
    }),
  );
  if (!device.device_auth_id || !(device.user_code ?? device.usercode))
    throw new Error("Invalid ChatGPT device authorization response.");
  const code = device.user_code ?? device.usercode;
  registerSecret(device.device_auth_id);
  announce(`Open ${issuer}/codex/device and enter ${code}. Device login must be enabled for your account.`);
  const deadline = Date.now() + 900_000,
    interval = Math.max(options.minimumIntervalMs ?? 1000, Number(device.interval ?? 5) * 1000);
  while (Date.now() < deadline) {
    await delay(interval, undefined, { signal });
    const response = await fetch(`${issuer}/api/accounts/deviceauth/token`, {
      method: "POST",
      headers,
      body: JSON.stringify({ device_auth_id: device.device_auth_id, user_code: code }),
      signal,
    });
    if ([403, 404].includes(response.status)) continue;
    const codeResponse = await json(response);
    if (!codeResponse.authorization_code || !codeResponse.code_verifier)
      throw new Error("Invalid ChatGPT authorization exchange.");
    const tokens = await json(
      await fetch(`${issuer}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: codeResponse.authorization_code,
          code_verifier: codeResponse.code_verifier,
          redirect_uri: `${issuer}/deviceauth/callback`,
        }),
        signal,
      }),
    );
    await credentials.set("chatgpt", tokenCredential(tokens, clientId));
    return;
  }
  throw new Error("ChatGPT sign-in expired. Run login again.");
}
function tokenCredential(tokens: any, clientId: string): Credential {
  if (typeof tokens.access_token !== "string")
    throw new Error("Authentication response is missing an access token.");
  let claims: any = {};
  try {
    claims = JSON.parse(Buffer.from(tokens.id_token?.split(".")[1] ?? "", "base64url").toString());
  } catch {
    /* Account ID may be absent. */
  }
  return {
    type: "oauth",
    access: tokens.access_token,
    refresh: tokens.refresh_token,
    expiresAt: Date.now() + Number(tokens.expires_in ?? 3600) * 1000,
    accountId: claims["https://api.openai.com/auth"]?.chatgpt_account_id,
    clientId,
  };
}
export async function refreshChatgpt(credentials: Credentials, credential: Credential): Promise<Credential> {
  if (credential.type !== "oauth") throw new Error("ChatGPT requires OAuth login.");
  if (credential.expiresAt > Date.now() + 60_000) return credential;
  if (!credential.refresh || !credential.clientId) throw new Error("ChatGPT session expired; sign in again.");
  const tokens = await json(
    await fetch("https://auth.openai.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: credential.clientId,
        refresh_token: credential.refresh,
      }),
      signal: AbortSignal.timeout(15_000),
    }),
  );
  const updated = tokenCredential(
    { ...tokens, refresh_token: tokens.refresh_token ?? credential.refresh },
    credential.clientId,
  );
  if (updated.type === "oauth") updated.accountId = updated.accountId ?? credential.accountId;
  await credentials.set("chatgpt", updated);
  return updated;
}
export async function copilotToken(githubToken: string): Promise<{ key: string; baseURL: string }> {
  registerSecret(githubToken);
  const response = await fetch("https://api.github.com/copilot_internal/v2/token", {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${githubToken}`,
      "User-Agent": "OpenAgent/0.2.0",
    },
    signal: AbortSignal.timeout(15_000),
  });
  const token = await json(response);
  if (typeof token.token !== "string")
    throw new Error("Copilot entitlement token missing; check your subscription and OAuth app access.");
  registerSecret(token.token);
  const baseURL = token.endpoints?.api ?? "https://api.githubcopilot.com";
  if (new URL(baseURL).protocol !== "https:" || !new URL(baseURL).hostname.endsWith("githubcopilot.com"))
    throw new Error("Untrusted Copilot API endpoint.");
  return { key: token.token, baseURL };
}
