// #1632 slice 1 (d1632-signin-plugins.md §1, §2): one internal shape for every way to sign in, and the key a sign-in is found by.
// A person is found by (source, tenant, sub) only, never by email. Google is the first source behind it; plugins follow (slice 3).
import { pkceChallenge, verifyIdToken, type IdentityProvider } from "./google-idp.js";

/** The stable key of a sign-in (§2): which source vouched, for which issuer or tenant, and the account id it gave. */
export interface LinkKey { readonly source: string; readonly tenant: string; readonly sub: string }

/**
 * Google's tenant: one fixed value for both issuer forms Google signs with (`https://accounts.google.com` and
 * `accounts.google.com`), so the same Google account is one identity whichever form a token carries (§2, nit b of #1641).
 */
export const GOOGLE_TENANT = "accounts.google.com";

/** The sources the old `people.google_sub` column held, each with its own prefix (none for Google). */
export const LEGACY_SOURCES = ["google", "cloud", "idp"] as const;

/**
 * The link for a value of the old `people.google_sub` column: a bare Google sub, `cloud:<sub>` (the cloud's pairwise sub, D84),
 * or `idp:<uid>` (an Automapal email account bound as owner, D143). Google subs never hold a colon (verifyIdToken), so the
 * prefixes cannot collide with one.
 */
export function linkKeyOf(legacySub: string): LinkKey {
  if (legacySub.startsWith("cloud:")) return { source: "cloud", tenant: "", sub: legacySub.slice("cloud:".length) };
  if (legacySub.startsWith("idp:")) return { source: "idp", tenant: "", sub: legacySub.slice("idp:".length) };
  return { source: "google", tenant: GOOGLE_TENANT, sub: legacySub };
}

/** The old column's value for a link, while the column is still written (one release); undefined for any other source. */
export function legacySubOf(k: LinkKey): string | undefined {
  if (k.source === "google" && k.tenant === GOOGLE_TENANT) return k.sub;
  if ((k.source === "cloud" || k.source === "idp") && k.tenant === "") return `${k.source}:${k.sub}`;
  return undefined;
}

/** What a source says about the person who signed in. Email and name are display hints only. */
export interface SigninResult { readonly link: LinkKey; readonly email: string; readonly emailVerified: boolean; readonly name: string }

/** §1: the one interface core drives a sign-in through. */
export interface SigninSource {
  readonly id: string;
  readonly kind: "builtin" | "plugin";
  readonly label: string;
  /** The address to send the browser to. */
  begin(a: { state: string; nonce: string; verifier: string; redirectUri: string }): string;
  /** Trades the callback's code for a checked identity; undefined when anything fails. */
  complete(a: { code: string; verifier: string; nonce: string; redirectUri: string; now: Date }): Promise<SigninResult | undefined>;
}

/** Google behind SigninSource: the same authorize, exchange and token checks as before, with the fixed tenant. */
export function googleSigninSource(idp: IdentityProvider, client: () => { clientId: string; clientSecret: string } | undefined): SigninSource {
  return {
    id: "google",
    kind: "builtin",
    label: "Google",
    begin({ state, nonce, verifier, redirectUri }) {
      const c = client();
      if (!c) throw new Error("sign-in is not configured");
      return idp.authorizeUrl({ clientId: c.clientId, redirectUri, state, nonce, codeChallenge: pkceChallenge(verifier) });
    },
    async complete({ code, verifier, nonce, redirectUri, now }) {
      const c = client();
      if (!c) return undefined;
      try {
        const token = await idp.exchange({ code, codeVerifier: verifier, clientId: c.clientId, clientSecret: c.clientSecret, redirectUri });
        const claims = await verifyIdToken(idp, token, { clientId: c.clientId, nonce, now });
        if (!claims) return undefined;
        return { link: { source: "google", tenant: GOOGLE_TENANT, sub: claims.sub }, email: claims.email, emailVerified: claims.emailVerified, name: claims.name };
      } catch { return undefined; }
    },
  };
}

/**
 * The link for a plugin sign-in (§2, §6): the plugin's source id, its tenant or `""` when it gave none (a plugin built on the
 * SDK before `tenant` existed), and its sub.
 */
export function pluginLinkKey(sourceId: string, identity: { readonly sub: string; readonly tenant?: string }): LinkKey {
  return { source: sourceId, tenant: identity.tenant ?? "", sub: identity.sub };
}
