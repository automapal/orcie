// #558: the local model provider. Its agents run Claude Code in the Claude image against the owner's own Anthropic-compatible endpoint
// (a local server). The CLI's model calls come through the server (D46); localRules lets only POST /v1/messages through, for the hired
// model, and the server sends them to the address registered for the agent's account (never one the agent names), pinned to the IP that
// passed the address check. The key, if any, never enters a container. There is no fallback: an endpoint that does not answer fails the
// turn (local_unreachable), and no request goes anywhere else. Author: automapal-orcie-be.
// #562 [automapal-orcie-be-4]: an endpoint registered as api "openai" (chat completions only, e.g. NIM) gets openaiChatRules: the same
// checks, then the call is translated to /v1/chat/completions and its answer back to Anthropic's shape.
import { createModelLimiter, localRules, NO_LOCAL_KEY } from "./model-proxy.js";
import { openaiChatRules } from "./openai-chat-rules.js";
import { runContainerTurn } from "./claude-provider.js";
import { createLocalFetch, type Resolve } from "./local-fetch.js";
import { accountCredentials, type AccountOf } from "../domain/provider-accounts.js";
import { ProviderTurnError, type AiProvider, type ContainerRuntime, type CredentialStore, type LocalEndpointRow, type LoginState } from "../ports.js";

export const LOCAL_PROVIDER_ID = "local";

export interface LocalProviderOptions {
  runtime: ContainerRuntime;
  credentials: CredentialStore;
  accountOf: AccountOf;
  /** The registered endpoint and the label of an account (the side table and the account list). */
  endpointOf(accountId: string): { row: LocalEndpointRow; label: string } | undefined;
  resolve: Resolve;
  agentToken(agentId: string): string | undefined;
  /** The container's own calls (to its published port). */
  fetch?: typeof fetch;
  modelAudit?(agentId: string, detail: string): void;
  modelLog?(line: string): void;
  /** Every model any registered endpoint lists: what hiring offers (each agent's own endpoint still locks the model on the wire). */
  allModels?(): readonly string[];
}

export function createLocalProvider(opts: LocalProviderOptions): AiProvider {
  const doFetch = opts.fetch ?? fetch;
  const limiter = createModelLimiter();
  const lf = createLocalFetch(opts.resolve);
  // typeof fetch -> the pinned one: the proxy only passes a URL string, headers and an ArrayBuffer body.
  const upstreamFetch = ((url: unknown, init?: RequestInit) => lf(String(url), { ...(init?.method ? { method: init.method } : {}), headers: (init?.headers ?? {}) as Record<string, string>, ...(init?.body ? { body: init.body as ArrayBuffer } : {}), ...(init?.signal ? { signal: init.signal } : {}) })) as typeof fetch;
  return {
    id: LOCAL_PROVIDER_ID,
    async signIn() { throw new Error("add a local model in Settings → AI providers"); },
    async accountModels() { const m = opts.allModels?.(); return m && m.length > 0 ? [...new Set(m)] : undefined; },
    async checkLogin(): Promise<LoginState> { return "ok"; },
    runTurn(input) {
      const accountId = opts.accountOf(input.agentId);
      const ep = accountId ? opts.endpointOf(accountId) : undefined;
      // An agent whose endpoint was removed fails the turn the same way: there is nowhere else to send it.
      if (!ep) throw new ProviderTurnError("Local model can't be reached", "local_unreachable");
      return runContainerTurn({ providerId: LOCAL_PROVIDER_ID, runtime: opts.runtime, agentToken: opts.agentToken, fetch: doFetch, upstreamFetch, localLabel: ep.label, limiter,
        credential: () => accountCredentials(opts.credentials, accountId).get("provider", LOCAL_PROVIDER_ID) ?? NO_LOCAL_KEY, rules: ep.row.api === "openai" ? openaiChatRules(ep.row.baseUrl) : localRules(ep.row.baseUrl),
        ...(opts.modelAudit ? { modelAudit: opts.modelAudit } : {}), ...(opts.modelLog ? { modelLog: opts.modelLog } : {}) }, input);
    },
  };
}
