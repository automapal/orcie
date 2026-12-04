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

/** The providers this release ships, by id. P1 adds openai, P2 grok. */
export const PROVIDERS: Readonly<Record<string, ProviderInfo>> = {
  claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] },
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
