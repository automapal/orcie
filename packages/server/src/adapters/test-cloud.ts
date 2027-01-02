// C0: a stand-in for the Automapal cloud's signing side, for tests and ORCIE_TEST_LOGIN=1 only. It makes a root key, signing
// keys, root-signed key lists and sign-in assertions in exactly the form the real cloud sends, so the instance runs the same
// checks (domain/cloud-signin.ts) with no cloud.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { checkName, INVITE_REQUEST_SKEW_S, inviteRequestMessage, NAME_DOMAIN, NAME_STATEMENT_TTL_S, NAME_STATEMENT_TYP } from "@orcie/contract";
import { CLOUD_ISSUER, KEY_LIST_MIN_VERSION, type Purpose } from "../domain/cloud-signin.js";
import { GOOGLE_CLIENT_ID, verifyGoogleIdToken } from "../domain/google-idtoken.js";
import type { GoogleKeys } from "./google-keys.js";
import { createIdpChecker } from "./idp-checker.js";
import { testRsaKey } from "./test-rsa.js";

/** The Identity Platform project the in-process cloud's email tokens belong to. */
export const TEST_IDP_PROJECT = "orcie-test-idp";

const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const rawX = (k: KeyObject) => k.export({ format: "jwk" }).x as string;

export function jws(typ: string, payload: unknown, key: KeyObject, kid?: string, extraHeader: Record<string, unknown> = {}): string {
  const head = b64u({ alg: "EdDSA", typ, ...(kid ? { kid } : {}), ...extraHeader });
  const body = b64u(payload);
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
}

