// #1795 slice (c) [automapal-orcie-be-4]: the host call `oauth.token {slot, scope}` (docs/design/d1662-chat-channels.md §14.3, tests
// §14.6(c)). The token endpoint is the SDK's fakeTokenEndpoint behind a fake pinned request, so the signed assertion is checked for real.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fakeTokenEndpoint } from "@orcie/plugin-sdk";
import type { PluginChatChannelEntry } from "@orcie/contract";
import { createPluginOAuth, parseKey, type PluginOAuthOptions } from "../../src/adapters/plugin-oauth.js";
import { pluginFetcher } from "../../src/adapters/plugin-fetch.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels } from "../../src/domain/plugin-chat-channels.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import { PluginRpcError } from "../../src/domain/plugin-rpc.js";
import type { AuditEvent } from "../../src/ports.js";

const TOKEN_URL = "https://login.example.com/oauth2/token";
const kp = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const keyValue = (clientId = "bot@example", extra: Record<string, unknown> = {}) => JSON.stringify({ clientId, privateKey: kp.privateKey, ...extra });
/** A marker inside the key's JSON: it must never show up in an audit line, an answer or an error. */
const CANARY = "kid-canary-7f3a";

type Setup = {
  status?: number; body?: string; fail?: boolean; resolve?: string[]; delay?: Promise<void>;
  install?: string | undefined; binding?: Record<string, string>;
};
function setup(x: Setup = {}) {
  let t = 1_000_000;
  const audit: string[] = [];
  const ep = fakeTokenEndpoint({ publicKey: kp.publicKey, tokenUrl: TOKEN_URL, scopes: ["chat.bot", "chat.read"], clientId: "bot@example", now: () => t });
  const sent: Array<{ ip: string; host: string; url: string; body: string }> = [];
  const request: NonNullable<PluginOAuthOptions["request"]> = async (a, u, init) => {
    sent.push({ ip: a.ip, host: a.host, url: u.href, body: String(init.body) });
    if (x.delay) await x.delay;
    if (x.fail) throw new Error("connect ECONNREFUSED");
    if (x.status !== undefined || x.body !== undefined) return new Response(x.body ?? "", { status: x.status ?? 200 });
    const r = ep.handle(String(init.body));
    return new Response(r.body, { status: r.status });
  };
  const values: Record<string, string | undefined> = { SA_KEY: "install" in x ? x.install : keyValue("bot@example", { keyId: CANARY }) };
  const oauth = createPluginOAuth({
    audit: { record: (e: AuditEvent) => { audit.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] } as never,
    resolve: async () => x.resolve ?? ["93.184.216.34"], own: new Set<string>(), request, now: () => t,
    plugin: (pid) => (pid === "acme" ? {
      oauth: { tokenUrl: TOKEN_URL, scopes: ["chat.bot", "chat.read"] },
      installKeys: ["SA_KEY"], channelKeys: { groups: ["BIND_KEY"] },
    } : undefined),
    secretValue: (pid, name) => (pid === "acme" ? values[name] : undefined),
    bindingSecretValue: (pid, bid, name) => (pid === "acme" && name === "BIND_KEY" ? x.binding?.[bid] : undefined),
  });
  return { oauth, audit, sent, ep, tick: (ms: number) => { t += ms; }, now: () => t };
}
const code = (r: unknown) => (r as { error?: { code: string } }).error?.code ?? "ok";
const tok = (r: unknown) => (r as { accessToken: string }).accessToken;

