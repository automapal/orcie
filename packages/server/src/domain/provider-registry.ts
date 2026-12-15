import { defaultModel, PROVIDERS } from "@orcie/contract";
import { offeredModels } from "./provider-models.js";
import type { AiProvider, ProviderLookup, ProviderRegistry } from "../ports.js";

export function createProviderRegistry(): ProviderRegistry {
  const providers = new Map<string, AiProvider>();
  return {
    register(p) {
      if (providers.has(p.id)) throw new Error(`provider already registered: ${p.id}`);
      providers.set(p.id, p);
    },
    ids: () => [...providers.keys()].sort(),
    remove: (id) => void providers.delete(id),
    defaultModel: (id) => defaultModel(id) ?? providers.get(id)?.defaultModel,
    async models(id) {
      const builtIn = PROVIDERS[id]?.models ?? [];
      const account = await providers.get(id)?.accountModels?.().catch(() => undefined);
      // D123: an account list is shown whole, less the retired ids (they stay hidden even if the account still lists them).
      const retired = PROVIDERS[id]?.retired ?? [];
      const listed = account?.filter((m) => !retired.includes(m));
      return PROVIDERS[id]?.accountList && listed && listed.length > 0 ? listed : offeredModels(builtIn, account);
    },
    async resolve(id): Promise<ProviderLookup> {
      const provider = providers.get(id);
      if (!provider) return { ok: false, reason: "unknown-provider" };
      let state;
      try {
        state = await provider.checkLogin();
      } catch {
        return { ok: false, reason: "login-required" };
      }
      return state === "ok" ? { ok: true, provider } : { ok: false, reason: "login-required" };
    },
  };
}
