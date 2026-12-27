// #1440 slice 3b [automapal-orcie-frontend] (docs/design/plugin-host.md §2 "Owner-set URL slots", §7): the checks an owner-set URL
// passes before its host is shown on the approval and update cards. They mirror the server's `urlSlotSyntax`
// (packages/server/src/adapters/plugin-url-slot.ts), which checks again and adds the lookup (private_address, unreachable). Only the
// host ever leaves this module for display: the path and query can be the credential, so they are never shown.

export const URL_SLOT_MAX_CHARS = 2048;
export const URL_SLOT_REASONS = [
  "bad_url", "too_long", "not_https", "bad_port", "userinfo", "fragment", "ip_literal", "host_invalid", "private_address", "unreachable",
] as const;
export type UrlSlotReason = (typeof URL_SLOT_REASONS)[number];
export type UrlSlotCheck = { readonly ok: true; readonly host: string } | { readonly ok: false; readonly reason: UrlSlotReason };

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The checks that need no lookup: https on 443, no userinfo or fragment, an exact DNS name with a dot (no IP literal, not localhost). */
export function urlSlotSyntax(v: string): UrlSlotCheck {
  if (v === "") return { ok: false, reason: "bad_url" };
  if (v.length > URL_SLOT_MAX_CHARS) return { ok: false, reason: "too_long" };
  let u: URL;
  try { u = new URL(v); } catch { return { ok: false, reason: "bad_url" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (u.port !== "") return { ok: false, reason: "bad_port" };
  if (u.username !== "" || u.password !== "") return { ok: false, reason: "userinfo" };
  if (u.hash !== "" || v.includes("#")) return { ok: false, reason: "fragment" };
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || IPV4.test(host)) return { ok: false, reason: "ip_literal" };
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 || !labels.every((l) => LABEL.test(l)) || /^[0-9]+$/.test(labels[labels.length - 1]!)) return { ok: false, reason: "host_invalid" };
  if (host === "localhost" || host.endsWith(".localhost")) return { ok: false, reason: "host_invalid" };
  return { ok: true, host };
}

/** A refusal's reason as the server sends it, or undefined when it isn't one of the known words. */
export function urlSlotReasonOf(v: unknown): UrlSlotReason | undefined {
  return URL_SLOT_REASONS.find((r) => r === v);
}
