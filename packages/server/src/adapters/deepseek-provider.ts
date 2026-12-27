// D138: the DeepSeek provider. Its agents run Claude Code in the Claude image against DeepSeek's Anthropic-compatible API; the CLI's
// model calls come through the server (D46), which checks them with deepseekRules and adds the owner's DeepSeek key. The key is stored
// like the other provider credentials and never enters a container. Same rules as OpenRouter (D112): the turn is `limited`.

import { createModelLimiter, createProviderCooldown, DEEPSEEK_KEY, deepseekRules } from "./model-proxy.js";
import { runContainerTurn } from "./claude-provider.js";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import type { AiProvider, ContainerRuntime, CredentialStore, LoginState } from "../ports.js";

export const DEEPSEEK_PROVIDER_ID = "deepseek";
export const DEEPSEEK_KEY_HINT = "paste a DeepSeek API key (it starts with sk-)";

/** The pasted key with ASCII whitespace removed, if it is one; undefined otherwise. Never echoed. */
export const cleanDeepSeekKey = (raw: string): string | undefined => { const k = raw.replace(/[\s]+/g, ""); return DEEPSEEK_KEY.test(k) ? k : undefined; };

export interface DeepSeekProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** #474: the account an agent uses. */
  accountOf?: AccountOf;
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  modelLog?(line: string): void;
  /** Only for tests: a fake DeepSeek host. */
  modelUpstream?: string;
}

export function createDeepSeekProvider(opts: DeepSeekProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter(), cooldown = createProviderCooldown(); // #1007: one cooldown per account after a 429
  const rules = deepseekRules(opts.modelUpstream);
  return {
    id: DEEPSEEK_PROVIDER_ID,
    async signIn() { throw new Error("add your DeepSeek key in Settings → AI providers, or with `orcie provider signin deepseek`"); },
    async checkLogin(): Promise<LoginState> { return opts.credentials.get("provider", DEEPSEEK_PROVIDER_ID) ? "ok" : "missing"; },
    runTurn: (input) => runContainerTurn({ providerId: DEEPSEEK_PROVIDER_ID, agentRuntime: "dsh", runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter, cooldown, cooldownKey: opts.accountOf?.(input.agentId) ?? "",
      credential: () => accountCredentials(opts.credentials, opts.accountOf?.(input.agentId)).get("provider", DEEPSEEK_PROVIDER_ID), rules, ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}) }, input),
  };
}

/** The web sign-in for DeepSeek: PUT /api/providers/deepseek {token} stores a key (the field keeps Claude's name), DELETE signs out. */
export function deepseekProviderKeys(credentials: CredentialStore) {
  return {
    check: cleanDeepSeekKey,
    hint: DEEPSEEK_KEY_HINT,
    paste: (key: string) => credentials.put("provider", DEEPSEEK_PROVIDER_ID, key),
    remove: () => credentials.remove("provider", DEEPSEEK_PROVIDER_ID),
    kind: () => undefined,
  };
}
