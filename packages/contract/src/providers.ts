// The AI providers an agent can run on, and their models (plan row P, P0: owner's rule, 2026-12-04).
//
// Hiring picks a provider, then one of its models. After the hire the provider is fixed: the model can change only to another
// of the same provider's models, and switching provider means hiring a new agent.
//
// GET /api/models (owner only) -> ModelsView: every shipped provider, signed in or not, with its built-in models.
//
// Refusals (400, `code`):
//   model_not_for_provider  POST /api/agents, HR's hire_agent or PUT /api/agents/:id/resources with a model that is not one of
//                           the provider's (the agent's own provider for a change).
//   provider_fixed          any body that sets or changes `providerId` after the hire: PATCH /api/agents/:id and
//                           PUT /api/agents/:id/resources. Never silently ignored.
//   provider_not_signed_in  a hire (POST /api/agents or HR's hire_agent) for a provider that isn't signed in.
// HR's hire_agent gets the same refusals as tool errors, with the code at the start of the message.
//
// Existing agents: a model the owner chose and the provider accepted stays valid. The agent moves to its provider's default
// model (one `agent.model_reset` audit row and a note in its direct message) only
//   (a) at start-up, when its stored model is in another provider's built-in list, or
//   (b) when a turn fails because the provider itself reports the model doesn't exist (P0b).
// A fetched list, or a failed fetch, never resets anything. An agent whose provider is signed out keeps its record; its turns
// are refused until the owner signs in again.

export interface ProviderInfo {
  /** Shown in the hire wizard and on the agent. */
  readonly name: string;
  /** Built into this release; the first is the default. */
  readonly models: readonly string[];
}

/**
 * The providers this release ships, by id. P2 adds grok. OpenAI (P1) runs the Codex CLI and lists only models that passed the
 * entry tests (gpt-5.5); a server offers it only once setup has built the Codex image and the owner has saved an API key.
 */
export const PROVIDERS: Readonly<Record<string, ProviderInfo>> = {
  claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] },
  openai: { name: "OpenAI", models: ["gpt-5.5"] },
};

export const defaultModel = (providerId: string): string | undefined => PROVIDERS[providerId]?.models[0];

export interface ProviderModelsView {
  readonly id: string;
  readonly name: string;
  /** The owner has signed in to it on this server: only these can be chosen when hiring. */
  readonly signedIn: boolean;
  readonly models: readonly string[];
  readonly defaultModel: string;
}

export type ProviderRefusal = "model_not_for_provider" | "provider_fixed" | "provider_not_signed_in";

/**
 * Signing in to a provider from the web (P1, Settings → AI providers). OpenAI signs in only with the owner's ChatGPT account,
 * never an API key (owner, request #7, 2026-12-05).
 *
 * POST /api/providers/:id/chatgpt, owner only (session, CSRF, two-step sign-in set up and passed) -> 200 ChatGPTSignInStart.
 *   Starts the ChatGPT browser sign-in on the server's machine and returns the link to open. OpenAI sends the browser back to
 *   http://127.0.0.1:1455 on that machine, where the server finishes it, so the link works only in a browser on the server's
 *   machine. It waits up to 10 minutes; starting again cancels the last one. The web then polls GET /api/providers until the
 *   provider shows `signedIn` with kind "chatgpt". The tokens are stored in the server's CredentialStore and never returned,
 *   logged, audited or sent to a container (D46): agents' model calls go through the server, which adds them and refreshes
 *   them. Audited as provider.signed_in ("openai chatgpt") / provider.signed_out, without any token.
 * PUT /api/providers/:id: no provider takes an API key; refused with `sign_in_with_chatgpt`.
 * DELETE /api/providers/:id, owner only -> 204. Signs out: the sign-in is deleted; the provider's agents keep their records
 *   and their turns are refused until the owner signs in again.
 *
 * Refusals (`code`; status 400 unless noted):
 *   provider_unknown       404  no such provider on this server.
 *   sign_in_not_here            this provider signs in another way (Claude: `orcie setup` on the server's machine).
 *   sign_in_with_chatgpt        PUT with an API key: OpenAI signs in with ChatGPT (POST …/chatgpt).
 *   2fa_required           403  two-step sign-in not set up and passed in this session.
 *   sign_in_busy           409  the sign-in listener could not start (another ChatGPT or Codex sign-in on this machine).
 */
export interface ChatGPTSignInStart { readonly url: string }
export type ProviderCredentialRefusal = "provider_unknown" | "sign_in_not_here" | "sign_in_with_chatgpt" | "2fa_required" | "sign_in_busy";
/** @deprecated No API keys (request #7). Kept only until the web's Settings drops its key field (frontend, P1); then removed. */
export const OPENAI_API_KEY_PATTERN = /^sk-[A-Za-z0-9_-]{20,400}$/;
