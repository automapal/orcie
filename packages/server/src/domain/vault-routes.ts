// Body checks for the owner's vault routes (spec 07.2, D37; contract proto/orcie/v1/vault.proto). Closed bodies; no I/O.
import { isAgentPrefix, isCodeHost } from "@orcie/contract";
import type { VaultEntryInput, VaultEntryPatch, VaultPrefixes } from "../adapters/sqlite-vault.js";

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

const accessOk = (v: unknown): v is "read" | "write" => v === "read" || v === "write";

/**
 * POST /api/vault: {service, account, secret, url} for a login. D69: the url (the sign-in site) is required: after a vault_get the
 * agent may reach only that host, so an entry without one could never be used. Missing or "": site_required; not an https URL:
 * bad_request. {kind: "code_host", service, host, secret, account?, access?} for a code-host token (D66): no url, the account
 * may be left out, and allowApi (#1017, a boolean) is for code-host entries only.
 */
export function parseVaultCreate(raw: unknown): Parsed<VaultEntryInput> {
  const b = closed(raw, ["service", "account", "secret", "url", "kind", "host", "access", "allowApi", "repoScope"]);
  if (!b || typeof b["service"] !== "string" || typeof b["secret"] !== "string") return { ok: false };
  if (b["kind"] === "code_host") {
    if (!isCodeHost(b["host"]) || b["url"] !== undefined || (b["access"] !== undefined && !accessOk(b["access"])) || (b["account"] !== undefined && typeof b["account"] !== "string")
      || (b["allowApi"] !== undefined && typeof b["allowApi"] !== "boolean") || (b["repoScope"] !== undefined && typeof b["repoScope"] !== "string")) return { ok: false };
    return { ok: true, value: { kind: "code_host", service: b["service"], secret: b["secret"], host: b["host"], account: (b["account"] as string | undefined) ?? "",
      ...(b["access"] !== undefined ? { access: b["access"] as "read" | "write" } : {}), ...(b["allowApi"] !== undefined ? { allowApi: b["allowApi"] as boolean } : {}),
      ...(b["repoScope"] !== undefined ? { repoScope: b["repoScope"] as string } : {}) } };
  }
  if ((b["kind"] !== undefined && b["kind"] !== "login") || b["host"] !== undefined || b["access"] !== undefined || b["allowApi"] !== undefined || b["repoScope"] !== undefined) return { ok: false };
  if (typeof b["account"] !== "string") return { ok: false };
  if (b["url"] === undefined || b["url"] === "") return { ok: false, code: "site_required" };
  if (!vaultUrlOk(b["url"])) return { ok: false };
  return { ok: true, value: { service: b["service"], account: b["account"], secret: b["secret"], url: b["url"] } };
}

/** PATCH /api/vault/:id: any of {account, secret, url, access, allowApi}; access and allowApi (#1017) are for code-host entries. At least one field. D69: url "" (clearing the site) is site_required. */
export function parseVaultUpdate(raw: unknown): Parsed<VaultEntryPatch> {
  const b = closed(raw, ["account", "secret", "url", "access", "allowApi", "repoScope"]);
  if (!b || Object.keys(b).length === 0) return { ok: false };
  for (const k of ["account", "secret", "url", "repoScope"] as const) if (b[k] !== undefined && typeof b[k] !== "string") return { ok: false };
  if (b["url"] === "") return { ok: false, code: "site_required" };
  if (typeof b["url"] === "string" && !vaultUrlOk(b["url"])) return { ok: false };
  if (b["access"] !== undefined && !accessOk(b["access"])) return { ok: false };
  if (b["allowApi"] !== undefined && typeof b["allowApi"] !== "boolean") return { ok: false };
  const value: VaultEntryPatch = {};
  if (b["allowApi"] !== undefined) value.allowApi = b["allowApi"] as boolean;
  if (b["access"] !== undefined) value.access = b["access"] as "read" | "write";
  if (b["account"] !== undefined) value.account = b["account"] as string;
  if (b["secret"] !== undefined) value.secret = b["secret"] as string;
  if (b["url"] !== undefined) value.url = b["url"] as string;
  if (b["repoScope"] !== undefined) value.repoScope = b["repoScope"] as string;
  return { ok: true, value };
}

/** PUT /api/vault/:id/grants: {agentIds, grantPrefixes?, excludePrefixes?}, the full lists (D66: prefixes for code-host entries). */
export function parseVaultGrants(raw: unknown): Parsed<{ agentIds: string[] } & VaultPrefixes> {
  const b = closed(raw, ["agentIds", "grantPrefixes", "excludePrefixes", "allowUnscoped"]);
  const ids = b?.["agentIds"];
  if (!Array.isArray(ids) || ids.length > 500 || ids.some((x) => typeof x !== "string")) return { ok: false };
  const list = (v: unknown): string[] | undefined => v === undefined ? [] : Array.isArray(v) && v.length <= 100 && v.every(isAgentPrefix) ? [...new Set(v.map((p: string) => p.trim()))] : undefined;
  const grantPrefixes = list(b!["grantPrefixes"]), excludePrefixes = list(b!["excludePrefixes"]);
  if (!grantPrefixes || !excludePrefixes) return { ok: false };
  const unscoped = b!["allowUnscoped"];
  if (unscoped !== undefined && typeof unscoped !== "boolean") return { ok: false };
  return { ok: true, value: { agentIds: [...new Set(ids as string[])], grantPrefixes, excludePrefixes, ...(unscoped !== undefined ? { allowUnscoped: unscoped } : {}) } };
}
