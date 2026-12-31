// #1795 slice (b) [automapal-orcie-be]: `hook.verify` with scheme `jwt-rs256` (docs/design/d1662-chat-channels.md §14.1, §14.2,
// §14.6) against a real sqlite channel store and a fake key-set endpoint. Keys and issuer come only from the manifest; the audience
// is the binding's own slot. On main the scheme is unknown (bad_params) and an audience slot is not a slot kind.
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign as rsaSign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_HOOK_VERIFY_CODES, PLUGIN_HOOK_VERIFY_SCHEMES, type PluginChatChannelEntry, type PluginGrants } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import type { JwksFetch } from "../../src/domain/plugin-jwks.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ISSUER = "https://issuer.chat.example";
const JWKS = "https://keys.chat.example/jwks";
const MIN = 60_000;
const HOUR = 60 * MIN;
const entries = [
  { id: "groups", label: "Groups", hook: "events", jwt: { issuer: ISSUER, jwksUrl: JWKS },
    secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }, { name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }] },
  { id: "plainhook", label: "No jwt", hook: "events2", secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }] },
] as unknown as PluginChatChannelEntry[];
const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: ["api.example.com"], secrets: ["APP_TOKEN"], people: [] };

type Jwk = Record<string, unknown>;
const pair = (bits = 2048) => generateKeyPairSync("rsa", { modulusLength: bits });
const jwkOf = (k: KeyObject, kid: string, over: Jwk = {}): Jwk => ({ ...createPublicKey(k).export({ format: "jwk" }), kid, use: "sig", alg: "RS256", ...over });
const b64u = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1795-"));
  dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  const audit: Array<{ kind: string; detail: string }> = [];
  let clock = Date.UTC(2026, 11, 30, 12);
  const k1 = pair();
  // The fake chat service's key-set endpoint.
  const svc = { keys: [jwkOf(k1.privateKey, "k1")] as Jwk[], cacheControl: "max-age=3600" as string | undefined, down: false, status: 200, raw: undefined as string | undefined };
  const fetched: string[] = [];
  const jwks: JwksFetch = async (url) => {
    fetched.push(url);
    if (svc.down) throw Object.assign(new Error("unreachable"), { code: "unreachable" });
    return { status: svc.status, body: Buffer.from(svc.raw ?? JSON.stringify({ keys: svc.keys })), ...(svc.cacheControl ? { cacheControl: svc.cacheControl } : {}) };
  };
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7),
    audit: (kind, detail) => { audit.push({ kind, detail }); }, now: () => clock,
    pluginSecret: (_pid, slot) => (slot === "APP_TOKEN" ? "app-tok" : undefined), canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: (p) => ({ seq: 1, threadSeq: p.parentSeq ?? 1 }),
    callPlugin: async () => ({}), markChannelRemoved: () => undefined,
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
    jwks,
  });
  const ctx: PluginChannelsCtx = { pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["groups", "plainhook"]), running: true, threadRef: () => "ref" };
  ch.setTenants("acme", ["T1"], "owner");
  const bind = (channelId: string, group: string, secrets: Record<string, string>) =>
    ch.create("acme", { channelId, grant: "discuss", senders: "all", groupLabel: `#${group}`, conversationId: `c-${group}`, agentId: "ag-1", tenant: "T1", group, secrets }, "owner").binding.bindingId;
  /** A token as the chat service would mint it. */
  const token = (claims: Record<string, unknown>, o: { kid?: string; alg?: string; key?: KeyObject; header?: Jwk } = {}) => {
    const now = Math.floor(clock / 1000);
    const head = { alg: o.alg ?? "RS256", typ: "JWT", kid: o.kid ?? "k1", ...o.header };
    const body = { iss: ISSUER, aud: "bot-a", iat: now, exp: now + 300, ...claims };
    const data = `${b64u(head)}.${b64u(body)}`;
    return `${data}.${rsaSign("RSA-SHA256", Buffer.from(data), o.key ?? k1.privateKey).toString("base64url")}`;
  };
  const request = (bid: string, headers: Record<string, string>) => ch.openRequest("acme", "events", bid, headers, Buffer.from("{}"))!;
  const verify = (requestId: string, scheme: unknown = { type: "jwt-rs256", header: "Authorization", prefix: "Bearer " }, slot = "BOT_AUD") =>
    ch.call(ctx, "hook.verify", { requestId, scheme, slot }) as Promise<{ ok: boolean; code?: string }>;
  /** Open a request carrying `tok` on binding `bid` and verify it. */
  const check = (bid: string, tok: string, scheme?: unknown, slot?: string) => verify(request(bid, { Authorization: `Bearer ${tok}` }), scheme, slot);
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code; } };
  const kind = (k: string) => audit.filter((l) => l.kind === k).map((l) => l.detail);
  return { ch, ctx, svc, fetched, k1, bind, token, request, verify, check, code, kind, tick: (ms: number) => { clock += ms; }, now: () => clock };
}

