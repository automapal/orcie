// D2038 S1: the shared Google Chat app on the real cloud server. Google's side (its certificate list, the Chat API, the token)
// and the relay's push listener are fakes; everything else is the cloud's own code and database.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { ADDON_ISSUERS, CHAT_CERTS_URL, CHAT_ISSUER, GOOGLE_ID_CERTS_URL, addonEmail, CHAT_PUSH_TYP, ChatGoogle, SIGN_CHAT_BIND, SIGN_CHAT_CALL, SIGN_CHAT_CODE, SIGN_CHAT_UNBIND, TEXT, allowed, type ChatLimits, type PushResult } from "../src/chat-google.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const PROJECT = "123456789012";
const SPACE = "spaces/AAAA1234";
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

let google: { privateKey: KeyObject; jwk: Record<string, unknown> };
/** Q182: Google's ID-token key (add-on events), published at GOOGLE_ID_CERTS_URL, not at the Chat issuer's URL. */
let googleId: { privateKey: KeyObject; jwk: Record<string, unknown> };
beforeAll(() => {
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  google = { privateKey: k.privateKey, jwk: { ...(k.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "g1", alg: "RS256", use: "sig" } };
  const a = generateKeyPairSync("rsa", { modulusLength: 2048 });
  googleId = { privateKey: a.privateKey, jwk: { ...(a.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "a1", alg: "RS256", use: "sig" } };
});

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function googleToken(now: number, o: { claims?: Record<string, unknown>; header?: Record<string, unknown>; key?: KeyObject } = {}): string {
  const head = `${b64({ alg: "RS256", kid: "g1", typ: "JWT", ...o.header })}.${b64({ iss: CHAT_ISSUER, aud: PROJECT, iat: now, exp: now + 3600, ...o.claims })}`;
  return `Bearer ${head}.${sign("RSA-SHA256", Buffer.from(head), o.key ?? google.privateKey).toString("base64url")}`;
}

const ENDPOINT = "https://cloud.test/hooks/google-chat";
/** Q182: the ID token Google sends with an add-on Chat event (verify-requests-from-chat, add-on tab). */
function addonToken(now: number, o: { claims?: Record<string, unknown>; header?: Record<string, unknown>; key?: KeyObject } = {}): string {
  const head = `${b64({ alg: "RS256", kid: "a1", typ: "JWT", ...o.header })}.${b64({ iss: "https://accounts.google.com", aud: ENDPOINT, email: addonEmail(PROJECT), email_verified: true, sub: "1234", azp: "1234", iat: now, exp: now + 3600, ...o.claims })}`;
  return `Bearer ${head}.${sign("RSA-SHA256", Buffer.from(head), o.key ?? googleId.privateKey).toString("base64url")}`;
}
const COMMON = { platform: "WEB", hostApp: "CHAT", userLocale: "en", timeZone: { id: "Europe/Paris", offset: 3600000 } };
const addonUser = { name: "users/42", displayName: "Lin", type: "HUMAN" };
/** An add-on Chat event (event-objects doc): `{commonEventObject, chat: {user, space, eventTime, <payload>}}`. */
const addon = (payload: Record<string, unknown>, space: Record<string, unknown> = { name: SPACE, displayName: "Team room", type: "SPACE" }) => ({ commonEventObject: COMMON, chat: { user: addonUser, space, eventTime: "2027-01-02T09:00:00Z", ...payload } });
const addonMessage = (text: string, extra: Record<string, unknown> = {}) => addon({ messagePayload: { space: { name: SPACE, displayName: "Team room", type: "SPACE" }, message: { name: `${SPACE}/messages/m1`, sender: addonUser, text: `@Orcie ${text}`, argumentText: ` ${text}`, thread: { name: `${SPACE}/threads/t1` }, ...extra } } });
const created = (text: string) => ({ hostAppDataAction: { chatDataAction: { createMessageAction: { message: { text } } } } });

const message = (text: string, extra: Record<string, unknown> = {}) => ({ type: "MESSAGE", space: { name: SPACE, displayName: "Team room" }, user: { name: "users/42" }, message: { name: `${SPACE}/messages/m1`, sender: { name: "users/42" }, text: `@Orcie ${text}`, argumentText: ` ${text}`, ...extra } });

async function world(o: { chat?: boolean; limits?: Partial<ChatLimits>; push?: (p: { name: string; envelope: string; body: Buffer }) => PushResult; chatHookPerMinute?: number } = {}) {
  const c = makeCloud();
  let now = TEST_NOW;
  const k = macKey(c.wrappingPub, "k1", now + 6 * 24 * 3600);
  const list = c.root.signList({ version: now * 100, iat: now, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  const db = join(c.dir, "cloud.db");
  const nowMs = () => now * 1000;
  const registry = new Registry({ dbPath: db, nowMs });
  const names = new Names({ dbPath: db, registry, nowMs });
  const pushes: Array<{ name: string; envelope: string; body: Buffer }> = [];
  const calls: Array<{ url: string; method: string; auth: string | null; body: string }> = [];
  let certFetches = 0, idFetches = 0;
  let upstream: { status: number; type: string; body: string } = { status: 200, type: "application/json", body: JSON.stringify({ name: `${SPACE}/messages/x` }) };
  let tokenOk = true;
  let onToken: (() => void) | undefined;
  const doFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === GOOGLE_ID_CERTS_URL) { idFetches++; return new Response(JSON.stringify({ keys: [googleId.jwk] }), { status: 200, headers: { "cache-control": "public, max-age=20000" } }); }
    if (url === CHAT_CERTS_URL) { certFetches++; return new Response(JSON.stringify({ keys: [google.jwk] }), { status: 200, headers: { "cache-control": "public, max-age=20000" } }); }
    const body = init?.body === undefined ? "" : typeof init.body === "string" ? init.body : Buffer.from(init.body as Uint8Array).toString("latin1");
    calls.push({ url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"), body });
    return new Response(upstream.body, { status: upstream.status, headers: { "content-type": upstream.type } });
  }) as typeof fetch;
  const chat = o.chat === false ? undefined : new ChatGoogle({
    dbPath: db, registry, store: c.store, names, project: PROJECT, issuer: "https://cloud.test", nowMs, doFetch, token: async () => { onToken?.(); return tokenOk ? "sa-token" : undefined; },
    pusher: async (p) => { pushes.push(p); return o.push ? o.push(p) : "delivered"; }, ...(o.limits ? { limits: o.limits } : {}),
  });
  registry.onRevoke = (id) => chat?.instanceGone(id);
  registry.onRemove = (id) => chat?.instanceGone(id);
  const { server } = createCloudServer({ store: c.store, registry, names, nowMs, ...(chat ? { chat } : {}), ...(o.chatHookPerMinute ? { chatHookPerMinute: o.chatHookPerMinute } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closers.push(() => { server.close(); server.closeAllConnections(); chat?.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });

  const enroll = (name: string) => {
    const kp = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(kp.publicKey), "t");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, "google:owner-1");
    if (!a.ok) throw new Error("approve");
    const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, name, nonce: randomBytes(16).toString("base64url"), iat: now }));
    expect(names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), kp.privateKey).toString("base64url")).status).toBe(200);
    const post = async (path: string, domain: string, body: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, provider: "google", nonce: randomBytes(16).toString("base64url"), iat: now, ...body }));
      const r = await fetch(`${base}${path}`, { method: "POST", headers: { "orcie-instance-signature": sign(null, Buffer.concat([Buffer.from(domain), raw]), kp.privateKey).toString("base64url") }, body: raw });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const code = () => `orcie-${Array.from(randomBytes(8), (b) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[b % 32]).join("")}`;
    const register = async (c: string, exp = now + 600) => post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: createHash("sha256").update(c).digest("hex"), exp });
    return { id: a.instanceId, name, post, code, register };
  };
  const hook = async (ev: unknown, auth: string | null = googleToken(now), ip?: string) => {
    const r = await fetch(`${base}/hooks/google-chat`, { method: "POST", headers: { ...(auth ? { authorization: auth } : {}), ...(ip ? { "orcie-client-ip": ip } : {}) }, body: JSON.stringify(ev) });
    const t = await r.text();
    return { status: r.status, text: t, body: t ? (JSON.parse(t) as Record<string, unknown>) : undefined, retryAfter: r.headers.get("retry-after") };
  };
  /** Pair `SPACE` (or another) with the instance, the way core does it: code, event, bind. */
  const pair = async (inst: ReturnType<typeof enroll>, space = SPACE, ref = "ref-1") => {
    const cd = inst.code();
    expect((await inst.register(cd)).status).toBe(200);
    expect((await hook({ ...message(cd), space: { name: space } })).body).toEqual({});
    expect(await inst.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space, binding_ref: ref })).toEqual({ status: 200, body: { ok: true } });
  };
  return { chat: chat!, registry, names, base, hook, enroll, pair, pushes, calls, dir: c.dir, store: c.store, get now() { return now; }, tick: (s: number) => { now += s; }, get certFetches() { return certFetches; }, get idFetches() { return idFetches; }, setUpstream: (u: typeof upstream) => { upstream = u; }, setToken: (ok: boolean, seen?: () => void) => { tokenOk = ok; onToken = seen; } };
}

