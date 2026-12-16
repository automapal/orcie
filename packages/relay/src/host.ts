// C1 routing (cloud-connect.md, "Relay routing and cache"): by the Host header, an exact match on `{name}.user.orcie.automapal.com`
// only (one label, then NAME_DOMAIN); `{name}.orcie.automapal.com` and any other depth are refused. A suffix, an extra label, a trailing dot, upper case, a port, an IP or a missing Host each gets the same fixed refusal.
import { checkName, NAME_DOMAIN } from "@orcie/contract";

/** The name a request is for, or undefined (refused `bad_host`). `domain` is NAME_DOMAIN outside tests. */
export function nameOfHost(host: unknown, domain = NAME_DOMAIN): string | undefined {
  if (typeof host !== "string" || host.length > 300) return undefined;
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return undefined;
  const name = host.slice(0, -suffix.length);
  // checkName accepts only one lower-case label: no dot, no upper case, no port, no trailing dot (the suffix would not match).
  return checkName(name) === "ok" ? name : undefined;
}

/** The relay's own refusals, each with its status and a fixed page. */
export const RELAY_ERRORS = {
  bad_host: { status: 400, text: "This address isn't an Orcie on user.orcie.automapal.com." },
  name_unknown: { status: 404, text: "No Orcie is using this address." },
  instance_offline: { status: 502, text: "This Orcie isn't connected right now. It may be switched off or offline." },
  cloud_unreachable: { status: 503, text: "The Orcie cloud can't be reached right now. Try again in a minute." },
  cap_reached: { status: 503, text: "This month's traffic allowance is used up. It starts again on the 1st (UTC)." },
  rate_limited: { status: 429, text: "Too many requests. Wait a minute and try again." },
  not_found: { status: 404, text: "Not found." },
  too_large: { status: 413, text: "That upload is too large for a visitor who isn't signed in." },
} as const;
export type RelayError = keyof typeof RELAY_ERRORS;

export function errorPage(code: RelayError): { status: number; headers: Record<string, string>; body: string } {
  const e = RELAY_ERRORS[code];
  const body = `<!doctype html><meta charset="utf-8"><title>Orcie</title><p>${e.text}</p><p><small>${code}</small></p>\n`;
  return { status: e.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-orcie-relay-error": code, "content-security-policy": "default-src 'none'" }, body };
}

/** How many Host headers a request carried, from its raw header list (a duplicate is refused on every public path). */
export const hostCount = (raw: string[]): number => raw.filter((_, i) => i % 2 === 0 && raw[i]!.toLowerCase() === "host").length;
/** The only request targets a public path takes: origin-form, one leading slash (never absolute-form, never `//host/...`). */
export const originForm = (target: string | undefined): boolean => typeof target === "string" && target.startsWith("/") && !target.startsWith("//");
