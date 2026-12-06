// Body checks for the owner's vault routes (spec 07.2, D37; contract proto/orcie/v1/vault.proto). Closed bodies; no I/O.
import { isAgentPrefix, isCodeHost } from "@orcie/contract";
import type { VaultEntryInput, VaultEntryPatch, VaultPrefixes } from "../adapters/sqlite-vault.js";

export type Parsed<T> = { ok: true; value: T } | { ok: false };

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
 * POST /api/vault: {service, account, secret, url?} for a login; {kind: "code_host", service, host, secret, account?, access?}
 * for a code-host token (D66): no url, and the account may be left out.
 */
export function parseVaultCreate(raw: unknown): Parsed<VaultEntryInput> {
  const b = closed(raw, ["service", "account", "secret", "url", "kind", "host", "access"]);
  if (!b || typeof b["service"] !== "string" || typeof b["secret"] !== "string") return { ok: false };
  if (b["kind"] === "code_host") {
    if (!isCodeHost(b["host"]) || b["url"] !== undefined || (b["access"] !== undefined && !accessOk(b["access"])) || (b["account"] !== undefined && typeof b["account"] !== "string")) return { ok: false };
    return { ok: true, value: { kind: "code_host", service: b["service"], secret: b["secret"], host: b["host"], account: (b["account"] as string | undefined) ?? "",
      ...(b["access"] !== undefined ? { access: b["access"] as "read" | "write" } : {}) } };
  }
  if ((b["kind"] !== undefined && b["kind"] !== "login") || b["host"] !== undefined || b["access"] !== undefined) return { ok: false };
  if (typeof b["account"] !== "string") return { ok: false };
  if (b["url"] !== undefined && !vaultUrlOk(b["url"])) return { ok: false };
  return { ok: true, value: { service: b["service"], account: b["account"], secret: b["secret"], ...(b["url"] !== undefined ? { url: b["url"] as string } : {}) } };
}

/** PATCH /api/vault/:id: any of {account, secret, url, access}; url "" clears it; access is for code-host entries. At least one field. */
export function parseVaultUpdate(raw: unknown): Parsed<VaultEntryPatch> {
  const b = closed(raw, ["account", "secret", "url", "access"]);
  if (!b || Object.keys(b).length === 0) return { ok: false };
  for (const k of ["account", "secret", "url"] as const) if (b[k] !== undefined && typeof b[k] !== "string") return { ok: false };
  if (typeof b["url"] === "string" && b["url"] !== "" && !vaultUrlOk(b["url"])) return { ok: false };
  if (b["access"] !== undefined && !accessOk(b["access"])) return { ok: false };
  const value: VaultEntryPatch = {};
  if (b["access"] !== undefined) value.access = b["access"] as "read" | "write";
  if (b["account"] !== undefined) value.account = b["account"] as string;
  if (b["secret"] !== undefined) value.secret = b["secret"] as string;
  if (b["url"] !== undefined) value.url = b["url"] as string;
  return { ok: true, value };
}

/** PUT /api/vault/:id/grants: {agentIds, grantPrefixes?, excludePrefixes?}, the full lists (D66: prefixes for code-host entries). */
export function parseVaultGrants(raw: unknown): Parsed<{ agentIds: string[] } & VaultPrefixes> {
  const b = closed(raw, ["agentIds", "grantPrefixes", "excludePrefixes"]);
  const ids = b?.["agentIds"];
  if (!Array.isArray(ids) || ids.length > 500 || ids.some((x) => typeof x !== "string")) return { ok: false };
  const list = (v: unknown): string[] | undefined => v === undefined ? [] : Array.isArray(v) && v.length <= 100 && v.every(isAgentPrefix) ? [...new Set(v.map((p: string) => p.trim()))] : undefined;
  const grantPrefixes = list(b!["grantPrefixes"]), excludePrefixes = list(b!["excludePrefixes"]);
  if (!grantPrefixes || !excludePrefixes) return { ok: false };
  return { ok: true, value: { agentIds: [...new Set(ids as string[])], grantPrefixes, excludePrefixes } };
}