const claims = (envelope: string) => JSON.parse(Buffer.from(envelope.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

describe("D2038: Google's token on /hooks/google-chat", () => {
  it("accepts Google's RS256 token for our project and fetches the certificates once", async () => {
    const w = await world();
    expect((await w.hook(message("hi"))).body).toEqual({ text: TEXT.unpaired });
    expect((await w.hook(message("hi"))).status).toBe(200);
    expect(w.certFetches).toBe(1);
  });
  it("answers 401 with no body for a missing, foreign, expired, wrongly signed or unknown-key token", async () => {
    const w = await world();
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const bad = [
      null, "Basic abc", googleToken(w.now, { claims: { aud: "999" } }), googleToken(w.now, { claims: { iss: "someone@example.com" } }),
      googleToken(w.now, { claims: { exp: w.now - 31 } }), googleToken(w.now, { claims: { iat: w.now + 120 } }), googleToken(w.now, { header: { alg: "HS256" } }),
      googleToken(w.now, { header: { alg: "none" } }), googleToken(w.now, { key: other }), googleToken(w.now, { header: { kid: "nope" } }),
    ];
    for (const a of bad) { const r = await w.hook(message("hi"), a); expect([a?.slice(0, 20), r.status, r.text]).toEqual([a?.slice(0, 20), 401, ""]); }
  });
  it("refetches the certificates for an unknown kid at most once a minute", async () => {
    const w = await world();
    await w.hook(message("hi"));
    await w.hook(message("hi"), googleToken(w.now, { header: { kid: "rotated" } }));
    await w.hook(message("hi"), googleToken(w.now, { header: { kid: "rotated" } }));
    expect(w.certFetches).toBe(1);
    w.tick(61);
    await w.hook(message("hi"), googleToken(w.now, { header: { kid: "rotated" } }));
    expect(w.certFetches).toBe(2);
  });
  it("is 404 when the Chat app isn't configured", async () => {
    const w = await world({ chat: false });
    expect((await w.hook(message("hi"))).status).toBe(404);
    expect((await fetch(`${w.base}/api/v1/chat/codes`, { method: "POST", body: "{}" })).status).toBe(404);
  });
  it("refuses a malformed event or space name with 400", async () => {
    const w = await world();
    expect((await w.hook({ type: "MESSAGE", space: { name: "spaces/../x" } })).status).toBe(400);
    expect((await w.hook({ type: "MESSAGE" })).status).toBe(400);
  });
});

describe("D2038: pairing a space", () => {
  it("pushes the code to its instance as a signed pair envelope, binds on the instance's call and says so in the space", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    const cd = a.code();
    expect(await a.register(cd)).toEqual({ status: 200, body: { ok: true } });
    expect((await w.hook(message(cd.toLowerCase().replace("orcie-", "ORCIE-")))).body).toEqual({});
    expect(w.pushes).toHaveLength(1);
    const p = w.pushes[0]!;
    expect(p.name).toBe("alpha-one");
    const [h, c, s] = p.envelope.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "EdDSA", typ: CHAT_PUSH_TYP, kid: "k1" });
    const key = w.store.signingKey(w.now, 60)!;
    expect(verify(null, Buffer.from(`${h}.${c}`), createPublicKey(key.key), Buffer.from(s!, "base64url"))).toBe(true);
    expect(claims(p.envelope)).toMatchObject({ iss: "https://cloud.test", aud: a.id, iat: w.now, exp: w.now + 60, kind: "pair", provider: "google", space: SPACE, body_sha256: createHash("sha256").update(p.body).digest("hex") });
    expect(claims(p.envelope)).not.toHaveProperty("binding_ref");
    expect(JSON.parse(p.body.toString())).toMatchObject({ code: cd, space: SPACE, display_name: "Team room" });
    // The code is used up: a second try is a wrong code.
    expect((await w.hook(message(cd))).body).toEqual({ text: TEXT.badCode });
    expect(await a.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space: SPACE, binding_ref: "ref-1" })).toEqual({ status: 200, body: { ok: true } });
    expect(w.chat.spacesOf(a.id)).toEqual([{ space: SPACE, binding_ref: "ref-1" }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.calls.at(-1)).toMatchObject({ url: `https://chat.googleapis.com/v1/${SPACE}/messages`, method: "POST", auth: "Bearer sa-token" });
    expect(JSON.parse(w.calls.at(-1)!.body)).toEqual({ text: TEXT.paired });
  });
  it("refuses a bind with no pending pairing, and a space another instance holds", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    expect((await a.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space: SPACE, binding_ref: "r" })).status).toBe(404);
    await w.pair(a);
    const cd = b.code();
    await b.register(cd);
    expect((await w.hook(message(cd))).body).toEqual({ text: TEXT.alreadyPaired });
    expect((await b.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space: SPACE, binding_ref: "r" })).status).toBe(404);
  });
  it("answers a wrong or expired code, and stops after 5 wrong tries in a space", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    const cd = a.code();
    await a.register(cd, w.now + 60);
    w.tick(61);
    expect((await w.hook(message(cd))).body).toEqual({ text: TEXT.badCode });
    for (let i = 0; i < 3; i++) expect((await w.hook(message(`orcie-${i}`))).body).toEqual({ text: TEXT.badCode });
    expect((await w.hook(message("orcie-ZZZZZZZZ"))).body).toEqual({ text: TEXT.badCode });
    const good = a.code();
    await a.register(good);
    expect((await w.hook(message(good))).body).toEqual({ text: TEXT.tooManyTries });
    expect(w.pushes).toHaveLength(0);
  });
  it("tells the space when the instance refused the pairing, was offline or was slow", async () => {
    for (const [res, t] of [[{ code: "bad_code" }, TEXT.pairFailed], ["offline", TEXT.offline], ["timeout", TEXT.timeout]] as const) {
      const w = await world({ push: () => res });
      const a = w.enroll("alpha-one");
      const cd = a.code();
      await a.register(cd);
      expect((await w.hook(message(cd))).body).toEqual({ text: t });
    }
  });
  it("stops at the per-instance space cap", async () => {
    const w = await world({ limits: { spacesPerInstance: 1 } });
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const cd = a.code();
    await a.register(cd);
    expect((await w.hook({ ...message(cd), space: { name: "spaces/BBBB" } })).body).toEqual({ text: TEXT.tooManySpaces });
  });
  it("registers at most 5 live codes, refuses a duplicate, a code living past 10 minutes and a replayed request", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    const cd = a.code();
    expect((await a.register(cd)).status).toBe(200);
    expect((await a.register(cd)).status).toBe(409);
    expect((await a.register(a.code(), w.now + 700)).status).toBe(400);
    for (let i = 0; i < 4; i++) expect((await a.register(a.code())).status).toBe(200);
    expect((await a.register(a.code())).body).toEqual({ error: "too_many_codes" });
    expect((await a.post("/api/v1/chat/codes", SIGN_CHAT_UNBIND, { code_hash: "0".repeat(64), exp: w.now + 60 })).status).toBe(404);
    expect((await a.post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: "0".repeat(64), exp: w.now + 60, iat: w.now - 60 })).status).toBe(401);
    expect((await a.post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: "1".repeat(64), exp: w.now + 60, nonce: "n".repeat(16) })).status).toBe(429);
  });
  it("refuses a replayed nonce with 409, on its own instance only", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    const nonce = "replayed-nonce-0001";
    expect(await a.post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: "2".repeat(64), exp: w.now + 60, nonce })).toEqual({ status: 200, body: { ok: true } });
    expect(await a.post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: "3".repeat(64), exp: w.now + 60, nonce })).toEqual({ status: 409, body: { error: "refused" } });
    expect(await a.post("/api/v1/chat/spaces/delete", SIGN_CHAT_UNBIND, { space: SPACE, nonce })).toEqual({ status: 409, body: { error: "refused" } });
    expect((await b.post("/api/v1/chat/codes", SIGN_CHAT_CODE, { code_hash: "4".repeat(64), exp: w.now + 60, nonce })).status).toBe(200);
  });
  it("refuses a bind from a second instance while another holds the space (409 space_taken)", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a);
    // B can't get a pending pairing through Chat while A holds the space (the hook answers alreadyPaired), so plant a leftover one.
    const db = new DatabaseSync(join(w.dir, "cloud.db"));
    db.prepare("INSERT INTO chat_pending (provider, space, instance_id, until) VALUES ('google', ?, ?, ?)").run(SPACE, b.id, w.now + 600);
    db.close();
    expect(await b.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space: SPACE, binding_ref: "r" })).toEqual({ status: 409, body: { error: "space_taken" } });
    expect(w.chat.spacesOf(a.id)).toEqual([{ space: SPACE, binding_ref: "ref-1" }]);
    expect(w.chat.spacesOf(b.id)).toEqual([]);
  });
});