export function createTestCloud(nowS: () => number, issuer: string = CLOUD_ISSUER) {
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
      return { version: v, token: jws("orcie-keys+jwt", { iss: issuer, version: v, iat, keys }, root.privateKey) };
    },
    /** An assertion for this instance, as the cloud's code exchange returns it. `over` replaces any claim. */
    assertion(p: { instanceId: string; purpose: Purpose; nonce: string; sub: string; email: string; name?: string; kid?: string; over?: Record<string, unknown>; header?: Record<string, unknown> }) {
      const kid = p.kid ?? first;
      const k = signing.get(kid);
      if (!k) throw new Error("no such key");
      const iat = nowS();
      return jws("orcie-signin+jwt", {
        iss: issuer, aud: p.instanceId, purpose: p.purpose, nonce: p.nonce, jti: randomBytes(18).toString("base64url"),
        iat, nbf: iat, exp: iat + 120, sub: p.sub, email: p.email, email_verified: true, name: p.name ?? p.email.split("@")[0], ...p.over,
      }, k.priv, kid, p.header);
    },
    /** D101: a name statement, as `GET /api/v1/names/{name}/statement` returns it. `over` replaces any claim. */
    statement(p: { name: string; instanceId: string; publicKey: string; kid?: string; typ?: string; over?: Record<string, unknown> }) {
      const kid = p.kid ?? first;
      const k = signing.get(kid);
      if (!k) throw new Error("no such key");
      const iat = nowS();
      return jws(p.typ ?? NAME_STATEMENT_TYP, { iss: issuer, name: p.name, instance_id: p.instanceId, public_key: p.publicKey, iat, exp: iat + NAME_STATEMENT_TTL_S, ...p.over }, k.priv, kid);
    },
    /** [automapal-orcie-fe-3] Q150c (#2038 §5): a chat push envelope over `body`, as the cloud sends it down the tunnel. `over` replaces any claim. */
    push(p: { instanceId: string; body: Buffer; kind?: "event" | "pair"; provider?: string; space?: string; bindingRef?: string; kid?: string; typ?: string; over?: Record<string, unknown> }) {
      const kid = p.kid ?? first;
      const k = signing.get(kid);
      if (!k) throw new Error("no such key");
      const iat = nowS();
      const kind = p.kind ?? "event";
      return jws(p.typ ?? "orcie-chat-push+jwt", {
        iss: issuer, aud: p.instanceId, jti: randomBytes(16).toString("base64url"), iat, exp: iat + 60, kind, provider: p.provider ?? "chat-test",
        space: p.space ?? "spaces/AAA", ...(kind === "event" ? { binding_ref: p.bindingRef ?? "bref_1" } : {}),
        body_sha256: createHash("sha256").update(p.body).digest("hex"), ...p.over,
      }, k.priv, kid);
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
/** What a test keeps across restarts of the server (the cloud would): registered keys and names, by instance id. */
export type InProcessCloudKeep = { instances: Map<string, string>; names: Map<string, { name: string; revoked: boolean }>; /** name-check answers this much later (tests that need a tunnel open first) */ nameCheckDelayMs?: number };
export const newInProcessCloudKeep = (): InProcessCloudKeep => ({ instances: new Map(), names: new Map() });

/** D92 (public e2e): what makes the in-process cloud serve a real relay and several instances over HTTP (test-cloud-http.ts). */
export interface InProcessCloudOptions {
  /** The `iss` of the key list, assertions and statements (default: the official cloud's; a conformance run uses the cloud's own origin). */
  issuer?: string;
  /** The origin the approve links carry (default: an invalid host, since nothing is served there). */
  base?: string;
  /** Each registration gets its own instance id (default: the one id `inst_test`, which the in-process tests rely on). */
  uniqueIds?: boolean;
  /** The relay's public key: its signed lookups (GET /api/v1/names/<name>) are answered. */
  relayPublic?: KeyObject;
  /** Certificate orders (POST/GET /api/v1/certs): `issue` returns the chain for a CSR, after any delay the test wants. */
  certs?: { issue(name: string, csr: string): Promise<string> };
}
export function createInProcessCloud(nowS: () => number, keep?: InProcessCloudKeep, opts: InProcessCloudOptions = {}) {
  const cloud = createTestCloud(nowS, opts.issuer);
  const codes = new Map<string, { assertion: string; exp: number; nonce: string; instanceId: string; idToken?: string }>();
  const requests = new Map<string, { pk: string; challenge: string; d94?: { name: string; nonce: string; idToken?: string; taken?: boolean } }>();
  // D94: Google's stand-in. ID tokens are RS256 with this key, as Google signs them; the instance gets the key through `googleKeys`.
  const google = testRsaKey("cloud-google");
  const googleKid = randomBytes(8).toString("hex");
  const googleKeys: GoogleKeys = {
    check: async (token, c) => verifyGoogleIdToken(token, { keys: new Map([[googleKid, google.publicKey]]), clientId: c.clientId, nonce: c.nonce, nowS: c.nowS }),
    fetches: () => 0,
  };
  // D143: Identity Platform (email account) tokens, signed by their own key, as Google's securetoken keys would.
  const securetoken = testRsaKey("cloud-securetoken");
  const idpKid = randomBytes(8).toString("hex");
  const idpToken = (claims: Record<string, unknown>) => {
    const head = b64u({ alg: "RS256", kid: idpKid, typ: "JWT" }), body = b64u(claims);
    return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), securetoken.privateKey).toString("base64url")}`;
  };
  const idp = createIdpChecker({ project: TEST_IDP_PROJECT, nowMs: () => nowS() * 1000,
    doFetch: (async () => Response.json({ keys: [{ ...securetoken.publicKey.export({ format: "jwk" }), kid: idpKid, kty: "RSA", alg: "RS256" }] })) as typeof fetch });
  const idToken = (claims: Record<string, unknown>) => {
    const head = b64u({ alg: "RS256", kid: googleKid, typ: "JWT" }), body = b64u(claims);
    return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), google.privateKey).toString("base64url")}`;
  };
  const instances = keep?.instances ?? new Map<string, string>(); // instance id -> raw public key, once registered
  const names = keep?.names ?? new Map<string, { name: string; revoked: boolean }>(); // by instance id
  const nameRequests = new Map<string, { instanceId: string; name: string }>();
  const nonces = new Set<string>();
  const state: { holdNames: boolean; failDelete: boolean; oldCloud: boolean; lastRegister?: Record<string, unknown> } = { holdNames: false, failDelete: false, oldCloud: false };
  const base = opts.base ?? "https://cloud.test.invalid";
  const inviteNonces = new Set<string>();
  const invites = new Map<string, { id: string; a: string; b: string; aName: string; bName: string; state: "open" | "declined" | "cancelled" | "done"; last: string; bTold: boolean }>();
  const frames: Array<{ seq: number; inviteId: string; to: string; kind: string; from: string; payload: unknown }> = [];
  let frameSeq = 0;
  const certOrders = new Map<string, { instanceId: string; state: "pending" | "done" | "failed"; chain?: string }>();
  let list: string | undefined; // signed once: the same list again is accepted, a re-signed one of the same version is not
  const lookupName = (name: string): { instanceId: string; publicKey: string; revoked: boolean } | undefined => {
    for (const [id, v] of names) if (v.name === name) return { instanceId: id, publicKey: instances.get(id)!, revoked: v.revoked };
    return undefined;
  };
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
      return Response.json({ assertion: c.assertion, ...(c.idToken ? { id_token: c.idToken } : {}) });
    }
    // Registration: the owner's approval is taken as given; the key proof is checked as the cloud does.
    if (u.pathname === "/api/v1/instances" && init?.method === "POST") {
      let b: Record<string, unknown> = {}; try { b = JSON.parse(String(init.body)) as Record<string, unknown>; state.lastRegister = b; } catch { /* below */ }
      const pk = b["public_key"];
      if (typeof pk !== "string") return new Response("", { status: 400 });
      const id = randomBytes(9).toString("base64url"), challenge = randomBytes(32).toString("base64url");
      // D84/D94: a signed register (as the cloud checks it: the instance key over the label and fields, iat within 5 minutes).
      if (b["sig"] !== undefined) {
        const { name, nonce, iat, sig } = b;
        if (typeof name !== "string" || checkName(name) !== "ok" || typeof nonce !== "string" || nonce.length !== 43 || typeof iat !== "number" || Math.abs(iat - nowS()) > 300 || typeof sig !== "string") return Response.json({ error: "malformed" }, { status: 400 });
        const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" });
        if (!verify(null, Buffer.from(`orcie-d84-register\n${pk}\n${name}\n${nonce}\n${iat}`), key, Buffer.from(sig, "base64url"))) return Response.json({ error: "bad_request" }, { status: 400 });
        requests.set(id, { pk, challenge, d94: { name, nonce } });
        return Response.json({ request_id: id, challenge, user_code: "BCDF-GHJK", link_url: `${base}/link`, approve_url: `${base}/approve?t=${randomBytes(32).toString("base64url")}`, expires_in: 600, interval: 5 });
      }
      requests.set(id, { pk, challenge });
      return Response.json({ request_id: id, challenge, approve_url: `${base}/approve/${id}` });
    }
    const m = /^\/api\/v1\/instances\/([A-Za-z0-9_-]+)\/complete$/.exec(u.pathname);
    if (m && init?.method === "POST") {
      const r = requests.get(m[1]!);
      let sig: unknown; try { sig = (JSON.parse(String(init.body)) as { signature?: unknown }).signature; } catch { sig = undefined; }
      if (!r || typeof sig !== "string") return new Response("", { status: 400 });
      const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: r.pk }, format: "jwk" });
      if (!verify(null, Buffer.from(`orcie-c0-register\n${r.challenge}`), key, Buffer.from(sig, "base64url"))) return new Response("", { status: 404 }); // as the cloud: no different from an unknown request
      if (r.d94) {
        if (r.d94.taken) { requests.delete(m[1]!); return Response.json({ error: "name_taken" }, { status: 409 }); }
        if (!r.d94.idToken) return Response.json({ status: "waiting" }, { status: 202 });
        requests.delete(m[1]!);
        const iid = opts.uniqueIds ? `inst_${randomBytes(6).toString("hex")}` : "inst_test";
        instances.set(iid, r.pk);
        // As the real cloud: approving the Connect writes no `names` row. The instance claims the name next (D84 first-name
        // auto-approve); until then the relay doesn't know it.
        return Response.json({ instance_id: iid, name: r.d94.name, id_token: r.d94.idToken });
      }
      requests.delete(m[1]!);
      const iid = opts.uniqueIds ? `inst_${randomBytes(6).toString("hex")}` : "inst_test";
      instances.set(iid, r.pk);
      return Response.json({ instance_id: iid });
    }
    // C1 names, checked as the cloud does (the instance key over orcie-c1-claim\n + body, iat within 30 s, each nonce once);
    // the owner's approval is taken as given unless `holdNames` is set.
    const signedBody = (label = "orcie-c1-claim"): Record<string, unknown> | undefined => {
      const raw = String(init?.body ?? "");
      let b: Record<string, unknown>; try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return undefined; }
      const pk = typeof b["instance_id"] === "string" ? instances.get(b["instance_id"]) : undefined;
      const sig = new Headers(init?.headers).get("orcie-instance-signature") ?? "";
      if (!pk || typeof b["iat"] !== "number" || Math.abs(b["iat"] - nowS()) > 30 || typeof b["nonce"] !== "string" || nonces.has(b["nonce"])) return undefined;
      if (!verify(null, Buffer.from(`${label}\n${raw}`), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url"))) return undefined;
      nonces.add(b["nonce"]);
      return b;
    };
    // D94: the Connect screen's check, answered as the cloud does (taken, reserved or invalid; this instance's own name is free).
    if (u.pathname === "/api/v1/name-check" && (init?.method ?? "GET") === "GET") {
      if (keep?.nameCheckDelayMs) await new Promise((r) => setTimeout(r, keep.nameCheckDelayMs));
      const name = u.searchParams.get("name") ?? "", key = u.searchParams.get("key") ?? "";
      if (name.length > 64 || (u.searchParams.has("key") && !/^[A-Za-z0-9_-]{43}$/.test(key))) return Response.json({ error: "malformed" }, { status: 400 });
      const c = checkName(name);
      if (c !== "ok") return Response.json({ name, available: false, reason: c === "name_reserved" ? "reserved" : "invalid" });
      const owner = [...names].find(([, v]) => v.name === name);
      if (owner && instances.get(owner[0]) !== key) return Response.json({ name, available: false, reason: "taken" });
      return Response.json({ name, available: true });
    }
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
    // D101: the name statement, public: the cloud's signed answer for an active name; unknown and revoked are 404.
    const st = /^\/api\/v1\/names\/([A-Za-z0-9_-]{1,64})\/statement$/.exec(u.pathname);
    if (st && (init?.method ?? "GET") === "GET") {
      const rec = lookupName(st[1]!);
      if (!rec || rec.revoked) return Response.json({ error: "not_found" }, { status: 404 });
      return new Response(cloud.statement({ name: st[1]!, instanceId: rec.instanceId, publicKey: rec.publicKey }), { status: 200, headers: { "content-type": "application/jose" } });
    }
    // D98: the invite mailbox, in memory, with the real cloud's order rules (invite reveal ack: from A; respond confirm ready: from B)
    // and its one deliberate silence: a decline is never reported to the sender.
    if (u.pathname === "/api/v1/invites" || u.pathname === "/api/v1/mailbox" || u.pathname === "/api/v1/mailbox/received" || /^\/api\/v1\/invites\/[A-Za-z0-9_-]{1,64}(\/decline)?$/.test(u.pathname)) {
      const method = init?.method ?? "GET", h = new Headers(init?.headers), raw = String(init?.body ?? "");
      const inst = h.get("orcie-instance-id") ?? "", iat = h.get("orcie-iat") ?? "", nonce = h.get("orcie-nonce") ?? "", sig = h.get("orcie-instance-signature") ?? "";
      const pk = instances.get(inst);
      const auth = pk && /^\d{1,12}$/.test(iat) && nonce.length >= 16 && !inviteNonces.has(`${inst}.${nonce}`)
        && verify(null, inviteRequestMessage({ method, path: u.pathname, iat: Number(iat), nonce, body: new TextEncoder().encode(raw) }), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url"));
      if (!auth) return Response.json({ error: "auth" }, { status: 401 });
      if (Math.abs(nowS() - Number(iat)) > INVITE_REQUEST_SKEW_S) return Response.json({ error: "request_expired" }, { status: 400 });
      inviteNonces.add(`${inst}.${nonce}`);
      const j = (status: number, body: Record<string, unknown>) => Response.json(body, { status });
      const myName = names.get(inst)?.name;
      let body: Record<string, unknown> = {}; if (raw) { try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return j(400, { error: "malformed" }); } }
      if (method === "GET" && u.pathname === "/api/v1/mailbox") {
        const mine = frames.filter((f) => f.to === inst).slice(0, 100);
        const ended = [...invites.values()].filter((i) => i.b === inst && i.state === "cancelled" && !i.bTold);
        for (const i of ended) i.bTold = true;
        return j(200, { frames: mine.map((f) => ({ id: f.seq, inviteId: f.inviteId, kind: f.kind, from: f.from, payload: f.payload })), ended: ended.map((i) => i.id) });
      }
      if (method === "POST" && u.pathname === "/api/v1/mailbox/received") {
        const ids = body["ids"];
        if (!Array.isArray(ids) || !ids.every((i) => Number.isSafeInteger(i))) return j(400, { error: "malformed" });
        for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.to === inst && ids.includes(frames[i]!.seq)) frames.splice(i, 1);
        return j(200, { ok: true });
      }
      const idm = /^\/api\/v1\/invites\/([A-Za-z0-9_-]{1,64})(\/decline)?$/.exec(u.pathname);
      if (idm) {
        const row = invites.get(idm[1]!);
        if (method === "POST" && idm[2]) {
          if (!row || row.b !== inst) return j(404, { error: "not_found" });
          if (row.state !== "open") return j(409, { error: "invite_ended" });
          row.state = "declined"; for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.inviteId === row.id) frames.splice(i, 1);
          return j(200, { ok: true });
        }
        if (method === "DELETE" && !idm[2]) {
          if (!row || row.a !== inst) return j(404, { error: "not_found" });
          if (row.state === "cancelled" || row.state === "done") return j(409, { error: "invite_ended" });
          row.state = "cancelled"; for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.inviteId === row.id) frames.splice(i, 1);
          return j(200, { ok: true });
        }
        return j(404, { error: "not_found" });
      }
      if (method === "POST" && u.pathname === "/api/v1/invites") {
        const { kind, inviteId, payload, to } = body;
        const order = ["invite", "respond", "reveal", "confirm", "ack", "ready"];
        if (typeof kind !== "string" || !order.includes(kind) || typeof inviteId !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(inviteId) || typeof payload !== "object" || payload === null || Array.isArray(payload)) return j(400, { error: "malformed" });
        if (JSON.stringify(payload).length > 2048) return j(413, { error: "too_large" });
        if (!myName) return j(403, { error: "no_name" });
        if (kind === "invite") {
          if (typeof to !== "string" || checkName(to) !== "ok") return j(404, { error: "name_unknown" });
          if (to === myName) return j(400, { error: "self_invite" });
          const target = lookupName(to);
          if (!target || target.revoked) return j(404, { error: "name_unknown" });
          if ([...invites.values()].some((i) => (i.state === "open" || i.state === "declined") && ((i.aName === myName && i.bName === to) || (i.aName === to && i.bName === myName)))) return j(409, { error: "already_open" });
          if (invites.has(inviteId)) return j(409, { error: "invite_exists" });
          invites.set(inviteId, { id: inviteId, a: inst, b: target.instanceId, aName: myName, bName: to, state: "open", last: "invite", bTold: false });
          frames.push({ seq: ++frameSeq, inviteId, to: target.instanceId, kind, from: myName, payload });
          return j(202, { status: "accepted", expires_at: nowS() + 7 * 86400 });
        }
        const row = invites.get(inviteId);
        const side = row ? (row.a === inst ? "A" : row.b === inst ? "B" : undefined) : undefined;
        if (!row || !side) return j(404, { error: "not_found" });
        if ((["invite", "reveal", "ack"].includes(kind) ? "A" : "B") !== side) return j(403, { error: "wrong_side" });
        if (row.state === "cancelled" || row.state === "done") return j(409, { error: "invite_ended" });
        if (row.state === "declined" && side === "B") return j(409, { error: "invite_ended" });
        if (order.indexOf(kind) !== order.indexOf(row.last) + 1) return j(409, { error: "out_of_order" });
        row.last = kind;
        if (row.state !== "declined") { frames.push({ seq: ++frameSeq, inviteId, to: side === "A" ? row.b : row.a, kind, from: side === "A" ? row.aName : row.bName, payload }); if (kind === "ready") row.state = "done"; }
        return j(202, { status: "accepted" });
      }
      return j(404, { error: "not_found" });
    }
    // The relay's owner lookup: signed by the relay's key over orcie-c1-lookup\n<name>\n<iat>; unknown names are 404.
    const look = /^\/api\/v1\/names\/([a-z0-9-]{3,32})$/.exec(u.pathname);
    if (look && opts.relayPublic && (init?.method ?? "GET") === "GET") {
      const h = new Headers(init?.headers), iat = h.get("orcie-relay-iat") ?? "", sig = h.get("orcie-relay-signature") ?? "";
      if (!h.has("orcie-relay-iat") && !h.has("orcie-relay-signature")) return Response.json({ error: "not_found" }, { status: 404 }); // as the cloud: no relay headers, no answer
      if (!/^\d{1,12}$/.test(iat) || Math.abs(nowS() - Number(iat)) > 60 || !verify(null, Buffer.from(`orcie-c1-lookup\n${look[1]}\n${iat}`), opts.relayPublic, Buffer.from(sig, "base64url"))) return Response.json({ error: "relay_auth" }, { status: 401 });
      const rec = lookupName(look[1]!);
      if (!rec) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ name: look[1], instance_id: rec.instanceId, public_key: rec.publicKey, revoked: rec.revoked });
    }
    // Certificate orders, as the cloud answers them: a signed order for the active name (the CSR itself is the issuer's to check).
    if (opts.certs && u.pathname === "/api/v1/certs" && init?.method === "POST") {
      const b = signedBody("orcie-c1-cert");
      if (!b) return Response.json({ error: "not_found" }, { status: 404 });
      const mine = names.get(String(b["instance_id"]));
      if (!mine || mine.revoked || b["name"] !== mine.name) return Response.json({ error: "name_not_active" }, { status: 409 });
      // The fake doesn't parse a CSR (the real cloud's checkCsr does, and the conformance suite compares the two): it requires the
      // full address to be in it as text, which a CSR for another name is not.
      if (typeof b["csr"] !== "string" || !Buffer.from(b["csr"].replace(/-----[A-Z ]+-----|\s/g, ""), "base64").includes(Buffer.from(`${mine.name}.${NAME_DOMAIN}`, "ascii"))) return Response.json({ error: "csr_invalid" }, { status: 400 });
      if ([...certOrders.values()].some((o) => o.instanceId === b["instance_id"] && o.state === "pending")) return Response.json({ error: "order_in_progress" }, { status: 409 });
      const oid = crypto.randomUUID();
      certOrders.set(oid, { instanceId: String(b["instance_id"]), state: "pending" });
      opts.certs.issue(`${mine.name}.${NAME_DOMAIN}`, b["csr"]).then((chain) => { certOrders.set(oid, { instanceId: String(b["instance_id"]), state: "done", chain }); }, () => { certOrders.set(oid, { instanceId: String(b["instance_id"]), state: "failed" }); });
      return Response.json({ order_id: oid }, { status: 202 });
    }
    const cget = /^\/api\/v1\/certs\/([0-9a-f-]{36})$/.exec(u.pathname);
    if (opts.certs && cget && (init?.method ?? "GET") === "GET") {
      const h = new Headers(init?.headers), iid = h.get("orcie-instance-id") ?? "", iat = h.get("orcie-instance-iat") ?? "", sig = h.get("orcie-instance-signature") ?? "";
      const pk = instances.get(iid), o = certOrders.get(cget[1]!);
      if (!pk || !o || o.instanceId !== iid || !/^\d{1,12}$/.test(iat) || Math.abs(nowS() - Number(iat)) > 300
        || !verify(null, Buffer.from(`orcie-c1-cert-get\n${iid}\n${cget[1]}\n${iat}`), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: pk }, format: "jwk" }), Buffer.from(sig, "base64url"))) return Response.json({ error: "not_found" }, { status: 404 });
      if (o.state === "pending") return Response.json({ status: "pending" }, { status: 202 });
      return o.state === "done" ? Response.json({ chain_pem: o.chain }) : Response.json({ error: "acme_failed" }, { status: 502 });
    }
    // As the cloud: a known path with another method is 405, an unknown one 404.
    if (/^\/api\/v1\/(instances|names|name-check|keys|instances\/delete)$/.test(u.pathname)) return Response.json({ error: "method" }, { status: 405 });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return {
    cloud,
    base,
    fetch: fetchFn,
    names: {
      /** Claims wait (202) while set, as if the owner hadn't approved yet. */
      hold(on: boolean) { state.holdNames = on; },
      /** The cloud answers 503 to a signed delete (the instance and name stay), until turned off. */
      failDelete(on: boolean) { state.failDelete = on; },
      /** The cloud has no delete route yet: a plain 404, as the VM answers before the cloud part is deployed. */
      oldCloud(on: boolean) { state.oldCloud = on; },
      /** What the relay's lookup gets. */
      lookup: lookupName,
      /** Whether the cloud still holds this instance's registration (a delete it took removes it). */
      registered(instanceId: string): boolean { return instances.has(instanceId); },
      revoke(name: string) { for (const v of names.values()) if (v.name === name) v.revoked = true; },
      /** Another instance already holds `name`, so a claim for it is refused as taken. */
      take(name: string) { names.set("inst_other", { name, revoked: false }); },
      /**
       * D94: the owner's Google sign-in for the Connect in flight: the cloud registers it at once and holds Google's ID token
       * (with the instance's nonce unless `over` replaces a claim). `taken`: the name went to someone else first.
       */
      approveConnect(p: { sub: string; email: string; verified?: boolean; over?: Record<string, unknown>; taken?: boolean; /** an email account: Identity Platform's token (no nonce) for this uid; `sub` is then the uid */ idp?: true; authAgeS?: number }): boolean {
        const r = [...requests.values()].reverse().find((x) => x.d94 && !x.d94.idToken && !x.d94.taken);
        if (!r?.d94) return false;
        if (p.taken) { r.d94.taken = true; return true; }
        const t = nowS();
        if (p.idp) {
          r.d94.idToken = idpToken({ iss: `https://securetoken.google.com/${TEST_IDP_PROJECT}`, aud: TEST_IDP_PROJECT, sub: p.sub, user_id: p.sub, email: p.email, email_verified: p.verified ?? true,
            iat: t, auth_time: t - (p.authAgeS ?? 5), exp: t + 3600, firebase: { sign_in_provider: "password", identities: {} }, ...p.over });
          return true;
        }
        r.d94.idToken = idToken({ iss: "https://accounts.google.com", aud: GOOGLE_CLIENT_ID, azp: GOOGLE_CLIENT_ID, sub: p.sub, email: p.email, email_verified: p.verified ?? true, nonce: r.d94.nonce, iat: t, exp: t + 3600, name: p.email.split("@")[0], ...p.over });
        return true;
      },
      /** The body of the last register request (what the instance sent the cloud). */
      lastRegister(): Record<string, unknown> | undefined { return state.lastRegister; },
    },
    googleKeys,
    /** D143: the checker for the in-process cloud's email-account tokens (its own once-only memory). */
    idp,
    /** Google's public key list as Google serves it (the e2e instance reads it from a local URL). */
    googleJwks: () => ({ keys: [{ ...google.publicKey.export({ format: "jwk" }), kid: googleKid, kty: "RSA", alg: "RS256" }] }),
    /**
     * `google`: also hand over Google's own ID token for that Google sub (D94), with the flow's nonce unless `over` replaces it.
     * `{ idp: uid }` (D149): an Automapal email account's sign-in instead, handing over Identity Platform's token for that uid.
     */
    authorize(p: Parameters<TestCloud["assertion"]>[0], google?: { sub: string; over?: Record<string, unknown> } | { idp: string; over?: Record<string, unknown> }): string {
      const code = randomBytes(18).toString("base64url");
      const t = nowS();
      const tok = !google ? undefined : "idp" in google
        ? idpToken({ iss: `https://securetoken.google.com/${TEST_IDP_PROJECT}`, aud: TEST_IDP_PROJECT, sub: google.idp, user_id: google.idp, email: p.email, email_verified: true, iat: t, auth_time: t - 5, exp: t + 3600, firebase: { sign_in_provider: "password", identities: {} }, ...google.over })
        : idToken({ iss: "https://accounts.google.com", aud: GOOGLE_CLIENT_ID, sub: google.sub, email: p.email, email_verified: true, nonce: p.nonce, iat: t, exp: t + 3600, ...google.over });
      codes.set(code, { assertion: cloud.assertion(p), exp: nowS() + 60, nonce: p.nonce, instanceId: p.instanceId, ...(tok ? { idToken: tok } : {}) });
      return code;
    },
  };
}
