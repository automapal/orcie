// C0: a stand-in for the Automapal cloud's signing side, for tests and ORCIE_TEST_LOGIN=1 only. It makes a root key, signing
// keys, root-signed key lists and sign-in assertions in exactly the form the real cloud sends, so the instance runs the same
// checks (domain/cloud-signin.ts) with no cloud.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { CLOUD_ISSUER, type Purpose } from "../domain/cloud-signin.js";

const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const rawX = (k: KeyObject) => k.export({ format: "jwk" }).x as string;

export function jws(typ: string, payload: unknown, key: KeyObject, kid?: string, extraHeader: Record<string, unknown> = {}): string {
  const head = b64u({ alg: "EdDSA", typ, ...(kid ? { kid } : {}), ...extraHeader });
  const body = b64u(payload);
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

export function createTestCloud(nowS: () => number) {
  const root = generateKeyPairSync("ed25519");
  const signing = new Map<string, { priv: KeyObject; pub: KeyObject }>();
  const addKey = (kid = randomBytes(6).toString("base64url")) => { const k = generateKeyPairSync("ed25519"); signing.set(kid, { priv: k.privateKey, pub: k.publicKey }); return kid; };
  let version = 0;
  const first = addKey();
  return {
    rootPublic: root.publicKey,
    rootX: rawX(root.publicKey),
    addKey,
    dropKey: (kid: string) => signing.delete(kid),
    firstKid: first,
    /** A root-signed list of the current keys, each valid `lifeS` (default 7 days); a new version each call unless given. */
    keyList(o: { lifeS?: number; version?: number; keys?: Array<{ kid: string; x: string; exp?: number }> } = {}) {
      const iat = nowS();
      const v = o.version ?? ++version;
      const keys = o.keys ?? [...signing].map(([kid, k]) => ({ kid, x: rawX(k.pub), exp: iat + (o.lifeS ?? 7 * 24 * 3600) }));
      return { version: v, token: jws("orcie-keys+jwt", { iss: CLOUD_ISSUER, version: v, iat, keys }, root.privateKey) };
    },
    /** An assertion for this instance, as the cloud's code exchange returns it. `over` replaces any claim. */
    assertion(p: { instanceId: string; purpose: Purpose; nonce: string; sub: string; email: string; name?: string; kid?: string; over?: Record<string, unknown>; header?: Record<string, unknown> }) {
      const kid = p.kid ?? first;
      const k = signing.get(kid);
      if (!k) throw new Error("no such key");
      const iat = nowS();
      return jws("orcie-signin+jwt", {
        iss: CLOUD_ISSUER, aud: p.instanceId, purpose: p.purpose, nonce: p.nonce, jti: randomBytes(18).toString("base64url"),
        iat, nbf: iat, exp: iat + 120, sub: p.sub, email: p.email, email_verified: true, name: p.name ?? p.email.split("@")[0], ...p.over,
      }, k.priv, kid, p.header);
    },
  };
}
export type TestCloud = ReturnType<typeof createTestCloud>;

/**
 * ORCIE_TEST_LOGIN=1 only: the whole cloud in process, behind the real client (cloud-client.ts) through a fetch stand-in, so
 * the routes run every check with no cloud. Registering is the test route's (it writes the registration the owner's approval at
 * the cloud would give); `authorize` stands in for the user at Google: it makes the one-time code the callback trades for the
 * assertion.
 */
export function createInProcessCloud(nowS: () => number) {
  const cloud = createTestCloud(nowS);
  const codes = new Map<string, { assertion: string; exp: number }>();
  let list: string | undefined; // signed once: the same list again is accepted, a re-signed one of the same version is not
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/v1/keys" && (init?.method ?? "GET") === "GET") return new Response((list ??= cloud.keyList({ version: 1 }).token), { status: 200 });
    if (u.pathname === "/api/v1/signin/exchange" && init?.method === "POST") {
      let code: unknown;
      try { code = (JSON.parse(String(init.body)) as { code?: unknown }).code; } catch { return new Response("", { status: 400 }); }
      const c = typeof code === "string" ? codes.get(code) : undefined;
      if (typeof code === "string") codes.delete(code);
      if (!c || c.exp < nowS()) return new Response("", { status: 400 });
      return Response.json({ assertion: c.assertion });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return {
    cloud,
    base: "https://cloud.test.invalid",
    fetch: fetchFn,
    authorize(p: Parameters<TestCloud["assertion"]>[0]): string {
      const code = randomBytes(18).toString("base64url");
      codes.set(code, { assertion: cloud.assertion(p), exp: nowS() + 120 });
      return code;
    },
  };
}