describe("D2038: events in a paired space", () => {
  it("answers the unpaired text in an unknown space", async () => {
    const w = await world();
    expect((await w.hook(message("hello"))).body).toEqual({ text: TEXT.unpaired });
  });
  it("pushes Google's exact bytes to the paired instance with its binding_ref", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const ev = message("what's on today?");
    expect((await w.hook(ev)).body).toEqual({});
    const p = w.pushes.at(-1)!;
    expect(p.body.toString()).toBe(JSON.stringify(ev));
    expect(claims(p.envelope)).toMatchObject({ kind: "event", aud: a.id, binding_ref: "ref-1", space: SPACE });
  });
  it("maps the relay's answer to the space's text", async () => {
    let res: PushResult = "delivered";
    const w = await world({ push: () => res });
    const a = w.enroll("alpha-one");
    await w.pair(a);
    for (const [r, body] of [["offline", { text: TEXT.offline }], ["timeout", { text: TEXT.timeout }], ["cap_reached", { text: TEXT.offline }], [{ code: "no_binding" }, { text: TEXT.offline }], ["delivered", {}]] as const) {
      res = r;
      expect((await w.hook(message("hi"))).body).toEqual(body);
    }
  });
  it("is offline, with no push, when the instance has no active name", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const n = w.pushes.length;
    w.names.close = w.names.close; // keep the same object
    (w.chat as unknown as { o: { names: unknown } }).o.names = { activeName: () => undefined };
    expect((await w.hook(message("hi"))).body).toEqual({ text: TEXT.offline });
    expect(w.pushes.length).toBe(n);
  });
  it("slows a space down past its per-minute limit, and the window resets", async () => {
    const w = await world({ limits: { spacePerMinute: 3 } });
    const a = w.enroll("alpha-one");
    await w.pair(a); // one event
    expect((await w.hook(message("1"))).body).toEqual({});
    expect((await w.hook(message("2"))).body).toEqual({});
    expect((await w.hook(message("3"))).body).toEqual({ text: TEXT.slowDown });
    w.tick(60);
    expect((await w.hook(message("4"))).body).toEqual({});
  });
  it("drops the space when the app is removed from it, and tells the instance", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await w.hook({ type: "REMOVED_FROM_SPACE", space: { name: SPACE } })).body).toEqual({});
    expect(w.chat.spacesOf(a.id)).toEqual([]);
    expect(claims(w.pushes.at(-1)!.envelope)).toMatchObject({ kind: "event", binding_ref: "ref-1" });
  });
  it("keeps no message text in the cloud's database", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    await w.hook(message("the-secret-words-xyzzy", { attachment: [{ attachmentDataRef: { resourceName: "res-1" } }] }));
    w.chat.close();
    for (const f of readdirSync(w.dir).filter((f) => f.startsWith("cloud.db"))) expect(readFileSync(join(w.dir, f)).includes("xyzzy")).toBe(false);
  });
});

