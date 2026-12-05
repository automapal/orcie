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
 * Signing in to a provider from the web (P1, Settings → Providers).
 *
 * Per plan row P (2026-12-05).
 * PUT /api/providers/:id, owner only (session and CSRF as other owner routes), body ProviderCredentialBody -> 200 ProviderView.
 *   The key is stored in the server's CredentialStore and is never returned, logged, audited or sent to a container (D46): agents'
 *   model calls go through the server, which adds it. GET /api/providers then shows the provider `ready`. Saving again replaces it.
 *   Before storing, the server checks the key with one free call to the provider (OpenAI: GET /v1/models).
 *   Audited as provider.signed_in / provider.signed_out, without the value. No response ever contains the key, even masked.
 * DELETE /api/providers/:id, owner only -> 204. Signs out: the key is deleted; the provider's agents keep their records
 *   and their turns are refused with `provider_signed_out` until a key is saved again.
 *
 * Refusals (`code`; status 400 unless noted):
 *   provider_unknown       404  no such provider on this server.
 *   sign_in_not_here            this provider signs in another way (Claude: `orcie setup` on the server's machine).
 *   bad_key                     not a key of the expected form (OpenAI: OPENAI_API_KEY_PATTERN; nothing is sent anywhere), or
 *                               the provider refused it on the check call. Nothing is stored.
 *   provider_unreachable   502  the check call failed; nothing was stored.
 * Only API keys: signing in with a ChatGPT login is not offered until the owner's terms decision (request #7).
 * The web sends the key once and keeps it nowhere (no storage, no state after the request), and never shows it again.
 */
export interface ProviderCredentialBody { readonly apiKey: string }
export type ProviderCredentialRefusal = "provider_unknown" | "sign_in_not_here" | "bad_key" | "provider_unreachable";
/** An OpenAI API key as the owner pastes it: sk-, then key characters (sk-proj-…, sk-svcacct-… included). */
export const OPENAI_API_KEY_PATTERN = /^sk-[A-Za-z0-9_-]{20,400}$/;
