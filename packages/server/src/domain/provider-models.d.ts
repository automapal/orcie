import { type ProviderInfo, type ProviderRefusal } from "@orcie/contract";
export type ModelRefusal = {
    error: string;
    code: ProviderRefusal;
};
/**
 * Whether `model` is one of the provider's built-in models. A provider this release doesn't ship (the test provider) has no
 * list and is not checked here; an external agent has no model of its own.
 */
export declare function checkModelFor(providerId: string, model: string, lists?: Readonly<Record<string, ProviderInfo>>): ModelRefusal | undefined;
export declare const PROVIDER_FIXED: ModelRefusal;
export declare const providerNotSignedIn: (providerId: string) => ModelRefusal;
/** A body that names `providerId` at all, after the hire: refused, never ignored. */
export declare const touchesProvider: (raw: unknown) => boolean;
/**
 * Start-up reset (a): agents whose stored model is in another provider's built-in list (clearly the wrong provider) move to
 * their own provider's default. A model in no built-in list is left alone: the owner chose it and the provider accepted it.
 */
export declare function crossProviderModels(agents: ReadonlyArray<{
    id: string;
    providerId: string;
    model: string;
}>, lists?: Readonly<Record<string, ProviderInfo>>): Array<{
    agentId: string;
    from: string;
    to: string;
}>;
