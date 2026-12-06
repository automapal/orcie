// D69 (the part that ships alone): while a turn of this agent holds a password, the sidecar's own MCP bridge enforces the same
// rule as the server's PreToolUse decision (packages/server/src/domain/vault-egress.ts), so a call sent straight to the socket
// from the agent's container, past the hook, is held to it too. The server sets the hold (`hold` control command) before the
// secret leaves and lifts it when no turn of the agent holds one. A server test checks that both lists are the same.

/** Browser steps allowed on the open page while a password is held (vault-egress.ts BROWSER_SAFE_AFTER_GET, same names). */
export const SAFE_AFTER_GET = ["click", "type", "fill_form", "press_key", "select_option", "hover", "wait_for", "handle_dialog", "snapshot", "take_screenshot"];

/** The host of an https URL without user info, lower case, or undefined (vault-egress.ts httpsHost). */
export function httpsHost(v) {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname ? u.hostname.toLowerCase() : undefined;
  } catch { return undefined; }
}

/**
 * Whether one MCP tools/call may run. `hosts` is the held entries' hosts (null: no hold; []: the sidecar has not been told yet,
 * everything refused). While held: a safe step, or
 * browser_navigate to an https URL whose host is every held entry's host. Everything else (an unknown name too) is refused.
 */
export function holdAllows(hosts, name, args) {
  if (hosts === null) return { allow: true };
  if (hosts.length === 0) return { allow: false, reason: "the browser is not ready for this turn yet; try again in your next turn" };
  const step = String(name ?? "").replace(/^browser_/, "");
  if (SAFE_AFTER_GET.includes(step)) return { allow: true };
  if (step === "navigate") {
    const host = httpsHost(args && typeof args === "object" ? args.url : undefined);
    if (host !== undefined && hosts.every((h) => h === host)) return { allow: true };
    return { allow: false, reason: "only the login's own https host can be reached after vault_get (a password is in use)" };
  }
  return { allow: false, reason: `${step.slice(0, 60)} is not allowed after vault_get (a password is in use)` };
}

/**
 * browser_navigate goes to an http(s) URL or about:blank only, with or without a hold (QA on b0c64b2). A `javascript:` URL would
 * run a script in the page without passing D67's page-script check, and data:, file:, blob: or chrome: pages are not the
 * agent's to open either.
 */
export function navigateAllowed(args) {
  const url = args && typeof args === "object" ? args.url : undefined;
  if (typeof url !== "string") return { allow: false, reason: "browser_navigate needs a url" };
  if (url.trim() === "about:blank") return { allow: true };
  let u; try { u = new URL(url.trim()); } catch { return { allow: false, reason: "browser_navigate needs a full http or https URL" }; }
  return u.protocol === "https:" || u.protocol === "http:" ? { allow: true } : { allow: false, reason: "browser_navigate opens http and https pages only" };
}

/** The hosts of a `hold` control command: 1 to 8 lower-case host names, or undefined if malformed. */
export function holdHosts(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 8) return undefined;
  const out = [];
  for (const h of v) { if (typeof h !== "string" || !/^[a-z0-9.-]{1,253}$/.test(h)) return undefined; out.push(h); }
  return out;
}