describe("D2038: unpairing and the instance going away", () => {
  it("unbinds a space on the instance's signed call", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect(await a.post("/api/v1/chat/spaces/delete", SIGN_CHAT_UNBIND, { space: SPACE })).toEqual({ status: 200, body: { deleted: true } });
    expect((await a.post("/api/v1/chat/spaces/delete", SIGN_CHAT_UNBIND, { space: SPACE })).status).toBe(404);
    expect((await w.hook(message("hi"))).body).toEqual({ text: TEXT.unpaired });
  });
  it("drops the instance's spaces and codes when it is revoked or removed", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a, SPACE);
    await w.pair(b, "spaces/BBBB");
    const cd = b.code();
    await b.register(cd);
    expect(w.registry.revoke(a.id)).toBe(true);
    expect(w.chat.spacesOf(a.id)).toEqual([]);
    expect(w.registry.remove(b.id)).toBe(true);
    expect(w.chat.spacesOf(b.id)).toEqual([]);
    expect((await w.hook({ ...message(cd), space: { name: "spaces/CCCC" } })).body).toEqual({ text: TEXT.badCode });
  });
});

describe("D2038: the instance's Chat API calls", () => {
  const call = (inst: { post: (p: string, d: string, b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }> }, b: Record<string, unknown>) =>
    inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: SPACE, binding_ref: "ref-1", ...b });

  it("makes an allow-listed call with the shared token and hands back Google's answer", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const r = await call(a, { method: "POST", path: `${SPACE}/messages`, query: { threadKey: "t1" }, body: { text: "hello" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 200, content_type: "application/json" });
    expect(Buffer.from(r.body["body"] as string, "base64url").toString()).toContain("messages/x");
    expect(w.calls.at(-1)).toMatchObject({ url: `https://chat.googleapis.com/v1/${SPACE}/messages?threadKey=t1`, method: "POST", auth: "Bearer sa-token", body: JSON.stringify({ text: "hello" }) });
  });
  it("refuses any path outside the space or the list, and an unknown query key", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const n = w.calls.length;
    for (const b of [
      { method: "POST", path: "spaces/OTHER/messages" }, { method: "GET", path: `${SPACE}/members` }, { method: "POST", path: `${SPACE}/messages/../../OTHER/messages` },
      { method: "DELETE", path: SPACE }, { method: "POST", path: `${SPACE}/messages`, query: { fields: "*" } }, { method: "GET", path: "media/never-seen" },
    ]) expect(await call(a, b)).toEqual({ status: 403, body: { error: "path_not_allowed" } });
    expect(w.calls.length).toBe(n);
  });
  it("is 404 for a space the instance doesn't hold or a stale binding_ref", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a);
    expect((await call(b, { method: "POST", path: `${SPACE}/messages` })).status).toBe(404);
    expect((await call(a, { method: "POST", path: `${SPACE}/messages`, binding_ref: "old" })).status).toBe(404);
  });
  it("downloads an attachment seen in the space in the last hour, with alt=media", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    await w.hook(message("see file", { attachment: [{ attachmentDataRef: { resourceName: "res-abc" } }] }));
    w.setUpstream({ status: 200, type: "image/png", body: "PNGDATA" });
    const r = await call(a, { method: "GET", path: "media/res-abc" });
    expect(r.body).toMatchObject({ status: 200, content_type: "image/png", body: Buffer.from("PNGDATA").toString("base64url") });
    expect(w.calls.at(-1)!.url).toBe("https://chat.googleapis.com/v1/media/res-abc?alt=media");
    w.tick(3601);
    expect((await call(a, { method: "GET", path: "media/res-abc" })).status).toBe(403);
  });
  it("uploads an attachment as multipart to the upload path", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const r = await call(a, { method: "POST", path: `${SPACE}/attachments:upload`, body: { filename: "a.txt" }, media: { content_type: "text/plain", data: Buffer.from("file body").toString("base64url") } });
    expect(r.status).toBe(200);
    const last = w.calls.at(-1)!;
    expect(last.url).toBe(`https://chat.googleapis.com/upload/v1/${SPACE}/attachments:upload?uploadType=multipart`);
    expect(last.body).toContain("file body");
    expect(last.body).toContain(JSON.stringify({ filename: "a.txt" }));
  });
  it("is 503 with no token, and limits calls per instance per minute", async () => {
    const w = await world({ limits: { callPerMinute: 2 } });
    const a = w.enroll("alpha-one");
    await w.pair(a);
    w.setToken(false);
    expect(await call(a, { method: "POST", path: `${SPACE}/messages`, body: { text: "x" } })).toEqual({ status: 503, body: { error: "unavailable" } });
    w.setToken(true);
    expect((await call(a, { method: "POST", path: `${SPACE}/messages`, body: { text: "x" } })).status).toBe(200);
    expect(await call(a, { method: "POST", path: `${SPACE}/messages`, body: { text: "x" } })).toEqual({ status: 429, body: { error: "rate_limited" } });
  });
});

