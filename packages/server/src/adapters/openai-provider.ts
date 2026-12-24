// P1: the OpenAI provider. Its agents run the Codex CLI in the Codex image (packages/agent/Dockerfile.codex); the CLI's model
// calls come through the server (D46), which checks them with openaiRules and adds the stored credential.
// Sign-in is the owner's ChatGPT account only, never an API key (owner, request #7, 2026-12-05): see chatgpt-login.ts.

import { createModelLimiter, createProviderCooldown } from "./model-proxy.js";
import { runContainerTurn } from "./claude-provider.js";
import { createDeviceSignIns, freshChatGPTCredential, startChatGPTLogin, type DeviceSignInOptions } from "./chatgpt-login.js";
import { accountModelsReader } from "./openai-models.js";
import { openaiRules, parseOpenAICredential, type OpenAICredential } from "./openai-rules.js";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import type { AiProvider, ContainerRuntime, CredentialStore, LoginState } from "../ports.js";

export const OPENAI_PROVIDER_ID = "openai";

/** How the stored OpenAI sign-in was made, for GET /api/providers. Never the credential. */
export function openaiKind(credentials: CredentialStore): OpenAICredential["kind"] | undefined {
  const s = credentials.get("provider", OPENAI_PROVIDER_ID);
  return s === undefined ? undefined : parseOpenAICredential(s)?.kind;
}

export interface OpenAIProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** #474: the account an agent uses. */
  accountOf?: AccountOf;
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  /** Setup's sign-in on this machine: shows the owner the ChatGPT sign-in link and waits for it. */
  showLink?(url: string): void;
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  modelLog?(line: string): void;
  /** Only for tests: fake hosts. */
  modelUpstream?: { chatgpt?: string; issuer?: string };
}

export function createOpenAIProvider(opts: OpenAIProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter(), cooldown = createProviderCooldown(); // #1007: one cooldown per account after a 429
  const rules = openaiRules(opts.modelUpstream?.chatgpt ? { chatgpt: opts.modelUpstream.chatgpt } : {});
  const issuer = opts.modelUpstream?.issuer ? { issuer: opts.modelUpstream.issuer } : {};
  // With any fake host set (tests, e2e) the list is never read from the real chatgpt.com: the fake chatgpt host, else the fake issuer.
  const modelsBase = opts.modelUpstream?.chatgpt ?? (opts.modelUpstream?.issuer ? `${opts.modelUpstream.issuer.replace(/\/+$/, "")}/backend-api/codex` : undefined);
  const accountModels = accountModelsReader({ credential: () => freshChatGPTCredential(opts.credentials, { fetch: doFetch, ...issuer }), fetch: doFetch,
    ...(modelsBase ? { base: modelsBase } : {}) });
  return {
    id: OPENAI_PROVIDER_ID,
    async signIn() {
      if (!opts.showLink) throw new Error("sign in with ChatGPT in Settings → AI providers, or with `orcie provider signin openai`");
      const l = await startChatGPTLogin({ credentials: opts.credentials, fetch: doFetch, ...issuer });
      opts.showLink(l.url);
      await l.done;
    },
    async checkLogin(): Promise<LoginState> {
      return (await freshChatGPTCredential(opts.credentials, { fetch: doFetch, ...issuer })) === undefined ? "missing" : "ok";
    },
    accountModels,
    runTurn: (input) => runContainerTurn({ providerId: OPENAI_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter, cooldown, cooldownKey: opts.accountOf?.(input.agentId) ?? "",
      // Refreshed before each model call that needs it; the tokens never leave the server.
      credential: () => freshChatGPTCredential(accountCredentials(opts.credentials, opts.accountOf?.(input.agentId)), { fetch: doFetch, ...issuer }), rules, ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}) }, input),
  };
}

/** The web sign-in for OpenAI (D49): device code (POST/GET/DELETE /api/providers/openai/signin…); DELETE /api/providers/openai signs out. */
export function openaiProviderKeys(credentials: CredentialStore, o: Omit<DeviceSignInOptions, "credentials" | "onEvent"> = {}) {
  return {
    deviceSignIns: (onEvent: NonNullable<DeviceSignInOptions["onEvent"]>, scoped?: CredentialStore) => createDeviceSignIns({ credentials: scoped ?? credentials, ...o, onEvent }),
    remove: () => credentials.remove("provider", OPENAI_PROVIDER_ID),
    kind: () => openaiKind(credentials),
  };
}
