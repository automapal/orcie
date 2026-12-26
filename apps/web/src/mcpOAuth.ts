/**
 * #1364 OAuth sign-in [automapal-orcie-fe-4]: what the page keeps while the owner is at the provider's sign-in page.
 *
 * POST /api/mcp-oauth/start answers the provider's address; the provider sends the owner back to GET /api/mcp-oauth/callback,
 * which lands on /settings?mcp_oauth=back (or =error). The page then finishes with POST /api/mcp-oauth/complete {state}, in the
 * same session. The state is the one-time value in the sign-in address, not a secret the page could misuse: the server also checks
 * the session. It is kept in localStorage, not sessionStorage, so a provider that opens its page in a new tab still comes back to
 * one that can finish.
 */
const KEY = "orcie.mcpOAuth";
/** As long as the server keeps a flow open (OAUTH_LIMITS.flowTtlMs is 10 minutes); an older one is dropped unread. */
const MAX_AGE_MS = 15 * 60_000;

export type McpOAuthPending = { readonly state: string; readonly name: string; readonly adding: boolean };
export type McpOAuthLanding = "back" | "error";

export function rememberMcpOAuth(authorizeUrl: string, name: string, adding: boolean): boolean {
  let state: string | null = null;
  try { state = new URL(authorizeUrl).searchParams.get("state"); } catch { /* not a URL */ }
  if (!state) return false;
  try { localStorage.setItem(KEY, JSON.stringify({ state, name, adding, at: Date.now() })); } catch { return false; }
  return true;
}

/** The flow this browser started, once: it is removed as it is read. */
export function takeMcpOAuth(now = Date.now()): McpOAuthPending | undefined {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); localStorage.removeItem(KEY); } catch { return undefined; }
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { state?: unknown; name?: unknown; adding?: unknown; at?: unknown };
    if (typeof v.state !== "string" || v.state === "" || typeof v.name !== "string") return undefined;
    if (typeof v.at !== "number" || now - v.at > MAX_AGE_MS) return undefined;
    return { state: v.state, name: v.name, adding: v.adding === true };
  } catch { return undefined; }
}

let landed: McpOAuthLanding | undefined;
/**
 * Read `?mcp_oauth=` from the address (once, as Settings opens) and keep it for the Connectors section, which may mount only
 * after Settings has moved to it. True when there was one.
 */
export function noteMcpOAuthLanding(search: string): boolean {
  const v = new URLSearchParams(search).get("mcp_oauth");
  if (v !== "back" && v !== "error") return false;
  landed = v;
  return true;
}
export function takeMcpOAuthLanding(): McpOAuthLanding | undefined {
  const v = landed; landed = undefined; return v;
}
