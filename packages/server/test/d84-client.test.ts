// D84 step 3, the instance's side of the cloud: the signed register, the poll (slow_down, expired_token, name_taken, the
// one-time id_token), and Google's key set fetched safely (body capped while streaming, one fetch at a time, and a set too old
// to trust dropped so tokens fail closed).
import { generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn, D84_MAX_INTERVAL_S, SIGN_D84_REGISTER, SIGN_REGISTER } from "../src/adapters/cloud-client.js";
import { JWKS_MAX_AGE_MS, JWKS_MIN_REFRESH_MS, openGoogleKeys } from "../src/adapters/google-keys.js";
import { openSqliteCloud } from "../src/adapters/sqlite-cloud.js";
import { createTestCloud } from "../src/adapters/test-cloud.js";

const T0 = 1_800_000_000;
const BASE = "https://cloud.test";
let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type Answer = { status: number; json?: unknown } | "throw";
function world(o: { start?: (b: Record<string, unknown>) => Answer; polls?: Answer[] } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d84c-"));
  const cloud = createTestCloud(() => T0);
  const inst = generateKeyPairSync("ed25519");
  const pub = inst.publicKey.export({ type: "spki", format: "der" }).subarray(12);
  const challenge = "c".repeat(43);
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const polls = [...(o.polls ?? [])];
  const f = (async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    seen.push({ url, body });
    let a: Answer;
    if (url === `${BASE}/api/v1/instances`) {
      a = o.start ? o.start(body) : { status: 200, json: { request_id: "R".repeat(22), challenge, user_code: "WXZB-BCDF", link_url: `${BASE}/link`, approve_url: `${BASE}/approve?t=${"t".repeat(43)}`, expires_in: 600, interval: 5 } };
    } else if (url.endsWith("/complete")) a = polls.shift() ?? { status: 202, json: { status: "waiting" } };
    else if (url.endsWith("/api/v1/keys")) a = { status: 200 };
    else a = { status: 404 };
    if (a === "throw") throw new Error("offline");
    if (url.endsWith("/api/v1/keys")) return new Response(cloud.keyList().token, { status: 200 });
    return new Response(a.json === undefined ? "" : JSON.stringify(a.json), { status: a.status });
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(dir);
  const client = createCloudSignIn({ store, root: cloud.rootPublic, instanceKey: inst.privateKey, instancePublic: pub, nowS: () => T0, nowMs: () => T0 * 1000, fetch: f, base: BASE });
  return { client, store, seen, pub, inst, challenge };
}
const started = async (w: ReturnType<typeof world>, name = "alice") => {
  const s = await w.client.registerD84(name);
  if (!s.ok) throw new Error(s.reason);
  return s;
};

describe("D84 register, the instance's side", () => {
  it("signs key, name, its own fresh nonce and iat with the instance key, and keeps the nonce for the token check", async () => {
    const w = world();
    const s = await started(w);
    const b = w.seen[0]!.body;
    expect(b).toMatchObject({ public_key: w.pub.toString("base64url"), name: "alice", iat: T0 });
    expect(b["nonce"]).toBe(s.nonce);
    expect(s.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const raw = Buffer.from(`${SIGN_D84_REGISTER}${b["public_key"]}\nalice\n${b["nonce"]}\n${T0}`);
    expect(verify(null, raw, w.inst.publicKey, Buffer.from(b["sig"] as string, "base64url"))).toBe(true);
    expect(s).toMatchObject({ userCode: "WXZB-BCDF", linkUrl: `${BASE}/link`, keyPrefix: w.pub.toString("base64url").slice(0, 8), expiresIn: 600 });
    expect(s.interval()).toBe(5);
    const again = await started(w);
    expect(again.nonce).not.toBe(s.nonce);
  });
  it("refuses anything from the cloud that isn't its own link or the code format, so nothing odd reaches a terminal", async () => {
    const good = { request_id: "R".repeat(22), challenge: "c".repeat(43), user_code: "WXZB-BCDF", link_url: `${BASE}/link`, approve_url: `${BASE}/approve?t=x`, expires_in: 600, interval: 5 };
    for (const bad of [
      { link_url: "https://evil.example/link" }, { link_url: `${BASE}/link?code=WXYZBCDF` }, { link_url: `${BASE}/other` },
      { approve_url: "https://evil.example/approve?t=x" }, { user_code: "WXYZ-BCD\u001b[2J" }, { user_code: "AEIO-UAEI" },
      { expires_in: 86_400 }, { interval: 0 }, { interval: 3600 }, { challenge: "short" },
    ]) {
      const w = world({ start: () => ({ status: 200, json: { ...good, ...bad } }) });
      expect(await w.client.registerD84("alice"), JSON.stringify(bad)).toEqual({ ok: false, reason: "refused" });
    }
    expect(await world({ start: () => ({ status: 429, json: { error: "rate_limited" } }) }).client.registerD84("alice")).toEqual({ ok: false, reason: "rate_limited" });
    expect(await world({ start: () => "throw" }).client.registerD84("alice")).toEqual({ ok: false, reason: "cloud_unreachable" });
    expect(await world({ start: () => ({ status: 400, json: { error: "malformed" } }) }).client.registerD84("alice")).toEqual({ ok: false, reason: "refused" });
  });
  it("polls with the challenge signed; slow_down adds 5 s (capped); 200 stores the registration and hands the token on once", async () => {
    const w = world({ polls: [{ status: 202 }, { status: 429, json: { error: "slow_down" } }, { status: 429, json: { error: "slow_down" } }, { status: 200, json: { instance_id: "inst_1", name: "alice", id_token: "a.b.c" } }] });
    const s = await started(w);
    expect(await s.poll()).toEqual({ kind: "waiting" });
    const sig = w.seen[1]!.body["signature"] as string;
    expect(verify(null, Buffer.from(SIGN_REGISTER + w.challenge), w.inst.publicKey, Buffer.from(sig, "base64url"))).toBe(true);
    expect(await s.poll()).toEqual({ kind: "waiting" });
    expect(s.interval()).toBe(10);
    expect(await s.poll()).toEqual({ kind: "waiting" });
    expect(s.interval()).toBe(15);
    expect(w.store.registration()).toBeUndefined();
    expect(await s.poll()).toEqual({ kind: "registered", instanceId: "inst_1", name: "alice", idToken: "a.b.c" });
    expect(w.store.registration()?.instanceId).toBe("inst_1");
    // Done: no further call to the cloud.
    const n = w.seen.filter((c) => c.url.endsWith("/complete")).length;
    expect(await s.poll()).toEqual({ kind: "expired" });
    expect(w.seen.filter((c) => c.url.endsWith("/complete")).length).toBe(n);
  });
  it("slow_down can't push the interval past the cap", async () => {
    const w = world({ polls: Array.from({ length: 30 }, () => ({ status: 429, json: { error: "slow_down" } })) });
    const s = await started(w);
    for (let i = 0; i < 30; i++) await s.poll();
    expect(s.interval()).toBe(D84_MAX_INTERVAL_S);
  });
  it("expired_token, name_taken and refused end the flow and store nothing; an unreachable cloud keeps it going", async () => {
    for (const [a, kind] of [[{ status: 410, json: { error: "expired_token" } }, "expired"], [{ status: 409, json: { error: "name_taken" } }, "name_taken"], [{ status: 403, json: { error: "refused" } }, "refused"], [{ status: 404 }, "refused"]] as const) {
      const w = world({ polls: [a, { status: 200, json: { instance_id: "inst_1", name: "alice", id_token: "a.b.c" } }] });
      const s = await started(w);
      expect(await s.poll()).toEqual({ kind });
      expect(await s.poll()).toEqual({ kind: "expired" });
      expect(w.store.registration()).toBeUndefined();
    }
    const w = world({ polls: ["throw", { status: 503 }, { status: 202 }] });
    const s = await started(w);
    expect(await s.poll()).toEqual({ kind: "cloud_unreachable" });
    expect(await s.poll()).toEqual({ kind: "cloud_unreachable" });
    expect(await s.poll()).toEqual({ kind: "waiting" });
  });
  it("a 200 without a token, with another name, or with a bad id is refused and stores nothing", async () => {
    for (const json of [{ instance_id: "inst_1", name: "alice" }, { instance_id: "inst_1", name: "mallory", id_token: "a.b.c" }, { instance_id: "bad id!", name: "alice", id_token: "a.b.c" }, { instance_id: "inst_1", name: "alice", id_token: "x".repeat(9000) }]) {
      const w = world({ polls: [{ status: 200, json }] });
      const s = await started(w);
      expect(await s.poll(), JSON.stringify(json).slice(0, 80)).toEqual({ kind: "refused" });
      expect(w.store.registration()).toBeUndefined();
    }
  });
});

describe("Google's key set, step 3 fixes", () => {
  const A = generateKeyPairSync("rsa", { modulusLength: 2048 }), B = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const CLIENT = "123-abc.apps.googleusercontent.com", NONCE = "n".repeat(43), NOW = 1_800_000_000;
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = (kid = "k1", key: KeyObject = A.privateKey) => {
    const head = b64({ alg: "RS256", kid, typ: "JWT" }), body = b64({ iss: "https://accounts.google.com", aud: CLIENT, sub: "1", email: "o@example.com", email_verified: true, nonce: NONCE, iat: NOW - 5, exp: NOW + 3000 });
    return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
  };
  const jwks = (...ks: Array<[string, KeyObject]>) => JSON.stringify({ keys: ks.map(([kid, k]) => ({ ...k.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" })) });
  const c = { clientId: CLIENT, nonce: NONCE, nowS: NOW };

  it("a body over 64 KiB is dropped while streaming, without a length header, and the keys held stay", async () => {
    let big = false, pulled = 0;
    const f = (async () => {
      if (!big) return new Response(jwks(["k1", A.publicKey]), { status: 200 });
      const stream = new ReadableStream<Uint8Array>({ pull(ctl) { pulled++; ctl.enqueue(new Uint8Array(16 * 1024).fill(32)); if (pulled > 1000) ctl.close(); } });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect((await g.check(token(), c)).ok).toBe(true);
    big = true; t += JWKS_MIN_REFRESH_MS;
    expect(await g.check(token("k9"), c)).toMatchObject({ ok: false, reason: "unknown_kid" });
    expect(pulled).toBeLessThan(10);
    expect((await g.check(token(), c)).ok).toBe(true);
  });
  it("checks that arrive during a refresh wait for it: one fetch, and both are accepted", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let n = 0;
    const f = (async () => { n++; await gate; return new Response(jwks(["k1", A.publicKey]), { status: 200 }); }) as unknown as typeof fetch;
    const g = openGoogleKeys({ fetch: f, nowMs: () => 0 });
    const a = g.check(token(), c), b = g.check(token(), c);
    release();
    expect((await a).ok).toBe(true);
    expect((await b).ok).toBe(true);
    expect(n).toBe(1);
  });
  it("within the max age, a 200 with an empty or garbage key set keeps the keys held (QA on step 1)", async () => {
    let body = jwks(["k1", A.publicKey]);
    const f = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect((await g.check(token(), c)).ok).toBe(true);
    for (const bad of ['{"keys":[]}', '{"keys":[{"kty":"RSA","kid":"x"}]}', '{"keys":"no"}', "garbage"]) {
      body = bad; t += JWKS_MIN_REFRESH_MS;
      expect(await g.check(token("k9"), c), bad).toMatchObject({ ok: false, reason: "unknown_kid" });
      expect((await g.check(token(), c)).ok, bad).toBe(true);
    }
    expect(g.fetches()).toBe(5);
  });
  it("a set older than the max age is fetched again, and a key Google stopped publishing is refused", async () => {
    let set = jwks(["k1", A.publicKey], ["k2", B.publicKey]);
    const f = (async () => new Response(set, { status: 200 })) as unknown as typeof fetch;
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect((await g.check(token("k2", B.privateKey), c)).ok).toBe(true);
    set = jwks(["k1", A.publicKey]);
    t += JWKS_MAX_AGE_MS - 1;
    expect((await g.check(token("k2", B.privateKey), c)).ok).toBe(true);
    t += 1;
    // At the max age the set is fetched before the check: a key still published passes at once, a retired one is refused.
    expect((await g.check(token(), c)).ok).toBe(true);
    expect(g.fetches()).toBe(2);
    expect(await g.check(token("k2", B.privateKey), c)).toMatchObject({ ok: false, reason: "unknown_kid" });
  });
  it("fails closed: once the set is too old and Google can't be reached, every token is refused until a fetch succeeds", async () => {
    let up = true;
    const f = (async () => { if (!up) throw new Error("offline"); return new Response(jwks(["k1", A.publicKey]), { status: 200 }); }) as unknown as typeof fetch;
    let t = 0; const g = openGoogleKeys({ fetch: f, nowMs: () => t });
    expect((await g.check(token(), c)).ok).toBe(true);
    up = false; t += JWKS_MAX_AGE_MS;
    expect(await g.check(token(), c)).toMatchObject({ ok: false, reason: "unknown_kid" });
    t += 1000;
    expect(await g.check(token(), c)).toMatchObject({ ok: false, reason: "unknown_kid" });
    up = true; t += JWKS_MIN_REFRESH_MS;
    expect((await g.check(token(), c)).ok).toBe(true);
  });
});
