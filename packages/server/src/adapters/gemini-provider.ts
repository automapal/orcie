// D103: the Gemini provider. Its agents run the Gemini CLI in the Gemini image (packages/agent/Dockerfile.gemini); the CLI's model
// calls come through the server (D46), which checks them with geminiRules, makes the account's call with the owner's Google sign-in
// and unwraps the answer. Sign-in is the owner's Google account ("Login with Google"), never an API key (owner, D103).

import { createModelLimiter, createProviderCooldown } from "./model-proxy.js";
import { runContainerTurn } from "./claude-provider.js";
import { createGeminiSignIns, freshGoogleCredential, GEMINI_PROVIDER_ID, type GeminiLoginOptions } from "./gemini-login.js";
import { geminiRules, parseGoogleCredential } from "./gemini-rules.js";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import type { AiProvider, ContainerRuntime, CredentialStore, LoginState } from "../ports.js";

export { GEMINI_PROVIDER_ID };

/** The Google address the stored sign-in belongs to, for the owner's own Settings page. Never the credential. */
export function geminiAccount(credentials: CredentialStore): string | undefined {
  const s = credentials.get("provider", GEMINI_PROVIDER_ID);
  return s === undefined ? undefined : parseGoogleCredential(s)?.email;
}

export interface GeminiProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  /** #474: the account an agent uses. */
  accountOf?: AccountOf;
  agentToken(agentId: string): string | undefined;
  fetch?: typeof fetch;
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  modelLog?(line: string): void;
  /** Only for tests: fake hosts. */
  hosts?: GeminiLoginOptions["hosts"];
}

export function createGeminiProvider(opts: GeminiProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter(), cooldown = createProviderCooldown(); // #1007: one cooldown per account after a 429
  const rules = geminiRules(opts.hosts?.codeAssist ? { base: opts.hosts.codeAssist } : {});
  const freshOf = (c: CredentialStore) => () => freshGoogleCredential(c, { fetch: doFetch, ...(opts.hosts ? { hosts: opts.hosts } : {}) });
  return {
    id: GEMINI_PROVIDER_ID,
    async signIn() { throw new Error("sign in with your Google account in Settings → AI providers, or with `orcie provider signin gemini`"); },
    async checkLogin(): Promise<LoginState> { return (await freshOf(opts.credentials)()) === undefined ? "missing" : "ok"; },
    runTurn: (input) => runContainerTurn({ providerId: GEMINI_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, limiter, cooldown, cooldownKey: opts.accountOf?.(input.agentId) ?? "",
      // Refreshed before each model call that needs it; the tokens never leave the server.
      credential: freshOf(accountCredentials(opts.credentials, opts.accountOf?.(input.agentId))), rules, ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}) }, input),
  };
}

/** The web sign-in for Gemini (D103): POST /api/providers/gemini/signin gives the link, PUT …/signin {code} finishes; DELETE …/signin cancels the flow; DELETE /api/providers/gemini signs out. */
export function geminiProviderKeys(credentials: CredentialStore, o: Omit<GeminiLoginOptions, "credentials"> = {}) {
  return {
    codeSignIns: (scoped?: CredentialStore) => createGeminiSignIns({ credentials: scoped ?? credentials, ...o }),
    remove: () => credentials.remove("provider", GEMINI_PROVIDER_ID),
    kind: () => (credentials.get("provider", GEMINI_PROVIDER_ID) === undefined ? undefined : ("google" as const)),
    account: () => geminiAccount(credentials),
  };
}
