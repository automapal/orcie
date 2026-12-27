// #1440 slice 3b [automapal-orcie-be]: owner-set URL slots (docs/design/plugin-host.md §2 "Owner-set URL slots", §7).
// The owner types an https URL into a `"url": true` slot. Its host, never its path or query, is what the owner approves, for that slot
// only: it is not a `net` grant. The same checks run when the owner sets it (`checkUrlSlot`, at approval and in the secrets PUT) and on
// every `fetch` (`urlSlotSyntax` there; plugin-fetch.ts resolves and pins on its own). `planSecretsPut` is the PUT's decision: a URL
// whose host differs from the approved one is held for a new approval (202 `{held: true}`) and nothing from that request is saved.
// A refusal carries a fixed reason, never the URL.
import { isIP } from "node:net";
import type { PluginSecretSlot } from "@orcie/contract";
import { refusedAddress, type Resolve } from "./mcp-egress.js";

/** The longest URL an owner may set. */
export const URL_SLOT_MAX_CHARS = 2048;

export const URL_SLOT_REASONS = [
  "bad_url", "too_long", "not_https", "bad_port", "userinfo", "fragment", "ip_literal", "host_invalid", "private_address", "unreachable",
] as const;
export type UrlSlotReason = (typeof URL_SLOT_REASONS)[number];
export type UrlSlotCheck = { readonly ok: true; readonly host: string } | { readonly ok: false; readonly reason: UrlSlotReason };

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The checks that need no lookup: https on 443, no userinfo or fragment, an exact DNS name with a dot (no IP literal, not localhost). */
export function urlSlotSyntax(v: unknown): UrlSlotCheck & { readonly url?: URL } {
  if (typeof v !== "string" || v === "") return { ok: false, reason: "bad_url" };
  if (v.length > URL_SLOT_MAX_CHARS) return { ok: false, reason: "too_long" };
  let u: URL;
  try { u = new URL(v); } catch { return { ok: false, reason: "bad_url" }; }
  if (u.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (u.port !== "") return { ok: false, reason: "bad_port" }; // ":443" normalises to ""
  if (u.username !== "" || u.password !== "") return { ok: false, reason: "userinfo" };
  if (u.hash !== "" || v.includes("#")) return { ok: false, reason: "fragment" }; // a bare "#" leaves `hash` empty
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || isIP(host)) return { ok: false, reason: "ip_literal" }; // the parser has already turned 0x5db8d822 into dotted form
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 || !labels.every((l) => LABEL.test(l)) || /^[0-9]+$/.test(labels[labels.length - 1]!)) return { ok: false, reason: "host_invalid" };
  if (host === "localhost" || host.endsWith(".localhost")) return { ok: false, reason: "host_invalid" };
  return { ok: true, host, url: u };
}

export interface UrlSlotDeps {
  readonly resolve: Resolve;
  /** The server's own addresses (refused); mcp-egress.ts `ownAddresses()` in production. */
  readonly own?: ReadonlySet<string>;
}

/** Every check, the lookup included: each resolved address must be public and not the server's own. */
export async function checkUrlSlot(v: unknown, d: UrlSlotDeps): Promise<UrlSlotCheck> {
  const s = urlSlotSyntax(v);
  if (!s.ok) return s;
  let ips: string[];
  try { ips = await d.resolve(s.host); } catch { return { ok: false, reason: "unreachable" }; }
  if (ips.length === 0) return { ok: false, reason: "unreachable" };
  if (ips.some((ip) => refusedAddress(ip, false, d.own) !== undefined)) return { ok: false, reason: "private_address" };
  return { ok: true, host: s.host };
}

/** How a URL slot's grant reads on the approval audit line (`plugin.approved`). */
export function urlGrantText(name: string, host: string): string {
  return `url: ${name}=${host}`;
}

export type SecretsPutPlan =
  | { readonly kind: "set" }
  | { readonly kind: "held"; readonly status: 202; readonly body: { readonly held: true }; readonly hosts: readonly { readonly name: string; readonly host: string }[] }
  | { readonly kind: "refused"; readonly name: string; readonly reason: UrlSlotReason };

/**
 * The secrets PUT's decision for its URL slots. `approved` is each URL slot's approved host. A value that fails a check refuses the
 * whole request; a host that differs from the approved one (or a slot never approved) holds it: the route answers 202 `{held: true}`,
 * saves nothing from the request, and shows the owner a new approval for `hosts` (which then writes `plugin.approved`). Otherwise the
 * route saves as before (`plugin.secret.set`). An empty value clears the slot and needs no approval.
 */
export async function planSecretsPut(
  p: { readonly slots: readonly PluginSecretSlot[]; readonly approved: Readonly<Record<string, string>>; readonly values: Readonly<Record<string, string>> },
  d: UrlSlotDeps,
): Promise<SecretsPutPlan> {
  const held: { name: string; host: string }[] = [];
  for (const slot of p.slots) {
    if (slot.url !== true || !Object.hasOwn(p.values, slot.name)) continue;
    const v = p.values[slot.name];
    if (v === "") continue;
    const c = await checkUrlSlot(v, d);
    if (!c.ok) return { kind: "refused", name: slot.name, reason: c.reason };
    if (p.approved[slot.name] !== c.host) held.push({ name: slot.name, host: c.host });
  }
  return held.length > 0 ? { kind: "held", status: 202, body: { held: true }, hosts: held } : { kind: "set" };
}

// [automapal-orcie-be]
