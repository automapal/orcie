// D131 slice 2: the POST /api/exports body. Only `{scope: {kind: "agents", agentIds}}` is served in this slice; teams and the
// workspace (slice 6), browser sign-ins (5) and vault entries (4) are refused with their own codes rather than ignored.
import { isValidId } from "@orcie/contract";
import { passphraseOk } from "./bundle-format.js";

export const EXPORT_KEEP_MS = 24 * 60 * 60_000;
export const EXPORT_AGENTS_MAX = 200;

export type ExportRequestCode = "bad_body" | "bad_scope" | "scope_not_supported_yet" | "include_not_supported_yet" | "bad_passphrase";

export function parseExportRequest(v: unknown): { ok: true; value: { agentIds: string[]; passphrase: string } } | { ok: false; code: ExportRequestCode } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, code: "bad_body" };
  const b = v as Record<string, unknown>;
  if (Object.keys(b).some((k) => !["scope", "browser", "vault", "passphrase"].includes(k))) return { ok: false, code: "bad_body" };
  const scope = b["scope"] as Record<string, unknown> | undefined;
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return { ok: false, code: "bad_scope" };
  if (scope["kind"] === "team" || scope["kind"] === "workspace") return { ok: false, code: "scope_not_supported_yet" };
  if (scope["kind"] !== "agents" || Object.keys(scope).length !== 2) return { ok: false, code: "bad_scope" };
  const ids = scope["agentIds"];
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > EXPORT_AGENTS_MAX || !ids.every((x) => typeof x === "string" && isValidId(x)) || new Set(ids).size !== ids.length) return { ok: false, code: "bad_scope" };
  for (const k of ["browser", "vault"] as const) {
    if (b[k] === undefined || b[k] === false) continue;
    return { ok: false, code: b[k] === true ? "include_not_supported_yet" : "bad_body" };
  }
  if (!passphraseOk(b["passphrase"])) return { ok: false, code: "bad_passphrase" };
  return { ok: true, value: { agentIds: ids as string[], passphrase: b["passphrase"] as string } };
}
