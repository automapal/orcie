// P0 (plan row P, owner's rule): the provider is chosen at the hire and fixed after it; the model is one of that provider's.
import { PROVIDERS, type ProviderInfo, type ProviderRefusal } from "@orcie/contract";

export type ModelRefusal = { error: string; code: ProviderRefusal };

/**
 * Whether `model` is one of the provider's built-in models. A provider this release doesn't ship (the test provider) has no
 * list and is not checked here; an external agent has no model of its own.
 */
export function checkModelFor(providerId: string, model: string, lists: Readonly<Record<string, ProviderInfo>> = PROVIDERS): ModelRefusal | undefined {
  const p = lists[providerId];
  if (!p || p.models.includes(model)) return undefined;
  return { error: `model must be one of ${p.name}'s: ${p.models.join(", ")}`, code: "model_not_for_provider" };
}

/**
 * The models offered for a provider now: its built-in list, narrowed to the ones the signed-in account offers when that list
 * is known. Never a model outside the built-in list (only models that passed the entry tests are offered, row P). An unknown
 * account list (signed out, a failed fetch) or one sharing nothing with the built-in list leaves the built-in list as it is.
 * Nothing here resets an agent: an agent on a model its account dropped keeps it (P0b handles the provider's own refusal).
 */
export function offeredModels(builtIn: readonly string[], account: readonly string[] | undefined): readonly string[] {
  if (!account) return builtIn;
  const both = builtIn.filter((m) => account.includes(m));
  return both.length > 0 ? both : builtIn;
}

/** PROVIDERS with one provider's models replaced by what is offered now (for checkModelFor). */
export function listsWith(providerId: string, models: readonly string[]): Readonly<Record<string, ProviderInfo>> {
  const p = PROVIDERS[providerId];
  return p ? { ...PROVIDERS, [providerId]: { ...p, models } } : PROVIDERS;
}

export const PROVIDER_FIXED: ModelRefusal = { error: "an agent's provider is fixed at the hire; hire a new agent to use another provider", code: "provider_fixed" };
/** Where each provider signs in: OpenAI from the web (Settings → AI providers, P1); Claude only with `orcie setup`. */
const SIGN_IN_WHERE: Readonly<Record<string, string>> = { openai: "under Settings → AI providers", claude: "under Settings → AI providers or with orcie provider signin claude" };
export const providerNotSignedIn = (providerId: string): ModelRefusal => ({
  error: `${PROVIDERS[providerId]?.name ?? providerId} isn't signed in: the owner can sign in ${SIGN_IN_WHERE[providerId] ?? "under Settings → AI providers or with orcie setup"}`,
  code: "provider_not_signed_in",
});

/** A body that names `providerId` at all, after the hire: refused, never ignored. */
export const touchesProvider = (raw: unknown) => typeof raw === "object" && raw !== null && !Array.isArray(raw) && "providerId" in raw;

/**
 * Start-up reset (a): agents whose stored model is in another provider's built-in list (clearly the wrong provider) move to
 * their own provider's default. A model in no built-in list is left alone: the owner chose it and the provider accepted it.
 */
export function crossProviderModels(agents: ReadonlyArray<{ id: string; providerId: string; model: string }>, lists: Readonly<Record<string, ProviderInfo>> = PROVIDERS): Array<{ agentId: string; from: string; to: string; retired?: boolean }> {
  const out: Array<{ agentId: string; from: string; to: string; retired?: boolean }> = [];
  for (const a of agents) {
    const own = lists[a.providerId];
    if (!own || own.models.includes(a.model)) continue;
    if (own.retired?.includes(a.model) && own.models[0]) { out.push({ agentId: a.id, from: a.model, to: own.models[0], retired: true }); continue; }
    const elsewhere = Object.entries(lists).some(([id, p]) => id !== a.providerId && p.models.includes(a.model));
    if (elsewhere && own.models[0]) out.push({ agentId: a.id, from: a.model, to: own.models[0] });
  }
  return out;
}
