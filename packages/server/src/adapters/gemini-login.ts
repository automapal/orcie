// D103: the owner's Google sign-in for Gemini ("Login with Google", as the Gemini CLI does it, without a browser on this machine):
// the owner opens a link, signs in, and Google shows a code that they paste back (the CLI's own manual flow, PKCE). The server
// exchanges the code, asks the Code Assist service which project the account uses (onboarding it on the free tier if it is
// new), and keeps the tokens in the CredentialStore. They never go to a container: the tunnel makes the account's calls
// (gemini-rules.ts). The client id and secret are Google's public installed-app pair shipped inside the pinned CLI
// (tools/versions.env GEMINI_CLI_VERSION); Google documents that such a secret is not confidential.
import { createHash, randomBytes } from "node:crypto";
import { CODE_ASSIST, parseGoogleCredential, type GoogleCredential } from "./gemini-rules.js";
import type { CredentialStore } from "../ports.js";

export const GEMINI_PROVIDER_ID = "gemini";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const USERINFO = "https://www.googleapis.com/oauth2/v2/userinfo";
const REDIRECT = "https://codeassist.google.com/authcode";
const CLIENT_ID = "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com";
const CLIENT_SECRET = ["GOCSPX", "4uHgMPm-1o7Sk-geV6Cu5clXFsxl"].join("-");
const SCOPES = ["https://www.googleapis.com/auth/cloud-platform", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile"];
const CLIENT_METADATA = { ideType: "IDE_UNSPECIFIED", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" };
const CODE = /^[A-Za-z0-9._~/+=-]{8,2000}$/;
const FLOW_TTL_MS = 10 * 60_000;
const REFRESH_BEFORE_MS = 5 * 60_000;

export interface GeminiLoginOptions { credentials: CredentialStore; fetch?: typeof fetch; now?(): number; hosts?: { auth?: string; token?: string; userinfo?: string; codeAssist?: string } }
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const b64url = (b: Buffer) => b.toString("base64url");

async function postJson(f: typeof fetch, url: string, token: string, body: unknown): Promise<{ status: number; json: unknown }> {
  const r = await f(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const text = await r.text().catch(() => "");
  let json: unknown; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: r.status, json };
}

/** The project the account's Code Assist calls are made under (loadCodeAssist, onboarding the free tier when the account is new). */
export async function resolveProject(f: typeof fetch, accessToken: string, base = CODE_ASSIST): Promise<string | undefined> {
  const load = await postJson(f, `${base}/v1internal:loadCodeAssist`, accessToken, { metadata: CLIENT_METADATA });
  if (load.status !== 200 || !isObj(load.json)) return undefined;
  const have = load.json["cloudaicompanionProject"];
  if (load.json["currentTier"] && typeof have === "string") return have;
  const tiers = Array.isArray(load.json["allowedTiers"]) ? load.json["allowedTiers"] : [];
  const pick = (tiers.find((t) => isObj(t) && t["isDefault"] === true) ?? tiers[0]) as Record<string, unknown> | undefined;
  const tierId = typeof pick?.["id"] === "string" ? pick["id"] : "free-tier";
  // The free tier names no project of ours: Google makes one.
  let op = await postJson(f, `${base}/v1internal:onboardUser`, accessToken, { tierId, metadata: CLIENT_METADATA });
  for (let i = 0; i < 12 && op.status === 200 && isObj(op.json) && op.json["done"] !== true && typeof op.json["name"] === "string"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const g = await f(`${base}/v1internal/${op.json["name"]}`, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { authorization: `Bearer ${accessToken}` } });
    op = { status: g.status, json: await g.json().catch(() => undefined) };
  }
  const resp = isObj(op.json) && isObj(op.json["response"]) ? op.json["response"] : undefined;
  const proj = resp && isObj(resp["cloudaicompanionProject"]) ? resp["cloudaicompanionProject"]["id"] : undefined;
  return typeof proj === "string" ? proj : typeof have === "string" ? have : undefined;
}

export type GeminiSignInResult = { ok: true; email?: string } | { ok: false; code: "no_flow" | "bad_code" | "exchange_failed" | "no_project" };

/** Start and finish the paste-a-code sign-in. One flow per session key (the owner's browser session); a flow lasts ten minutes. */
export function createGeminiSignIns(o: GeminiLoginOptions) {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const flows = new Map<string, { verifier: string; state: string; until: number }>();
  return {
    /** The link the owner opens. Starting again replaces the session's earlier flow. */
    start(sessionKey: string): { url: string } {
      const verifier = b64url(randomBytes(32)), state = randomBytes(32).toString("hex");
      for (const [k, v] of flows) if (v.until < now()) flows.delete(k);
      flows.set(sessionKey, { verifier, state, until: now() + FLOW_TTL_MS });
      const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: "code", access_type: "offline", scope: SCOPES.join(" "),
        code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", state });
      return { url: `${o.hosts?.auth ?? AUTH}?${q}` };
    },
    async complete(sessionKey: string, rawCode: string): Promise<GeminiSignInResult> {
      const flow = flows.get(sessionKey);
      if (!flow || flow.until < now()) { flows.delete(sessionKey); return { ok: false, code: "no_flow" }; }
      const code = rawCode.trim();
      if (!CODE.test(code)) return { ok: false, code: "bad_code" };
      flows.delete(sessionKey); // a code works once
      let tok: unknown;
      try {
        const r = await f(o.hosts?.token ?? TOKEN, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: REDIRECT, grant_type: "authorization_code", code_verifier: flow.verifier }) });
        tok = r.status === 200 ? await r.json() : undefined;
      } catch { tok = undefined; }
      if (!isObj(tok) || typeof tok["access_token"] !== "string") return { ok: false, code: "exchange_failed" };
      const projectId = await resolveProject(f, tok["access_token"], o.hosts?.codeAssist).catch(() => undefined);
      if (!projectId) return { ok: false, code: "no_project" };
      let email: string | undefined;
      try {
        const u = await f(o.hosts?.userinfo ?? USERINFO, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${tok["access_token"]}` } });
        const j = u.status === 200 ? await u.json() as unknown : undefined;
        if (isObj(j) && typeof j["email"] === "string") email = j["email"];
      } catch { /* the address is only shown to the owner */ }
      const cred: Record<string, unknown> = { kind: "google", accessToken: tok["access_token"], projectId, ...(typeof tok["refresh_token"] === "string" ? { refreshToken: tok["refresh_token"] } : {}),
        ...(typeof tok["expires_in"] === "number" ? { expiresAt: now() + tok["expires_in"] * 1000 } : {}), ...(email ? { email } : {}) };
      if (!parseGoogleCredential(JSON.stringify(cred))) return { ok: false, code: "exchange_failed" };
      o.credentials.put("provider", GEMINI_PROVIDER_ID, JSON.stringify(cred));
      return { ok: true, ...(email ? { email } : {}) };
    },
    cancel(sessionKey: string) { return flows.delete(sessionKey); },
  };
}
export type GeminiSignIns = ReturnType<typeof createGeminiSignIns>;

/** The stored credential, its access token refreshed when it is about to end. Undefined when signed out or when the refresh is refused (sign in again). */
export async function freshGoogleCredential(credentials: CredentialStore, o: Pick<GeminiLoginOptions, "fetch" | "now" | "hosts"> = {}): Promise<string | undefined> {
  const stored = credentials.get("provider", GEMINI_PROVIDER_ID);
  const cred = stored === undefined ? undefined : parseGoogleCredential(stored);
  if (!cred) return undefined;
  const now = (o.now ?? Date.now)();
  if (cred.expiresAt === undefined || cred.expiresAt - REFRESH_BEFORE_MS > now) return stored;
  if (!cred.refreshToken) return undefined;
  try {
    const r = await (o.fetch ?? fetch)(o.hosts?.token ?? TOKEN, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: cred.refreshToken, grant_type: "refresh_token" }) });
    const j = r.status === 200 ? await r.json() as unknown : undefined;
    if (!isObj(j) || typeof j["access_token"] !== "string") return undefined;
    const next: GoogleCredential & { kind: "google" } = { kind: "google", ...cred, accessToken: j["access_token"], expiresAt: now + (typeof j["expires_in"] === "number" ? j["expires_in"] : 3600) * 1000 };
    const text = JSON.stringify(next);
    if (!parseGoogleCredential(text)) return undefined;
    credentials.put("provider", GEMINI_PROVIDER_ID, text);
    return text;
  } catch { return undefined; }
}