describe("D2038: the allow list on its own", () => {
  it("pins the space and the methods", () => {
    expect(allowed("POST", `${SPACE}/messages`, SPACE)?.kind).toBe("message");
    expect(allowed("PATCH", `${SPACE}/messages/m1`, SPACE)?.query).toEqual(["updateMask", "allowMissing"]);
    expect(allowed("DELETE", `${SPACE}/messages/m1`, SPACE)?.query).toEqual(["force"]);
    expect(allowed("GET", `${SPACE}/messages/m1/attachments/a1`, SPACE)?.kind).toBe("attachment");
    expect(allowed("GET", `${SPACE}/messages/m1`, SPACE)).toBeUndefined();
    expect(allowed("POST", `${SPACE}X/messages`, SPACE)).toBeUndefined();
    expect(allowed("PATCH", `${SPACE}/messages/m1/extra`, SPACE)).toBeUndefined();
  });
});

// Q157 [automapal-orcie-fe-2]: the 2056 checks whose mutations survived the tests above.
describe("D2038: checks that only the owning, live instance passes", () => {
  it("refuses instance B unbinding A's space (404), and A keeps the space", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a);
    expect(await b.post("/api/v1/chat/spaces/delete", SIGN_CHAT_UNBIND, { space: SPACE })).toEqual({ status: 404, body: { error: "not_found" } });
    expect(w.chat.spacesOf(a.id)).toEqual([{ space: SPACE, binding_ref: "ref-1" }]);
    const n = w.pushes.length;
    expect((await w.hook(message("still here?"))).body).toEqual({});
    expect(w.pushes).toHaveLength(n + 1);
    expect(claims(w.pushes.at(-1)!.envelope)).toMatchObject({ aud: a.id, binding_ref: "ref-1" });
  });
  it("refuses every signed call from a revoked or removed instance, even with its spaces still in the table", async () => {
    const w = await world();
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a, SPACE);
    await w.pair(b, "spaces/BBBB");
    // Without the hooks, the rows stay, so only signed()'s own check stands between the instance and Google.
    w.registry.onRevoke = undefined;
    w.registry.onRemove = undefined;
    expect(w.registry.revoke(a.id)).toBe(true);
    expect(w.registry.remove(b.id)).toBe(true);
    const n = w.calls.length;
    for (const [inst, space] of [[a, SPACE], [b, "spaces/BBBB"]] as const) {
      expect(await inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space, binding_ref: "ref-1", method: "POST", path: `${space}/messages`, body: { text: "x" } })).toEqual({ status: 404, body: { error: "not_found" } });
      expect(await inst.register(inst.code())).toEqual({ status: 404, body: { error: "not_found" } });
      expect(await inst.post("/api/v1/chat/spaces/delete", SIGN_CHAT_UNBIND, { space })).toEqual({ status: 404, body: { error: "not_found" } });
    }
    expect(w.calls.length).toBe(n);
    expect(w.chat.spacesOf(a.id)).toEqual([{ space: SPACE, binding_ref: "ref-1" }]);
  });
});

