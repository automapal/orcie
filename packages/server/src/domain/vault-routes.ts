// Body checks for the owner's vault routes (spec 07.2, D37; contract proto/orcie/v1/vault.proto). Closed bodies; no I/O.
import type { VaultEntryInput, VaultEntryPatch } from "../adapters/sqlite-vault.js";

/** `site_required` (D69): the body is fine except that it has no sign-in site, or clears it. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; code?: "site_required" };

const closed = (raw: unknown, allowed: readonly string[]): Record<string, unknown> | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  return Object.keys(raw).every((k) => allowed.includes(k)) ? (raw as Record<string, unknown>) : undefined;
};

/**
 * A login address the egress rule can pin to (D37): https only, a host, and no user-info part, since
 * "https://login.example@evil.example/" would show one host and reach another. Port and path are allowed.
 */
export function vaultUrlOk(v: unknown): v is string {
  // The contract's pattern first (a non-empty host part with no "@"), then a real parse; both must agree.
  if (typeof v !== "string" || v.length > 2048 || /[\s\0]/.test(v) || !/^https:\/\/[^\s/@?#]{1,253}(\/.*)?$/.test(v)) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "";
}

/**
 * POST /api/vault: {service, account, secret, url}. D69: the url (the sign-in site) is required: after a vault_get the agent may
 * reach only that host, so an entry without one could never be used. Missing or "": site_required; not an https URL: bad_request.
 */
export function parseVaultCreate(raw: unknown): Parsed<VaultEntryInput> {
  const b = closed(raw, ["service", "account", "secret", "url"]);
  if (!b || typeof b["service"] !== "string" || typeof b["account"] !== "string" || typeof b["secret"] !== "string") return { ok: false };
  if (b["url"] === undefined || b["url"] === "") return { ok: false, code: "site_required" };
  if (!vaultUrlOk(b["url"])) return { ok: false };
  return { ok: true, value: { service: b["service"], account: b["account"], secret: b["secret"], url: b["url"] } };
}

/** PATCH /api/vault/:id: any of {account, secret, url}. At least one field. D69: url "" (clearing the site) is site_required. */
export function parseVaultUpdate(raw: unknown): Parsed<VaultEntryPatch> {
  const b = closed(raw, ["account", "secret", "url"]);
  if (!b || Object.keys(b).length === 0) return { ok: false };
  for (const k of ["account", "secret", "url"] as const) if (b[k] !== undefined && typeof b[k] !== "string") return { ok: false };
  if (b["url"] === "") return { ok: false, code: "site_required" };
  if (typeof b["url"] === "string" && !vaultUrlOk(b["url"])) return { ok: false };
  const value: VaultEntryPatch = {};
  if (b["account"] !== undefined) value.account = b["account"] as string;
  if (b["secret"] !== undefined) value.secret = b["secret"] as string;
  if (b["url"] !== undefined) value.url = b["url"] as string;
  return { ok: true, value };
}

/** PUT /api/vault/:id/grants: {agentIds}, the full list. */
export function parseVaultGrants(raw: unknown): Parsed<string[]> {
  const b = closed(raw, ["agentIds"]);
  const ids = b?.["agentIds"];
  if (!Array.isArray(ids) || ids.length > 500 || ids.some((x) => typeof x !== "string")) return { ok: false };
  return { ok: true, value: [...new Set(ids as string[])] };
}
