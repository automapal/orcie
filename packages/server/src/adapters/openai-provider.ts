// P1: the OpenAI provider. Its agents run the Codex CLI in the Codex image (packages/agent/Dockerfile.codex); the CLI's model
// calls come through the server (D46), which checks them with openaiRules and adds the stored credential.
// Launch is API keys only: a ChatGPT login is accepted only with allowChatGPT, which is off until the owner decides (request #7).

import { OPENAI_API_KEY_PATTERN } from "@orcie/contract";
import { createModelLimiter } from "./model-proxy.js";
import { runContainerTurn } from "./claude-provider.js";
import { OPENAI_API, openaiRules, parseOpenAICredential, type OpenAICredential } from "./openai-rules.js";
import type { AiProvider, ContainerRuntime, CredentialStore, LoginState } from "../ports.js";

export const OPENAI_PROVIDER_ID = "openai";

export type SaveKeyResult = { ok: true } | { ok: false; code: "bad_key" | "provider_unreachable" };

/**
 * Checks an API key with one free call (GET /v1/models) and stores it only if OpenAI accepts it. The key is never logged,
 * returned or put in an error; redirects are not followed.
 */
export async function saveOpenAIKey(credentials: CredentialStore, key: unknown, doFetch: typeof fetch = fetch, base = OPENAI_API): Promise<SaveKeyResult> {
  if (typeof key !== "string" || !OPENAI_API_KEY_PATTERN.test(key)) return { ok: false, code: "bad_key" };
  let r: Response;
  try {
    r = await doFetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${key}` }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
  } catch { return { ok: false, code: "provider_unreachable" }; }
  await r.body?.cancel().catch(() => undefined);
  if (r.status === 401 || r.status === 403) return { ok: false, code: "bad_key" };
  if (!r.ok) return { ok: false, code: "provider_unreachable" };
  const stored: OpenAICredential = { kind: "api_key", key };
  credentials.put("provider", OPENAI_PROVIDER_ID, JSON.stringify(stored));
  return { ok: true };
}

/** How the stored OpenAI sign-in was made, for GET /api/providers. Never the credential. */
export function openaiKind(credentials: CredentialStore): OpenAICredential["kind"] | undefined {
  const s = credentials.get("provider", OPENAI_PROVIDER_ID);
  return s === undefined ? undefined : parseOpenAICredential(s)?.kind;
}

export interface OpenAIProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  /** Setup's sign-in: asks the owner to paste an API key (never echoed or logged). */
  askKey?(): Promise<string | undefined>;
  modelAudit?(agentId: string, detail: string): void;
  /** Only for tests: fake hosts. */
  modelUpstream?: { api?: string; chatgpt?: string };
  /** The ChatGPT-login route. Off by default (lead, 2026-12-05; request #7). */
  allowChatGPT?: boolean;
}

export function createOpenAIProvider(opts: OpenAIProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter();
  const rules = openaiRules({ ...opts.modelUpstream, ...(opts.allowChatGPT ? { allowChatGPT: true } : {}) });
  return {
    id: OPENAI_PROVIDER_ID,
    async signIn() {
      if (!opts.askKey) throw new Error("signing in to OpenAI needs an API key: paste one in Settings → Providers");
      const r = await saveOpenAIKey(opts.credentials, (await opts.askKey())?.trim(), doFetch, opts.modelUpstream?.api);
      if (!r.ok) throw new Error(r.code === "bad_key" ? "OpenAI did not accept that API key" : "OpenAI could not be reached; nothing was saved");
    },
    async checkLogin(): Promise<LoginState> {
      const s = opts.credentials.get("provider", OPENAI_PROVIDER_ID);
      if (s === undefined) return "missing";
      const c = parseOpenAICredential(s);
      if (!c || (c.kind === "chatgpt" && opts.allowChatGPT !== true)) return "missing";
      return "ok";
    },
    runTurn: (input) => runContainerTurn({ providerId: OPENAI_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter,
      credential: () => opts.credentials.get("provider", OPENAI_PROVIDER_ID), rules, ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}) }, input),
  };
}

/** The web sign-in for OpenAI (PUT/DELETE /api/providers/openai): API keys only. */
export function openaiProviderKeys(credentials: CredentialStore, doFetch: typeof fetch = fetch, base = OPENAI_API) {
  return {
    save: (apiKey: unknown) => saveOpenAIKey(credentials, apiKey, doFetch, base),
    remove: () => credentials.remove("provider", OPENAI_PROVIDER_ID),
    kind: () => openaiKind(credentials),
  };
}