describe("#1795 §14.3 oauth.token", () => {
  it("mints with the install key: an RFC 7523 assertion the endpoint verifies, the claims of §14.3, audited without the token", async () => {
    const s = setup();
    const r = await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    expect(code(r)).toBe("ok");
    expect(tok(r)).toBe(s.ep.accepted[0]!.accessToken);
    expect((r as { expiresAt: number }).expiresAt).toBe(s.now() + 3_600_000);
    const c = s.ep.accepted[0]!.claims;
    expect(c).toMatchObject({ iss: "bot@example", sub: "bot@example", aud: TOKEN_URL, scope: "chat.bot" });
    expect((c["exp"] as number) - (c["iat"] as number)).toBe(300);
    expect(typeof c["jti"]).toBe("string");
    expect(s.ep.accepted[0]!.header["kid"]).toBe(CANARY);
    expect(s.sent[0]).toMatchObject({ ip: "93.184.216.34", host: "login.example.com", url: TOKEN_URL });
    expect(s.audit).toEqual(["plugin.oauth acme - SA_KEY chat.bot ok"]);
    expect(JSON.stringify(s.audit)).not.toContain(tok(r));
  });

  it("bad_scope first (not declared, not a string, no oauth at all), then secret_scope, then no_secret", async () => {
    const s = setup({ install: undefined });
    expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "admin" }))).toBe("bad_scope");
    expect(code(await s.oauth.token("acme", { slot: "NOPE", scope: 7 }))).toBe("bad_scope");
    expect(code(await s.oauth.token("other", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("bad_scope");
    expect(code(await s.oauth.token("acme", { slot: "NOPE", scope: "chat.bot" }))).toBe("secret_scope");
    expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("no_secret");
    expect(s.sent).toHaveLength(0);
    expect(s.audit.at(-1)).toBe("plugin.oauth acme - SA_KEY chat.bot no_secret");
  });

  it("a binding slot only from that binding's own call; another binding gets its own key and cache", async () => {
    const s = setup({ binding: { b1: keyValue(), b2: keyValue() } });
    expect(code(await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }))).toBe("secret_scope");
    expect(code(await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, { bindingId: "b1", channelId: "other" }))).toBe("secret_scope");
    const a = await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, { bindingId: "b1", channelId: "groups" });
    const b = await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, { bindingId: "b2", channelId: "groups" });
    expect(code(a)).toBe("ok");
    expect(tok(a)).not.toBe(tok(b));
    expect(s.sent).toHaveLength(2);
    expect(s.audit).toContain("plugin.oauth acme b1 BIND_KEY chat.bot ok");
    // The ok line is throttled per binding: b2's own line within the same minute.
    expect(s.audit).toContain("plugin.oauth acme b2 BIND_KEY chat.bot ok");
  });

  it("a cached token while it has more than 60 s left, then a fresh one; ok is audited at most once a minute", async () => {
    const s = setup();
    const first = tok(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }));
    s.tick(3_600_000 - 61_000);
    expect(tok(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe(first);
    expect(s.sent).toHaveLength(1);
    s.tick(2_000); // 59 s left: re-minted
    const second = tok(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }));
    expect(second).not.toBe(first);
    expect(s.sent).toHaveLength(2);
    // Another scope is another cache entry.
    await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.read" });
    expect(s.sent).toHaveLength(3);
    const s2 = setup();
    for (let i = 0; i < 3; i++) await s2.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    expect(s2.audit).toEqual(["plugin.oauth acme - SA_KEY chat.bot ok"]);
  });

  it("racing calls share one request", async () => {
    let release!: () => void;
    const s = setup({ delay: new Promise<void>((r) => { release = r; }) });
    const calls = [1, 2, 3].map(() => s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const out = await Promise.all(calls);
    expect(s.sent).toHaveLength(1);
    expect(new Set(out.map(tok)).size).toBe(1);
  });

  it("the 31st call in a minute is rate_limited, cached answers included, audited once; the next minute is open again", async () => {
    const s = setup();
    for (let i = 0; i < 30; i++) expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("ok");
    expect(s.sent).toHaveLength(1);
    expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("rate_limited");
    expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("rate_limited");
    expect(s.audit.filter((l) => l.endsWith("rate_limited"))).toEqual(["plugin.oauth acme - SA_KEY chat.bot rate_limited"]);
    s.tick(60_001);
    expect(code(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("ok");
  });

  it("maps failures: non-2xx token_refused (status audited, body never), no connection or a refused address token_unreachable, a bad body bad_response", async () => {
    const refused = setup({ status: 401, body: '{"error":"invalid_client","secret":"leak-me"}' });
    expect(code(await refused.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("token_refused");
    expect(refused.audit).toEqual(["plugin.oauth acme - SA_KEY chat.bot token_refused 401"]);
    expect(code(await setup({ fail: true }).oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("token_unreachable");
    const local = setup({ resolve: ["127.0.0.1"] });
    expect(code(await local.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("token_unreachable");
    expect(local.sent).toHaveLength(0);
    expect(code(await setup({ resolve: ["93.184.216.34", "10.1.2.3"] }).oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("token_unreachable");
    for (const body of ["not json", "[]", '{"access_token":"x","token_type":"mac","expires_in":3600}', '{"access_token":"x","token_type":"Bearer","expires_in":5}',
      '{"access_token":"has space","token_type":"Bearer","expires_in":3600}', '{"token_type":"Bearer","expires_in":3600}', `{"access_token":"x","token_type":"Bearer","expires_in":3600,"pad":"${"x".repeat(70_000)}"}`]) {
      expect(code(await setup({ body }).oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }))).toBe("bad_response");
    }
  });

  it("a stored value that isn't a key is no_secret, and the key's text never reaches an answer or an audit line", async () => {
    const s = setup({ install: JSON.stringify({ clientId: "x", privateKey: CANARY }) });
    const r = await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    expect(code(r)).toBe("no_secret");
    const ok = setup();
    const r2 = await ok.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    const all = JSON.stringify([r, r2, s.audit, ok.audit]);
    expect(all).not.toContain(CANARY);
    expect(all).not.toContain("PRIVATE KEY");
    expect(ok.sent[0]!.body).not.toContain("PRIVATE KEY");
  });

  it("a drop forgets the cache (all or one binding's), and an answer in flight at the drop isn't cached", async () => {
    const s = setup({ binding: { b1: keyValue(), b2: keyValue() } });
    const sc = (b: string) => ({ bindingId: b, channelId: "groups" });
    await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, sc("b1"));
    await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, sc("b2"));
    expect(s.sent).toHaveLength(2);
    s.oauth.drop("acme", "b1");
    await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, sc("b1"));
    await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, sc("b2"));
    expect(s.sent).toHaveLength(3);
    s.oauth.drop("acme");
    await s.oauth.token("acme", { slot: "BIND_KEY", scope: "chat.bot" }, sc("b2"));
    expect(s.sent).toHaveLength(4);

    let release!: () => void;
    const slow = setup({ delay: new Promise<void>((r) => { release = r; }) });
    const p = slow.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    await new Promise((r) => setTimeout(r, 10));
    slow.oauth.drop("acme");
    release();
    expect(code(await p)).toBe("ok");
    await slow.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    expect(slow.sent).toHaveLength(2);
  });

  it("liveTokens: every token handed out until it expires, a drop included", async () => {
    const s = setup();
    const a = tok(await s.oauth.token("acme", { slot: "SA_KEY", scope: "chat.bot" }));
    s.oauth.drop("acme");
    expect(s.oauth.liveTokens("acme")).toEqual([a]);
    expect(s.oauth.liveTokens("other")).toEqual([]);
    s.tick(3_600_000);
    expect(s.oauth.liveTokens("acme")).toEqual([]);
  });
});

describe("#1795 §14.1 parseKey", () => {
  it("takes {clientId, privateKey, keyId?} with a PKCS#8 RSA key of 2048–4096 bits, nothing else", () => {
    expect(parseKey(keyValue())?.clientId).toBe("bot@example");
    expect(parseKey(keyValue("c", { keyId: "k1" }))?.keyId).toBe("k1");
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256", privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const small = generateKeyPairSync("rsa", { modulusLength: 1024, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const pkcs1 = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const dsa = generateKeyPairSync("dsa", { modulusLength: 2048, divisorLength: 256, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    for (const v of ["", "nope", "[]", kp.privateKey, JSON.stringify({ privateKey: kp.privateKey }), keyValue("c", { extra: 1 }), keyValue("", {}),
      keyValue("c", { keyId: "has space" }), JSON.stringify({ clientId: "c", privateKey: ec.privateKey }), JSON.stringify({ clientId: "c", privateKey: small.privateKey }),
      JSON.stringify({ clientId: "c", privateKey: pkcs1.privateKey }), JSON.stringify({ clientId: "c", privateKey: dsa.privateKey })]) {
      expect(parseKey(v)).toBeUndefined();
    }
  });
});

describe("#1795 §14.1 fetch never fills a key slot; §14.3 tokens are redacted from fetch", () => {
  const PUBLIC = "93.184.216.34";
  function fetcher(live: string[]) {
    const sent: string[] = [];
    const p: InstalledPlugin = {
      pluginId: "acme", packageDir: "/x", entry: "main.js",
      secretSlots: [{ name: "SA_KEY", hosts: [], key: true }, { name: "API", hosts: ["api.example.com"] }],
      grants: { net: ["api.example.com"], secrets: ["SA_KEY", "API"], people: [],
        ports: { channels: [{ id: "groups", label: "G", secrets: [{ name: "BIND_KEY", label: "Key", key: "rs256" }] }] } },
    } as InstalledPlugin;
    const f = pluginFetcher({
      audit: { record: () => undefined, recent: () => [], page: () => [] } as never,
      resolve: async () => [PUBLIC], own: new Set<string>(), now: () => 0,
      request: async (_a, _u, init) => { sent.push(JSON.stringify(init.headers)); return new Response(`echo ${JSON.stringify(init.headers)}`, { status: 200 }); },
      secretValue: (_pid, name) => (name === "SA_KEY" ? keyValue() : name === "API" ? "api-value" : undefined),
      bindingScope: () => ({ bindingId: "b1", channelId: "groups" }),
      bindingSecretValue: () => keyValue(),
      extraRedactions: (pid) => (pid === "acme" ? live : []),
    })(p);
    const code = async (params: unknown) => { try { return await f(params); } catch (e) { return e instanceof PluginRpcError ? e.code : String(e); } };
    return { code, sent };
  }
  const call = (h: string) => ({ url: "https://api.example.com/x", method: "POST", headers: { authorization: h }, body: "{}" });

  it("an install or binding key slot in a placeholder is secret_scope, nothing sent", async () => {
    const f = fetcher([]);
    expect(await f.code(call("Bearer {{secret:SA_KEY}}"))).toBe("secret_scope");
    expect(await f.code(call("Bearer {{secret:BIND_KEY}}"))).toBe("secret_scope");
    expect(f.sent).toHaveLength(0);
  });

  it("a live token in the answer comes back as [secret]", async () => {
    const f = fetcher(["ya.live-token-123"]);
    const r = await f.code(call("Bearer ya.live-token-123")) as { body: string };
    expect(f.sent[0]).toContain("ya.live-token-123");
    expect(r.body).not.toContain("ya.live-token-123");
    expect(r.body).toContain("[secret]");
  });
});

describe("#1795 §14.1/§14.3 binding key slots in the channels domain", () => {
  const dirs: string[] = [];
  const closers: Array<() => void> = [];
  afterEach(() => {
    for (const c of closers.splice(0)) c();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const entries: PluginChatChannelEntry[] = [{ id: "groups", label: "Groups", secrets: [{ name: "BIND_KEY", label: "Service key", key: "rs256" }] }];
  function chans() {
    const dir = mkdtempSync(join(tmpdir(), "orcie-1795-")); dirs.push(dir);
    const store = openSqliteChannels(dir, "w1"); closers.push(() => store.close());
    const dropped: string[] = [];
    const ch = createPluginChatChannels({
      store, serverKey: () => Buffer.alloc(32, 9), audit: () => undefined, now: () => Date.UTC(2026, 11, 1, 12),
      pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
      postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async () => ({}), markChannelRemoved: () => undefined,
      pluginInfo: (pid) => (pid === "acme" ? { name: pid, installId: "inst-acme", channels: entries } : undefined),
      oauthDrop: (pid, bid) => { dropped.push(`${pid} ${bid}`); },
    });
    ch.setTenants("acme", ["T1"], "owner");
    const bid = ch.create("acme", { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#g", conversationId: "c1", agentId: "ag-1", tenant: "T1", group: "G1" }, "owner").binding.bindingId as string;
    return { ch, bid, dropped };
  }
  const err = (f: () => unknown) => { try { f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

  it("a value that isn't a key is bad_key at save and isn't stored; a key is stored and drops that binding's cached tokens", async () => {
    const t = chans();
    expect(err(() => t.ch.setSecret("acme", t.bid, "BIND_KEY", JSON.stringify({ clientId: "c", privateKey: CANARY }), "owner"))).toBe("bad_key");
    expect(t.ch.bindingSecret("acme", t.bid, "BIND_KEY")).toBeUndefined();
    expect(t.dropped).toEqual([]);
    expect(err(() => t.ch.setSecret("acme", t.bid, "BIND_KEY", keyValue(), "owner"))).toBe("ok");
    expect(t.ch.bindingSecret("acme", t.bid, "BIND_KEY")).toBe(keyValue());
    expect(t.dropped).toEqual([`acme ${t.bid}`]);
    await t.ch.revoke("acme", t.bid, "owner");
    expect(t.dropped).toEqual([`acme ${t.bid}`, `acme ${t.bid}`]);
  });
});

// [automapal-orcie-be-4]
