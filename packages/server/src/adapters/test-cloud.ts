// C0: a stand-in for the Automapal cloud's signing side, for tests and ORCIE_TEST_LOGIN=1 only. It makes a root key, signing
// keys, root-signed key lists and sign-in assertions in exactly the form the real cloud sends, so the instance runs the same
// checks (domain/cloud-signin.ts) with no cloud.
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { checkName } from "@orcie/contract";
import { CLOUD_ISSUER, KEY_LIST_MIN_VERSION, type Purpose } from "../domain/cloud-signin.js";
import { GOOGLE_CLIENT_ID } from "../domain/google-idtoken.js";
import { GOOGLE_JWKS_URL } from "./google-keys.js";
import { d84RegisterText } from "./cloud-client.js";

/**
 * D84, tests and ORCIE_TEST_LOGIN=1 only: Google's side. An RS256 key in a published key set (served at Google's fixed JWKS URL
 * through `fetch`) and ID tokens in Google's form, so the instance runs its real token checks (domain/google-idtoken.ts).
 */
export function createTestGoogle(nowS: () => number) {
  const kid = "test-google-1";
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = k.publicKey.export({ format: "jwk" }) as { n: string; e: string };
  let fetches = 0;
  return {
    kid,
    publicKey: k.publicKey,
    fetches: () => fetches,
    fetch: (async (url: string | URL) => {
      if (String(url) !== GOOGLE_JWKS_URL) return new Response("", { status: 404 });
      fetches++;
      return Response.json({ keys: [{ kty: "RSA", alg: "RS256", use: "sig", kid, n: jwk.n, e: jwk.e }] });
    }) as typeof fetch,
    /** An ID token as Google issues it. `over` replaces any claim, `header` any header field; `key` signs with another RSA key. */
    idToken(p: { nonce: string; sub: string; email: string; name?: string; over?: Record<string, unknown>; header?: Record<string, unknown>; key?: KeyObject }): string {
      const iat = nowS();
      const head = b64u({ alg: "RS256", kid, typ: "JWT", ...p.header });
      const body = b64u({ iss: "https://accounts.google.com", azp: GOOGLE_CLIENT_ID, aud: GOOGLE_CLIENT_ID, sub: p.sub, email: p.email, email_verified: true, nonce: p.nonce, name: p.name ?? p.email.split("@")[0], iat, exp: iat + 3600, ...p.over });
      return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), p.key ?? k.privateKey).toString("base64url")}`;
    },
  };
}
export type TestGoogle = ReturnType<typeof createTestGoogle>;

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
  let version = KEY_LIST_MIN_VERSION; // as tools/cloud-root.mjs numbers them: never below the release's minimum
  const first = addKey();
  return {
    rootPublic: root.publicKey,
    rootX: rawX(root.publicKey),
    addKey,
    dropKey: (kid: string) => signing.delete(kid),
    firstKid: first,
    /** A root-signed list of the current keys, each valid `lifeS` (default 7 days); a new version each call unless given (`version` is added to KEY_LIST_MIN_VERSION, so 1 is the first acceptable one). */
    keyList(o: { lifeS?: number; version?: number; keys?: Array<{ kid: string; x: string; exp?: number }> } = {}) {
      const iat = nowS();
      const v = o.version !== undefined ? KEY_LIST_MIN_VERSION + o.version : ++version;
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
  const google = createTestGoogle(nowS);
  // D84 Connect requests: the owner's approval at the cloud (and Google's token for it) comes from the test, by `connect.approve`.
  const connects = new Map<string, { pk: string; challenge: string; name: string; nonce: string; state: "pending" | "declined" | { idToken: string } }>();
  const state0 = { connectCalls: 0, completeCalls: 0 };
  const codes = new Map<string, { assertion: string; exp: number; nonce: string; instanceId: string }>();
  const requests = new Map<string, { pk: string; challenge: string }>();
  const instances = new Map<string, string>(); // instance id -> raw public key, once registered
  const names = new Map<string, { name: string; revoked: boolean }>(); // by instance id
  const nameRequests = new Map<string, { instanceId: string; name: string }>();
  const nonces = new Set<string>();
  const state: { holdNames: boolean; failDelete: boolean; oldCloud: boolean; lastRegister?: Record<string, unknown> } = { holdNames: false, failDelete: false, oldCloud: false };
  const base = "https://cloud.test.invalid";
  let list: string | undefined; // signed once: the same list again is accepted, a re-signed one of the same version is not
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/api/v1/keys" && (init?.method ?? "GET") === "GET") return new Response((list ??= cloud.keyList({ version: 1 }).token), { status: 200 });
    if (u.pathname === "/api/v1/signin/exchange" && init?.method === "POST") {
      let b: { code?: unknown; nonce?: unknown; instance_id?: unknown; iat?: unknown };
      try { b = JSON.parse(String(init.body)) as typeof b; } catch { return new Response("", { status: 400 }); }
      const c = typeof b.code === "string" ? codes.get(b.code) : undefined;
      if (typeof b.code === "string") codes.delete(b.code);
      // As the cloud does: the code's own instance, the nonce /signin was given, and an iat within 30 s.
      if (!c || c.exp < nowS() || b.nonce !== c.nonce || b.instance_id !== c.instanceId || typeof b.iat !== "number" || Math.abs(b.iat - nowS()) > 30) return new Response("", { status: 400 });
      return Response.json({ assertion: c.assertion });
    }
    // Registration: the owner's approval is taken as given; the key proof is checked as the cloud does.
    if (u.pathname === "/api/v1/instances" && init?.method === "POST") {
      let d84: Record<string, unknown> | undefined; try { const b = JSON.parse(String(init.body)) as Record<string, unknown>; if ("sig" in b) d84 = b; } catch { d84 = undefined; }
      if (d84) {
        // D84: checked as the cloud does: the instance key over the labelled fields, a fresh iat, a valid name that isn't taken.
        state.lastRegister = d84;
        state0.connectCalls++;
        const { public_key: pk, name, nonce, iat, sig } = d84;
        if (typeof pk !== "string" || typeof name !== "string" || typeof nonce !== "string" || typeof iat !== "number" || typeof sig !== "string" || Math.abs(iat - nowS()) > 300) return Response.json({ error: "malformed" }, { status: 400 });
        let ok = false;
        try { ok = verify(null, Buffer.from(d84RegisterText({ public_key: pk, name, nonce, iat })), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url")); } catch { ok = false; }
        if (!ok) return Response.json({ error: "bad_signature" }, { status: 400 });
        const c = checkName(name);
        if (c !== "ok") return Response.json({ error: c }, { status: 400 });
        if ([...names.values()].some((v) => v.name === name) || [...connects.values()].some((v) => v.name === name && typeof v.state === "object")) return Response.json({ error: "name_taken" }, { status: 409 });
        const id = randomBytes(9).toString("base64url"), challenge = randomBytes(32).toString("base64url");
        connects.set(id, { pk, challenge, name, nonce, state: "pending" });
        return Response.json({ request_id: id, challenge, approve_url: `${base}/approve/${id}` });
      }
      let pk: unknown; try { const b = JSON.parse(String(init.body)) as { public_key?: unknown }; pk = b.public_key; state.lastRegister = b as Record<string, unknown>; } catch { pk = undefined; }
      if (typeof pk !== "string") return new Response("", { status: 400 });
      const id = randomBytes(9).toString("base64url"), challenge = randomBytes(32).toString("base64url");
      requests.set(id, { pk, challenge });
      return Response.json({ request_id: id, challenge, approve_url: `${base}/approve/${id}` });
    }
    const m = /^\/api\/v1\/instances\/([A-Za-z0-9_-]+)\/complete$/.exec(u.pathname);
    if (m && init?.method === "POST" && connects.has(m[1]!)) {
      const r = connects.get(m[1]!)!;
      state0.completeCalls++;
      let sig: unknown; try { sig = (JSON.parse(String(init.body)) as { signature?: unknown }).signature; } catch { sig = undefined; }
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: r.pk }, format: "jwk" });
      if (typeof sig !== "string" || !verify(null, Buffer.from(`orcie-c0-register\n${r.challenge}`), key, Buffer.from(sig, "base64url"))) return new Response("", { status: 404 });
      if (r.state === "pending") return Response.json({ state: "waiting" }, { status: 202 });
      if (r.state === "declined") { connects.delete(m[1]!); return Response.json({ error: "cancelled" }, { status: 410 }); }
      // As the cloud: the registration and the name were recorded on Approve; the token is handed over once.
      connects.delete(m[1]!);
      instances.set("inst_test", r.pk);
      names.set("inst_test", { name: r.name, revoked: false });
      return Response.json({ instance_id: "inst_test", name: r.name, id_token: r.state.idToken });
    }
    if (m && init?.method === "POST") {
      const r = requests.get(m[1]!);
      let sig: unknown; try { sig = (JSON.parse(String(init.body)) as { signature?: unknown }).signature; } catch { sig = undefined; }
      if (!r || typeof sig !== "string") return new Response("", { status: 400 });
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: r.pk }, format: "jwk" });
      if (!verify(null, Buffer.from(`orcie-c0-register\n${r.challenge}`), key, Buffer.from(sig, "base64url"))) return new Response("", { status: 403 });
      requests.delete(m[1]!);
      instances.set("inst_test", r.pk);
      return Response.json({ instance_id: "inst_test" });
    }
    // C1 names, checked as the cloud does (the instance key over orcie-c1-claim\n + body, iat within 30 s, each nonce once);
    // the owner's approval is taken as given unless `holdNames` is set.
    const signedBody = (): Record<string, unknown> | undefined => {
      const raw = String(init?.body ?? "");
      let b: Record<string, unknown>; try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return undefined; }
      const pk = typeof b["instance_id"] === "string" ? instances.get(b["instance_id"]) : undefined;
      const sig = new Headers(init?.headers).get("orcie-instance-signature") ?? "";
      if (!pk || typeof b["iat"] !== "number" || Math.abs(b["iat"] - nowS()) > 30 || typeof b["nonce"] !== "string" || nonces.has(b["nonce"])) return undefined;
      if (!verify(null, Buffer.from(`orcie-c1-claim\n${raw}`), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url"))) return undefined;
      nonces.add(b["nonce"]);
      return b;
    };
    if (u.pathname === "/api/v1/names" && init?.method === "POST") {
      const b = signedBody();
      if (!b) return new Response("", { status: 404 });
      const name = String(b["name"]);
      const c = checkName(name);
      if (c !== "ok") return Response.json({ error: c }, { status: 400 });
      const owner = [...names].find(([, v]) => v.name === name);
      if (owner && owner[0] !== b["instance_id"]) return Response.json({ error: "name_taken" }, { status: 409 });
      const id = randomBytes(16).toString("base64url");
      nameRequests.set(id, { instanceId: String(b["instance_id"]), name });
      return Response.json({ request_id: id, approve_url: `${base}/approve?request=${id}&purpose=name` });
    }
    // Disconnect: the same checks, over orcie-c1-delete\n; the instance and its name are gone, and every later call is a 404.
    if (u.pathname === "/api/v1/instances/delete" && init?.method === "POST") {
      if (state.oldCloud) return Response.json({ error: "not_found" }, { status: 404 });
      const raw = String(init.body ?? "");
      let b: Record<string, unknown>; try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return new Response("", { status: 404 }); }
      const id = typeof b["instance_id"] === "string" ? b["instance_id"] : "";
      const pk = instances.get(id);
      if (!pk) return Response.json({ error: "unknown_instance" }, { status: 404 });
      const sig = new Headers(init.headers).get("orcie-instance-signature") ?? "";
      if (typeof b["iat"] !== "number" || Math.abs(b["iat"] - nowS()) > 300 || typeof b["nonce"] !== "string" || nonces.has(b["nonce"])) return new Response("", { status: 404 });
      if (!verify(null, Buffer.from(`orcie-c1-delete\n${raw}`), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url"))) return new Response("", { status: 404 });
      nonces.add(b["nonce"]);
      if (state.failDelete) return new Response("", { status: 503 });
      instances.delete(id); names.delete(id);
      for (const [rid, r] of nameRequests) if (r.instanceId === id) nameRequests.delete(rid);
      return Response.json({ deleted: true });
    }
    const nc = /^\/api\/v1\/names\/([A-Za-z0-9_-]{22})\/complete$/.exec(u.pathname);
    if (nc && init?.method === "POST") {
      const b = signedBody();
      const r = nameRequests.get(nc[1]!);
      if (!b || !r || r.instanceId !== b["instance_id"] || b["request_id"] !== nc[1]) return new Response("", { status: 404 });
      if (state.holdNames) return Response.json({ state: "waiting" }, { status: 202 });
      nameRequests.delete(nc[1]!);
      const old = names.get(r.instanceId);
      names.set(r.instanceId, { name: r.name, revoked: false });
      return Response.json({ name: r.name, name_changed: !!old && old.name !== r.name });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const latest = () => [...connects].reverse().find(([, v]) => v.state === "pending");
  return {
    cloud,
    base,
    fetch: fetchFn,
    google,
    connect: {
      /** The waiting Connect request (the newest), as the cloud's approve page would show it. */
      pending(): { requestId: string; name: string; nonce: string } | undefined { const l = latest(); return l ? { requestId: l[0], name: l[1].name, nonce: l[1].nonce } : undefined; },
      /** The owner approves at the cloud and Google signs them in: an ID token with the request's nonce unless `over` changes it; `token` hands over any text instead. */
      approve(p: { sub: string; email: string; over?: Record<string, unknown>; header?: Record<string, unknown>; token?: string; otherKey?: boolean }): boolean {
        const l = latest();
        if (!l) return false;
        l[1].state = { idToken: p.token ?? google.idToken({ nonce: l[1].nonce, sub: p.sub, email: p.email, ...(p.over ? { over: p.over } : {}), ...(p.header ? { header: p.header } : {}), ...(p.otherKey ? { key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey } : {}) }) };
        return true;
      },
      /** Cancel at Google or on the cloud's page. */
      decline(): boolean { const l = latest(); if (!l) return false; l[1].state = "declined"; return true; },
      /** Whether the instance still holds a registration at the cloud (a signed delete removes it). */
      registered(): boolean { return instances.has("inst_test"); },
      calls: () => ({ ...state0 }),
    },
    names: {
      /** Claims wait (202) while set, as if the owner hadn't approved yet. */
      hold(on: boolean) { state.holdNames = on; },
      /** The cloud answers 503 to a signed delete (the instance and name stay), until turned off. */
      failDelete(on: boolean) { state.failDelete = on; },
      /** The cloud has no delete route yet: a plain 404, as the VM answers before the cloud part is deployed. */
      oldCloud(on: boolean) { state.oldCloud = on; },
      /** What the relay's lookup gets. */
      lookup(name: string): { instanceId: string; publicKey: string; revoked: boolean } | undefined {
        for (const [id, v] of names) if (v.name === name) return { instanceId: id, publicKey: instances.get(id)!, revoked: v.revoked };
        return undefined;
      },
      revoke(name: string) { for (const v of names.values()) if (v.name === name) v.revoked = true; },
      /** Another instance already holds `name`, so a claim for it is refused as taken. */
      take(name: string) { names.set("inst_other", { name, revoked: false }); },
      /** The body of the last register request (what the instance sent the cloud). */
      lastRegister(): Record<string, unknown> | undefined { return state.lastRegister; },
    },
    authorize(p: Parameters<TestCloud["assertion"]>[0]): string {
      const code = randomBytes(18).toString("base64url");
      codes.set(code, { assertion: cloud.assertion(p), exp: nowS() + 60, nonce: p.nonce, instanceId: p.instanceId });
      return code;
    },
  };
}