describe("D2038: the daily media cap", () => {
  const upload = (inst: { post: (p: string, d: string, b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }> }) =>
    inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: SPACE, binding_ref: "ref-1", method: "POST", path: `${SPACE}/attachments:upload`, body: { filename: "a.txt" }, media: { content_type: "text/plain", data: Buffer.from("file body").toString("base64url") } });
  const mediaGet = (inst: Parameters<typeof upload>[0]) => inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: SPACE, binding_ref: "ref-1", method: "GET", path: "media/res-abc" });
  const message_ = (inst: Parameters<typeof upload>[0]) => inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: SPACE, binding_ref: "ref-1", method: "POST", path: `${SPACE}/messages`, body: { text: "x" } });
  /** The bytes one upload counts against the cap: the multipart body sent plus Google's answer. */
  const oneUpload = async (): Promise<number> => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await upload(a)).status).toBe(200);
    const db = new DatabaseSync(join(w.dir, "cloud.db"));
    const n = (db.prepare("SELECT SUM(bytes) AS n FROM chat_audit WHERE instance_id = ? AND kind = 'media'").get(a.id) as { n: number }).n;
    db.close();
    expect(n).toBeGreaterThan(Buffer.from("file body").length);
    return n;
  };

  it("stops uploads and downloads once the day's bytes reach the cap, but not messages, and opens again after 24 hours", async () => {
    const cap = await oneUpload();
    const w = await world({ limits: { mediaBytesPerDay: cap } });
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await upload(a)).status).toBe(200);
    await w.hook(message("see file", { attachment: [{ attachmentDataRef: { resourceName: "res-abc" } }] }));
    const n = w.calls.length;
    expect(await upload(a)).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(await mediaGet(a)).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(w.calls.length).toBe(n);
    expect((await message_(a)).status).toBe(200);
    w.tick(24 * 3600 + 1);
    expect((await upload(a)).status).toBe(200);
  });
  it("lets the next upload through while the day's bytes are one under the cap, and counts per instance", async () => {
    const cap = await oneUpload();
    const w = await world({ limits: { mediaBytesPerDay: cap + 1 } });
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a);
    expect((await upload(a)).status).toBe(200);
    expect((await upload(a)).status).toBe(200);
    expect((await upload(a)).status).toBe(429);
    await w.pair(b, "spaces/BBBB");
    expect((await b.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: "spaces/BBBB", binding_ref: "ref-1", method: "POST", path: "spaces/BBBB/attachments:upload", body: {}, media: { content_type: "text/plain", data: Buffer.from("file body").toString("base64url") } })).status).toBe(200);
  });
});

describe("D2038 §7: one token bucket for every cloud → Google call", () => {
  const msg = (inst: { post: (p: string, d: string, b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }> }, space = SPACE) =>
    inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space, binding_ref: "ref-1", method: "POST", path: `${space}/messages`, body: { text: "x" } });
  const upload = (inst: Parameters<typeof msg>[0], space = SPACE) =>
    inst.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space, binding_ref: "ref-1", method: "POST", path: `${space}/attachments:upload`, body: {}, media: { content_type: "text/plain", data: Buffer.from("file body").toString("base64url") } });
  const audits = (dir: string) => {
    const db = new DatabaseSync(join(dir, "cloud.db"));
    const rows = db.prepare("SELECT instance_id, kind, result FROM chat_audit WHERE result = 'rate_limited' ORDER BY id").all() as Array<{ instance_id: string; kind: string; result: string }>;
    db.close();
    return rows;
  };
  const apiCalls = (w: { calls: Array<{ url: string }> }) => w.calls.filter((c) => c.url.startsWith("https://chat.googleapis.com/")).length;

  it("drains across two instances: each one's calls spend the same tokens, then both get 429 rate_limited, audited", async () => {
    // Per-instance limits far above the bucket, so only the shared bucket can stop them.
    const w = await world({ limits: { googleBurst: 5, googlePerMinute: 1, callPerMinute: 100 } });
    const a = w.enroll("alpha-one"), b = w.enroll("bravo-two");
    await w.pair(a);
    await w.pair(b, "spaces/BBBB"); // each pairing's "paired" message to the space is one token: 3 left
    expect((await msg(a)).status).toBe(200);
    expect((await upload(b, "spaces/BBBB")).status).toBe(200);
    expect((await msg(b, "spaces/BBBB")).status).toBe(200);
    expect(await msg(a)).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(await upload(b, "spaces/BBBB")).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(audits(w.dir)).toEqual([{ instance_id: a.id, kind: "call", result: "rate_limited" }, { instance_id: b.id, kind: "media", result: "rate_limited" }]);
  });
  it("refills on the clock at the configured rate, never past the burst", async () => {
    const w = await world({ limits: { googleBurst: 2, googlePerMinute: 6, callPerMinute: 100 } });
    const a = w.enroll("alpha-one");
    await w.pair(a); // 1 left
    expect((await msg(a)).status).toBe(200);
    expect((await msg(a)).status).toBe(429);
    w.tick(9); // 6 a minute is one every 10 s
    expect((await msg(a)).status).toBe(429);
    w.tick(1);
    expect((await msg(a)).status).toBe(200);
    expect((await msg(a)).status).toBe(429);
    w.tick(3600); // an idle hour still leaves only the burst
    expect((await msg(a)).status).toBe(200);
    expect((await msg(a)).status).toBe(200);
    expect((await msg(a)).status).toBe(429);
  });
  it("makes no Google fetch at all (not even for the token) while the bucket is empty", async () => {
    const w = await world({ limits: { googleBurst: 2, googlePerMinute: 1, callPerMinute: 100 } });
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await msg(a)).status).toBe(200);
    const n = w.calls.length, m = apiCalls(w);
    let tokenAsks = 0;
    w.setToken(true, () => { tokenAsks++; });
    expect((await msg(a)).status).toBe(429);
    expect((await upload(a)).status).toBe(429);
    expect(await a.post("/api/v1/chat/call", SIGN_CHAT_CALL, { space: SPACE, binding_ref: "ref-1", method: "GET", path: `${SPACE}/messages/m1/attachments/at1` })).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect([w.calls.length, apiCalls(w), tokenAsks]).toEqual([n, m, 0]);
  });
});

