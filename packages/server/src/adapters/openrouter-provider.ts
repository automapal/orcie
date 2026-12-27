// D112: the OpenRouter provider. Its agents run Claude Code in the Claude image against OpenRouter's Anthropic-compatible API; the CLI's
// model calls come through the server (D46), which checks them with openrouterRules and adds the owner's OpenRouter key. The key is
// stored like the other provider credentials and never enters a container. The rules follow the provider, not the program: a turn of
// this provider is `limited` (no vault, no browser outside relaxed mode, D102) even though the runner is Claude's.

import { createModelLimiter, createProviderCooldown, OPENROUTER_KEY, openrouterRules } from "./model-proxy.js";
import { runContainerTurn } from "./claude-provider.js";
import { openrouterModelsReader } from "./openrouter-models.js";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import type { AiProvider, ContainerRuntime, CredentialStore, LoginState } from "../ports.js";

export const OPENROUTER_PROVIDER_ID = "openrouter";
export const OPENROUTER_KEY_HINT = "paste an OpenRouter API key (it starts with sk-or-v1-)";

/** The pasted key with ASCII whitespace removed, if it is one; undefined otherwise. Never echoed. */
export const cleanOpenRouterKey = (raw: string): string | undefined => { const k = raw.replace(/[\s]+/g, ""); return OPENROUTER_KEY.test(k) ? k : undefined; };

export interface OpenRouterProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** #474: the account an agent uses. */
  accountOf?: AccountOf;
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  modelLog?(line: string): void;
  /** Only for tests: a fake OpenRouter host. */
  modelUpstream?: string;
}

export function createOpenRouterProvider(opts: OpenRouterProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter(), cooldown = createProviderCooldown(); // #1007: one cooldown per account after a 429
  const rules = openrouterRules(opts.modelUpstream);
  const accountModels = openrouterModelsReader({ fetch: doFetch, ...(opts.modelUpstream ? { base: opts.modelUpstream } : {}) });
  return {
    id: OPENROUTER_PROVIDER_ID,
    async signIn() { throw new Error("add your OpenRouter key in Settings → AI providers, or with `orcie provider signin openrouter`"); },
    accountModels,
    async checkLogin(): Promise<LoginState> { return opts.credentials.get("provider", OPENROUTER_PROVIDER_ID) ? "ok" : "missing"; },
    runTurn: (input) => runContainerTurn({ providerId: OPENROUTER_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter, cooldown, cooldownKey: opts.accountOf?.(input.agentId) ?? "",
      credential: () => accountCredentials(opts.credentials, opts.accountOf?.(input.agentId)).get("provider", OPENROUTER_PROVIDER_ID), rules, ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}) }, input),
  };
}

/** The web sign-in for OpenRouter: PUT /api/providers/openrouter {token} stores a key (the field keeps Claude's name), DELETE signs out. */
export function openrouterProviderKeys(credentials: CredentialStore) {
  return {
    check: cleanOpenRouterKey,
    hint: OPENROUTER_KEY_HINT,
    paste: (key: string) => credentials.put("provider", OPENROUTER_PROVIDER_ID, key),
    remove: () => credentials.remove("provider", OPENROUTER_PROVIDER_ID),
    kind: () => undefined,
  };
}
