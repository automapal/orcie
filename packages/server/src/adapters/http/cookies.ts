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

/**
 * D94: the device id, so a sign-in from a device that never signed in before can be told apart (never an IP address).
 * Long-lived and HttpOnly; SameSite=Lax so it comes along on the top-level return from Google, where the sign-in is made.
 */
export const deviceCookieName = (publicMode: boolean) => (publicMode ? "__Host-orcie_dev" : "orcie_dev");
export const DEVICE_COOKIE_MAX_AGE_S = 400 * 24 * 3600;
export function deviceCookie(o: { publicMode: boolean; value: string }): string {
  return `${deviceCookieName(o.publicMode)}=${o.value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_COOKIE_MAX_AGE_S}${o.publicMode ? "; Secure" : ""}`;
}
