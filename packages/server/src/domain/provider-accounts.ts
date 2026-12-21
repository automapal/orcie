import { isValidId } from "@orcie/contract";
import type { CredentialStore } from "../ports.js";

/** #474: the account every provider's existing login became. Its credential keeps the provider's own name, so the migration moves no file. */
export const DEFAULT_ACCOUNT_ID = "default";

/** The credential name for an account: the provider's own for 'default', else `<provider>--<account>` (still an id). */
export function accountCredentialName(providerId: string, accountId: string): string {
  const name = accountId === DEFAULT_ACCOUNT_ID ? providerId : `${providerId}--${accountId}`;
  if (!isValidId(name)) throw new Error("invalid credential name");
  return name;
}

/** Gives a provider adapter the account an agent uses: the agent's id in, its account id out (undefined: 'default'). */
export type AccountOf = (agentId: string) => string | undefined;

const scopedViews = new WeakMap<CredentialStore, Map<string, CredentialStore>>();

/**
 * #474: the credential store as one account sees it: the provider's own credential name maps to that account's (`claude` ->
 * `claude--a1b2…`). 'default' is the store itself. One view per account, so a refresh in flight is per account too.
 */
export function accountCredentials(base: CredentialStore, accountId: string | undefined): CredentialStore {
  if (!accountId || accountId === DEFAULT_ACCOUNT_ID) return base;
  let m = scopedViews.get(base); if (!m) { m = new Map(); scopedViews.set(base, m); }
  let v = m.get(accountId);
  if (!v) {
    const map = (kind: string, name: string) => (kind === "provider" ? accountCredentialName(name, accountId) : name);
    v = { put: (k, n, s) => base.put(k, map(k, n), s), get: (k, n) => base.get(k, map(k, n)), remove: (k, n) => base.remove(k, map(k, n)), list: (k) => base.list(k) };
    m.set(accountId, v);
  }
  return v;
}