describe("D2038: wrong codes per sender per day", () => {
  const from = (sender: string, text: string, space: string) => {
    const m = message(text);
    return { ...m, space: { name: space }, user: { name: sender }, message: { ...m.message, sender: { name: sender } } };
  };
  it("stops a sender after the day's wrong codes in any space, leaves other senders alone, and forgets after 24 hours", async () => {
    const w = await world({ limits: { triesPerSenderPerDay: 3 } });
    const a = w.enroll("alpha-one");
    for (const s of ["spaces/S1", "spaces/S2", "spaces/S3"]) expect((await w.hook(from("users/42", "orcie-WRONG000", s))).body).toEqual({ text: TEXT.badCode });
    w.tick(2 * 3600); // past the per-space hour: only the sender's day is left to stop them
    const good = a.code();
    await a.register(good);
    expect((await w.hook(from("users/42", good, "spaces/S4"))).body).toEqual({ text: TEXT.tooManyTries });
    expect(w.pushes).toHaveLength(0);
    expect((await w.hook(from("users/43", good, "spaces/S4"))).body).toEqual({});
    expect(w.pushes).toHaveLength(1);
    w.tick(24 * 3600 + 1);
    const later = a.code();
    await a.register(later);
    expect((await w.hook(from("users/42", later, "spaces/S5"))).body).toEqual({});
  });
  it("counts the message's sender, falling back to the event's user", async () => {
    const w = await world({ limits: { triesPerSenderPerDay: 1 } });
    const a = w.enroll("alpha-one");
    const m = message("orcie-WRONG000");
    // No sender on the message: the event's user is the one counted.
    expect((await w.hook({ ...m, space: { name: "spaces/S1" }, user: { name: "users/77" }, message: { ...m.message, sender: undefined } })).body).toEqual({ text: TEXT.badCode });
    const good = a.code();
    await a.register(good);
    expect((await w.hook(from("users/77", good, "spaces/S2"))).body).toEqual({ text: TEXT.tooManyTries });
    expect((await w.hook({ ...from("users/78", good, "spaces/S2"), user: { name: "users/77" } })).body).toEqual({});
  });
});

describe("D2038: hook limits", () => {
  it("limits /hooks/google-chat per client address before Google's token is checked, with retry-after", async () => {
    const w = await world({ chatHookPerMinute: 2 });
    expect((await w.hook(message("1"), undefined, "203.0.113.5")).status).toBe(200);
    expect((await w.hook(message("2"), null, "203.0.113.5")).status).toBe(401);
    const over = await w.hook(message("3"), undefined, "203.0.113.5");
    expect([over.status, over.body]).toEqual([429, { error: "rate_limited" }]);
    expect(Number(over.retryAfter)).toBeGreaterThan(0);
    expect((await w.hook(message("4"), null, "203.0.113.5")).status).toBe(429);
    expect((await w.hook(message("5"), undefined, "203.0.113.6")).body).toEqual({ text: TEXT.unpaired });
    w.tick(60);
    expect((await w.hook(message("6"), undefined, "203.0.113.5")).status).toBe(200);
  });
  it("caps signed events app-wide with an empty 429, and still answers 401 to an unsigned one", async () => {
    const w = await world({ limits: { hookPerMinute: 1 } });
    expect((await w.hook(message("1"), undefined, "203.0.113.5")).status).toBe(200);
    const over = await w.hook(message("2"), undefined, "203.0.113.6");
    expect([over.status, over.text]).toEqual([429, ""]);
    expect([(await w.hook(message("3"), null, "203.0.113.7")).status]).toEqual([401]);
    w.tick(60);
    expect((await w.hook(message("4"))).status).toBe(200);
  });
});

