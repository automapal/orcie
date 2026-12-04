// Cookie settings in one place (spec 04 sections 1 and 4). Host-only always (no Domain). On HTTPS (public mode, C1) cookies get
// the __Host- prefix and Secure, which pins them to this exact host and path; the loopback install runs on plain http, where
// browsers do not reliably keep Secure cookies, so there they are host-only without the prefix.

export const sessionCookieName = (publicMode: boolean) => (publicMode ? "__Host-sid" : "sid");
export const preSigninCookieName = (publicMode: boolean) => (publicMode ? "__Host-orcie_pre" : "orcie_pre");

/** The session cookie: never sent cross-site. */
export function sessionCookieAttrs(o: { publicMode: boolean; maxAgeSec: number }): string {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${o.maxAgeSec}${o.publicMode ? "; Secure" : ""}`;
}

/**
 * The pre-sign-in cookie that ties a Google callback to the browser that started it. SameSite=Lax, because the callback is a
 * top-level navigation back from Google, which a Strict cookie would not survive. Short-lived and single use.
 */
export function preSigninCookie(o: { publicMode: boolean; value: string; maxAgeSec: number }): string {
  return `${preSigninCookieName(o.publicMode)}=${o.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${o.maxAgeSec}${o.publicMode ? "; Secure" : ""}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
