// A stand-in for Google, as far as the cloud sees it, for tests only: the authorize step (`consent`), the token endpoint (checks
// PKCE, client, secret, redirect address, single use) and the signing keys. The cloud's real Google client talks to it through
// an injected fetch.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

/** Google, as far as the cloud sees it: the token endpoint (checks PKCE, client, secret, redirect, single use) and the keys. */
export function makeFakeGoogle(o: { clientId: string; secret: string; nowS: () => number }) {
  const CLIENT_ID = o.clientId, SECRET = o.secret;
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "g1";
  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string; claims: Record<string, unknown> }>();
  const seen: { url: string; body: string }[] = [];
  const idToken = (claims: Record<string, unknown>) => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc(claims)}`;
    return `${head}.${sign("RSA-SHA256", Buffer.from(head), rsa.privateKey).toString("base64url")}`;
  };
  const doFetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    seen.push({ url: u, body: String(init?.body ?? "") });
    if (u === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [{ ...rsa.publicKey.export({ format: "jwk" }), kid, kty: "RSA", alg: "RS256" }] });
    if (u === "https://oauth2.googleapis.com/token") {
      const f = new URLSearchParams(String(init?.body));
      const c = codes.get(f.get("code") ?? "");
      codes.delete(f.get("code") ?? "");
      const pk = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
      if (!c || f.get("client_id") !== CLIENT_ID || f.get("client_secret") !== SECRET || f.get("redirect_uri") !== c.redirectUri || pk !== c.challenge || f.get("grant_type") !== "authorization_code") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ id_token: idToken({ iss: "https://accounts.google.com", aud: CLIENT_ID, iat: o.nowS(), exp: o.nowS() + 3600, nonce: c.nonce, ...c.claims }) });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return {
    doFetch, seen, idToken, publicKey: rsa.publicKey, kid,
    /** The user at Google's consent screen, for the authorize URL the cloud sent them to. */
    consent(authorizeUrl: string, claims: Record<string, unknown> = {}) {
      const u = new URL(authorizeUrl);
      if (u.origin + u.pathname !== "https://accounts.google.com/o/oauth2/v2/auth" || u.searchParams.get("code_challenge_method") !== "S256" || u.searchParams.get("client_id") !== CLIENT_ID) throw new Error(`not a Google authorize URL: ${authorizeUrl}`);
      const code = randomBytes(12).toString("base64url");
      codes.set(code, { challenge: u.searchParams.get("code_challenge")!, nonce: u.searchParams.get("nonce")!, redirectUri: u.searchParams.get("redirect_uri")!, claims: { sub: "google-sub-1", email: "Owner@Example.com", email_verified: true, name: "Owner", ...claims } });
      return { code, state: u.searchParams.get("state")! };
    },
  };
}