describe("Q182: Google Workspace add-on Chat events on /hooks/google-chat", () => {
  it("accepts the add-ons service agent's ID token for this endpoint, with either issuer form, from Google's ID-token keys", async () => {
    const w = await world();
    expect(ADDON_ISSUERS).toEqual(["https://accounts.google.com", "accounts.google.com"]);
    for (const iss of ADDON_ISSUERS) expect((await w.hook(addonMessage("hi"), addonToken(w.now, { claims: { iss } }))).body).toEqual(created(TEXT.unpaired));
    expect([w.idFetches, w.certFetches]).toEqual([1, 0]);
    // The classic format still works beside it, on its own certificates.
    expect((await w.hook(message("hi"))).body).toEqual({ text: TEXT.unpaired });
    expect([w.idFetches, w.certFetches]).toEqual([1, 1]);
  });
  it("answers 401 for a wrong issuer, email, audience (the project number is the classic aud), unverified email, key, or expiry", async () => {
    const w = await world();
    const bad = {
      iss: addonToken(w.now, { claims: { iss: "https://evil.example" } }),
      chatIss: addonToken(w.now, { claims: { iss: CHAT_ISSUER } }),
      email: addonToken(w.now, { claims: { email: addonEmail("999999999999") } }),
      noEmail: addonToken(w.now, { claims: { email: undefined } }),
      unverified: addonToken(w.now, { claims: { email_verified: false } }),
      verifiedString: addonToken(w.now, { claims: { email_verified: "true" } }),
      audProject: addonToken(w.now, { claims: { aud: PROJECT } }),
      audOther: addonToken(w.now, { claims: { aud: "https://other.test/hooks/google-chat" } }),
      expired: addonToken(w.now, { claims: { exp: w.now - 31 } }),
      future: addonToken(w.now, { claims: { iat: w.now + 120 } }),
      // Signed with the Chat issuer's key: an add-on token is checked only against Google's ID-token keys.
      chatKey: addonToken(w.now, { key: google.privateKey, header: { kid: "g1" } }),
      hs256: addonToken(w.now, { header: { alg: "HS256" } }),
    };
    for (const [k, a] of Object.entries(bad)) { const r = await w.hook(addonMessage("hi"), a); expect([k, r.status, r.text]).toEqual([k, 401, ""]); }
    expect(w.pushes).toHaveLength(0);
  });
  it("refuses a body in the other format than its token with 400", async () => {
    const w = await world();
    expect((await w.hook(addonMessage("hi"))).status).toBe(400); // classic token, add-on body
    expect((await w.hook(message("hi"), addonToken(w.now))).status).toBe(400); // add-on token, classic body
    expect((await w.hook(addon({ messagePayload: { message: { text: "x" } } }, { name: "spaces/../x" }), addonToken(w.now))).status).toBe(400);
  });
  it("messagePayload: pairs with a code, then forwards messages in the classic shape with the reply wrapped for the add-on", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    const cd = a.code();
    await a.register(cd);
    expect((await w.hook(addonMessage(cd), addonToken(w.now))).body).toEqual({});
    expect(w.pushes).toHaveLength(1);
    expect(claims(w.pushes[0]!.envelope)).toMatchObject({ kind: "pair", space: SPACE });
    const pairBody = JSON.parse(w.pushes[0]!.body.toString()) as Record<string, unknown>;
    expect(pairBody).toMatchObject({ code: cd, space: SPACE, display_name: "Team room", event: { type: "MESSAGE", format: "addon", space: { name: SPACE }, user: addonUser } });
    expect(await a.post("/api/v1/chat/spaces", SIGN_CHAT_BIND, { space: SPACE, binding_ref: "ref-1" })).toEqual({ status: 200, body: { ok: true } });
    // A paired space: the event goes to the instance as a classic MESSAGE; Google gets an empty ack.
    const att = [{ attachmentDataRef: { resourceName: "att-1" } }];
    expect((await w.hook(addonMessage("hello", { attachment: att }), addonToken(w.now))).body).toEqual({});
    const p = w.pushes[1]!;
    expect(claims(p.envelope)).toMatchObject({ kind: "event", space: SPACE, binding_ref: "ref-1", body_sha256: createHash("sha256").update(p.body).digest("hex") });
    expect(JSON.parse(p.body.toString())).toEqual({
      type: "MESSAGE", format: "addon", space: { name: SPACE, displayName: "Team room", type: "SPACE" }, user: addonUser, eventTime: "2027-01-02T09:00:00Z",
      message: { name: `${SPACE}/messages/m1`, sender: addonUser, text: "@Orcie hello", argumentText: " hello", thread: { name: `${SPACE}/threads/t1` }, attachment: att }, common: COMMON,
    });
    // A second code in a paired space: the classic answer, wrapped.
    expect((await w.hook(addonMessage(a.code()), addonToken(w.now))).body).toEqual(created(TEXT.alreadyPaired));
  });
  it("wraps the offline and timeout answers, and the wrong-code answer, in createMessageAction", async () => {
    for (const [res, t] of [["offline", TEXT.offline], ["timeout", TEXT.timeout]] as const) {
      let mode: PushResult = "delivered";
      const w = await world({ push: () => mode });
      const a = w.enroll("alpha-one");
      await w.pair(a);
      mode = res;
      expect((await w.hook(addonMessage("hello"), addonToken(w.now))).body).toEqual(created(t));
    }
    const w = await world();
    expect((await w.hook(addonMessage("orcie-ZZZZZZZZ"), addonToken(w.now))).body).toEqual(created(TEXT.badCode));
  });
  it("addedToSpacePayload: an unpaired space is told how to pair; a paired one forwards ADDED_TO_SPACE", async () => {
    const w = await world();
    const added = addon({ addedToSpacePayload: { space: { name: SPACE, type: "SPACE" }, interactionAdd: false } });
    expect((await w.hook(added, addonToken(w.now))).body).toEqual(created(TEXT.unpaired));
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await w.hook(added, addonToken(w.now))).body).toEqual({});
    expect(JSON.parse(w.pushes.at(-1)!.body.toString())).toMatchObject({ type: "ADDED_TO_SPACE", space: { name: SPACE }, interactionAdd: false, common: COMMON });
  });
  it("removedFromSpacePayload: drops the space and forwards REMOVED_FROM_SPACE", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await w.hook(addon({ removedFromSpacePayload: { space: { name: SPACE } } }, { name: "spaces/OTHER" }), addonToken(w.now))).body).toEqual({});
    expect(w.chat.spacesOf(a.id)).toEqual([]);
    expect(JSON.parse(w.pushes.at(-1)!.body.toString())).toMatchObject({ type: "REMOVED_FROM_SPACE", space: { name: SPACE } });
  });
  it("appCommandPayload: forwards APP_COMMAND with its command metadata, message and thread", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    const cmd = { appCommandMetadata: { appCommandId: 1, appCommandType: "SLASH_COMMAND" }, space: { name: SPACE }, thread: { name: `${SPACE}/threads/t1` }, message: { name: `${SPACE}/messages/m2`, text: "/status", argumentText: "" } };
    expect((await w.hook(addon({ appCommandPayload: cmd }), addonToken(w.now))).body).toEqual({});
    expect(JSON.parse(w.pushes.at(-1)!.body.toString())).toMatchObject({ type: "APP_COMMAND", appCommandMetadata: cmd.appCommandMetadata, thread: cmd.thread, message: cmd.message, space: { name: SPACE } });
  });
  it("an event with no known payload (App Home) takes its space from chat.space and is forwarded as UNKNOWN", async () => {
    const w = await world();
    const a = w.enroll("alpha-one");
    await w.pair(a);
    expect((await w.hook(addon({}), addonToken(w.now))).body).toEqual({});
    expect(JSON.parse(w.pushes.at(-1)!.body.toString())).toMatchObject({ type: "UNKNOWN", space: { name: SPACE } });
  });
});