describe("#1795 (b): the contract", () => {
  it("adds the scheme, the no_keys code and the §14.2 numbers", () => {
    expect(PLUGIN_HOOK_VERIFY_SCHEMES).toContain("jwt-rs256");
    expect(PLUGIN_HOOK_VERIFY_CODES).toContain("no_keys");
    expect(PLUGIN_CHAT_CHANNEL_LIMITS).toMatchObject({
      jwtTokenBytes: 8192, jwksBytes: 65536, jwtSkewMs: 5 * MIN, jwksMinMs: 5 * MIN, jwksMaxMs: 24 * HOUR, jwksDefaultMs: HOUR,
      jwksRefetchMs: MIN, jwksStaleMs: 24 * HOUR, jwksTimeoutMs: 10_000,
    });
  });
});

describe("#1795 (b): hook.verify jwt-rs256 (§14.2)", () => {
  it("a good token verifies and delivers; the key set is fetched once from the manifest's jwksUrl and audited", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    const rq = t.request(bid, { Authorization: `Bearer ${t.token({})}` });
    expect(await t.verify(rq)).toEqual({ ok: true });
    expect(await t.ch.call(t.ctx, "channel.deliver", { channel: "groups", tenant: "T1", group: "G1", event: "e1", message: "m1", sender: { id: "U1", name: "Ann" }, text: "hi", mention: false, requestId: rq }))
      .toEqual({ seq: 1, thread: "1.ref" });
    // An array aud holding the value, and no prefix in the scheme with a bare header, both pass; the cache serves them.
    expect(await t.check(bid, t.token({ aud: ["other", "bot-a"] }))).toEqual({ ok: true });
    expect(await t.verify(t.request(bid, { "X-Token": t.token({}) }), { type: "jwt-rs256", header: "x-token" })).toEqual({ ok: true });
    expect(t.fetched).toEqual([JWKS]);
    expect(t.kind("plugin.keys")).toEqual(["acme keys.chat.example ok 1"]);
  });

  it("refuses none, HS256 keyed with the public key, PS256, a wrong iss or aud, and binding A's token on B", async () => {
    const t = setup();
    const a = t.bind("groups", "GA", { BOT_AUD: "bot-a" });
    const b = t.bind("groups", "GB", { BOT_AUD: "bot-b" });
    const now = Math.floor(t.now() / 1000);
    const claims = b64u({ iss: ISSUER, aud: "bot-a", iat: now, exp: now + 300 });
    const none = `${b64u({ alg: "none", kid: "k1" })}.${claims}.`;
    expect(await t.check(a, none)).toEqual({ ok: false, code: "bad_signature" });
    // Algorithm confusion: an HMAC over the token keyed with the set's public key (as PEM and as the JWK's n).
    const pem = createPublicKey(t.k1.privateKey).export({ format: "pem", type: "spki" }) as string;
    for (const key of [pem, String(t.svc.keys[0]!.n)]) {
      const data = `${b64u({ alg: "HS256", kid: "k1" })}.${claims}`;
      expect(await t.check(a, `${data}.${createHmac("sha256", key).update(data).digest("base64url")}`)).toEqual({ ok: false, code: "bad_signature" });
    }
    expect(await t.check(a, t.token({}, { alg: "PS256" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(a, t.token({ iss: "https://issuer.chat.example/" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(a, t.token({ aud: "bot-ab" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(a, t.token({ aud: ["bot-b"] }))).toEqual({ ok: false, code: "bad_signature" });
    // A's token on B's hook: B's audience is bot-b.
    expect(await t.check(b, t.token({ aud: "bot-a" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(b, t.token({ aud: "bot-b" }))).toEqual({ ok: true });
    // A signature by another key under the set's kid.
    expect(await t.check(a, t.token({}, { key: pair().privateKey }))).toEqual({ ok: false, code: "bad_signature" });
    expect(t.kind("plugin.hook")).toContain(`acme events ${a} 401 bad_signature`);
  });

  it("refuses an expired, a not-yet-valid and a future-issued token as stale, with 5 minutes of skew; exp is required", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    const now = Math.floor(t.now() / 1000);
    expect(await t.check(bid, t.token({ exp: now - 301 }))).toEqual({ ok: false, code: "stale" });
    expect(await t.check(bid, t.token({ exp: now - 290 }))).toEqual({ ok: true });
    expect(await t.check(bid, t.token({ nbf: now + 301 }))).toEqual({ ok: false, code: "stale" });
    expect(await t.check(bid, t.token({ iat: now + 301 }))).toEqual({ ok: false, code: "stale" });
    expect(await t.check(bid, t.token({ iat: now + 290 }))).toEqual({ ok: true });
    expect(await t.check(bid, t.token({ exp: undefined }))).toEqual({ ok: false, code: "stale" });
    expect(await t.check(bid, t.token({ nbf: "soon" }))).toEqual({ ok: false, code: "stale" });
    // A signature failure is decided before the times.
    expect(await t.check(bid, t.token({ exp: now - 999 }, { key: pair().privateKey }))).toEqual({ ok: false, code: "bad_signature" });
  });

  it("answers no_header when absent and bad_signature for a wrong prefix, a malformed or oversized token", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    expect(await t.verify(t.request(bid, {}))).toEqual({ ok: false, code: "no_header" });
    expect(await t.verify(t.request(bid, { Authorization: t.token({}) }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, "a.b")).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, "a.b+c.d")).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, `${b64u("not json")}.${b64u({})}.AAAA`)).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({}, { header: { kid: 7 } }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({ pad: "x".repeat(PLUGIN_CHAT_CHANNEL_LIMITS.jwtTokenBytes) }))).toEqual({ ok: false, code: "bad_signature" });
    expect(t.fetched).toEqual([]); // nothing in the header got that far
  });

  it("ignores jku, x5u, jwk and x5c in the token header: keys come only from jwksUrl", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    const evil = pair();
    const header = { jku: "https://evil.example/jwks", x5u: "https://evil.example/cert", jwk: jwkOf(evil.privateKey, "k1"), x5c: ["AAAA"] };
    expect(await t.check(bid, t.token({}, { key: evil.privateKey, header }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({}, { header }))).toEqual({ ok: true });
    expect(t.fetched).toEqual([JWKS]);
  });

  it("refuses keys of the wrong kind, use, alg or size in the set", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    const small = pair(1024);
    const big = pair(4096);
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    t.svc.keys = [
      jwkOf(t.k1.privateKey, "enc", { use: "enc" }), jwkOf(t.k1.privateKey, "ps", { alg: "PS256" }), jwkOf(small.privateKey, "small"),
      { ...createPublicKey(ec.privateKey).export({ format: "jwk" }), kid: "ec" }, jwkOf(big.privateKey, "big", { use: undefined, alg: undefined }),
    ];
    expect(await t.check(bid, t.token({}, { kid: "enc" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({}, { kid: "ps" }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({}, { kid: "small", key: small.privateKey }))).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.check(bid, t.token({}, { kid: "big", key: big.privateKey }))).toEqual({ ok: true });
  });

  it("an unknown kid refetches once and then answers from cache; 100 made-up kids in a minute make one refetch", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
    // The service rotates: k2 appears; the first k2 token refetches, later ones are served from the cache.
    const k2 = pair();
    t.svc.keys = [jwkOf(t.k1.privateKey, "k1"), jwkOf(k2.privateKey, "k2")];
    t.tick(MIN);
    expect(await t.check(bid, t.token({}, { kid: "k2", key: k2.privateKey }))).toEqual({ ok: true });
    expect(await t.check(bid, t.token({}, { kid: "k2", key: k2.privateKey }))).toEqual({ ok: true });
    expect(t.fetched).toHaveLength(2);
    // A flood of made-up kids in the next minute: one refetch, then bad_signature from the cache.
    t.tick(MIN);
    for (let i = 0; i < 100; i += 1) {
      const rq = t.request(bid, { Authorization: `Bearer ${t.token({}, { kid: `made-up-${i}` })}` });
      expect(await t.verify(rq)).toEqual({ ok: false, code: "bad_signature" });
    }
    expect(t.fetched).toHaveLength(3);
    // Known keys keep working through the flood.
    expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
    expect(t.fetched).toHaveLength(3);
  });

  it("caches for max-age clamped to 5 min - 24 h, 1 h when absent", async () => {
    for (const [cc, ttl] of [["max-age=60", 5 * MIN], ["public, max-age=7200", 2 * HOUR], ["max-age=999999", 24 * HOUR], [undefined, HOUR]] as const) {
      const t = setup();
      t.svc.cacheControl = cc;
      const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
      expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
      t.tick(ttl - 1000);
      expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
      expect(t.fetched, String(cc)).toHaveLength(1);
      t.tick(2000);
      expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
      expect(t.fetched, String(cc)).toHaveLength(2);
    }
  });

  it("an unreachable set is no_keys; a stale good set is used until 24 h after it was fetched", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    t.svc.down = true;
    expect(await t.check(bid, t.token({}))).toEqual({ ok: false, code: "no_keys" });
    expect(t.kind("plugin.keys")).toEqual(["acme keys.chat.example failed unreachable"]);
    t.svc.down = false;
    t.tick(MIN);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
    // Expired by max-age, refetch fails: the last good set serves until its 24 h end.
    t.svc.down = true;
    t.tick(2 * HOUR);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
    t.tick(21 * HOUR);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: true });
    t.tick(HOUR);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: false, code: "no_keys" });
    expect(t.kind("plugin.hook")).toContain(`acme events ${bid} 401 no_keys`);
    // A bad body or status is a failed fetch too.
    t.svc.down = false;
    t.svc.raw = "not json";
    t.tick(MIN);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: false, code: "no_keys" });
    t.svc.raw = undefined;
    t.svc.status = 500;
    t.tick(MIN);
    expect(await t.check(bid, t.token({}))).toEqual({ ok: false, code: "no_keys" });
    expect(t.kind("plugin.keys").at(-1)).toMatch(/^acme keys\.chat\.example failed /);
  });

  it("answers secret_scope off a jwt entry, for a non-audience slot, and for an audience slot under hmac or token", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a", BOT_SECRET: "s3cret" });
    expect(await t.check(bid, t.token({}), undefined, "BOT_SECRET")).toEqual({ ok: false, code: "secret_scope" });
    expect(await t.check(bid, t.token({}), undefined, "APP_TOKEN")).toEqual({ ok: false, code: "secret_scope" });
    expect(await t.verify(t.request(bid, { "x-token": "bot-a" }), { type: "token", header: "x-token" }, "BOT_AUD")).toEqual({ ok: false, code: "secret_scope" });
    expect(await t.verify(t.request(bid, { "x-sig": "00" }), { type: "hmac-sha256", header: "x-sig", encoding: "hex", signed: "body" }, "BOT_AUD")).toEqual({ ok: false, code: "secret_scope" });
    // An entry without jwt.
    const p = t.bind("plainhook", "G2", { BOT_AUD: "bot-a" });
    const rq = t.ch.openRequest("acme", "events2", p, { authorization: `Bearer ${t.token({})}` }, Buffer.from("{}"))!;
    expect(await t.verify(rq)).toEqual({ ok: false, code: "secret_scope" });
    // The install-wide hook path (no binding).
    const wide = t.ch.openRequest("acme", "events", undefined, { authorization: `Bearer ${t.token({})}` }, Buffer.from("{}"));
    expect(await t.verify(wide)).toEqual({ ok: false, code: "secret_scope" });
    // Lead review on PR 1811: an install secret that is granted and set is still refused under jwt-rs256 on the install-wide hook.
    expect(await t.verify(wide, undefined, "APP_TOKEN")).toEqual({ ok: false, code: "secret_scope" });
    expect(t.kind("plugin.hook").slice(-2)).toEqual(["acme events - 401 secret_scope", "acme events - 401 secret_scope"]);
    expect(t.fetched).toEqual([]);
    // An unset audience is no_secret.
    const u = t.bind("groups", "G3", {});
    expect(await t.check(u, t.token({}))).toEqual({ ok: false, code: "no_secret" });
    // A bad prefix in the scheme is bad_params.
    expect(await t.code(t.verify(t.request(bid, {}), { type: "jwt-rs256", header: "authorization", prefix: "x".repeat(33) }))).toBe("bad_params");
  });

  it("the 4-verify cap and the 60 s TTL still hold", async () => {
    const t = setup();
    const bid = t.bind("groups", "G1", { BOT_AUD: "bot-a" });
    const rq = t.request(bid, { Authorization: `Bearer ${t.token({})}` });
    for (let i = 0; i < 4; i += 1) expect(await t.verify(rq)).toEqual({ ok: true });
    expect(await t.verify(rq)).toEqual({ ok: false, code: "no_request" });
    const rq2 = t.request(bid, { Authorization: `Bearer ${t.token({})}` });
    t.tick(61_000);
    expect(await t.verify(rq2)).toEqual({ ok: false, code: "no_request" });
  });

  it("an audience value is 1-255 printable ASCII; the cache is per install and dropped on plugin removal", async () => {
    const t = setup();
    expect(() => t.bind("groups", "G1", { BOT_AUD: "x".repeat(256) })).toThrow();
    expect(() => t.bind("groups", "G2", { BOT_AUD: "bot\na" })).toThrow();
    const bid = t.bind("groups", "G3", { BOT_AUD: "x".repeat(255) });
    expect(await t.check(bid, t.token({ aud: "x".repeat(255) }))).toEqual({ ok: true });
    t.ch.removePlugin("acme");
    t.ch.setTenants("acme", ["T1"], "owner");
    const again = t.bind("groups", "G4", { BOT_AUD: "bot-a" });
    expect(await t.check(again, t.token({}))).toEqual({ ok: true });
    expect(t.fetched).toHaveLength(2);
    expect(t.ch.bindingSecret("acme", again, "BOT_AUD")).toBeUndefined(); // fetch never gets an audience slot
  });
});

// Keep createPrivateKey referenced for the type-only import check.
void createPrivateKey;
