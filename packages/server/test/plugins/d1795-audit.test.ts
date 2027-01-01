// #1795 acceptance audit [automapal-orcie-frontend]: one test per point of issue 1795 (core `hook.verify` scheme `jwt-rs256` and the
// host call `oauth.token`, with the d1662 §14 addendum and SDK slices), on main as it stands. A point main meets is a plain test; a
// gap is `it.fails` with its reason in the title. Drivers are the units core wires in: the JWKS cache (plugin-jwks.ts) with a fake
// key-set fetch, and plugin-oauth.ts with the SDK's fakeTokenEndpoint behind a fake pinned request. RSA keys are made at run time.
import { generateKeyPairSync, createPublicKey, sign as rsaSign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLUGIN_CHAT_CHANNEL_LIMITS as L, PLUGIN_HOOK_VERIFY_CODES, PLUGIN_HOOK_VERIFY_SCHEMES, PLUGIN_OAUTH_LIMITS } from "@orcie/contract";
import { fakeTokenEndpoint, validateManifest } from "@orcie/plugin-sdk";
import { createJwksCache, type JwksFetch, type JwtCheck } from "../../src/domain/plugin-jwks.js";
import { JWKS_FETCH_TIMEOUT_MS } from "../../src/adapters/plugin-jwks-fetch.js";
import { createPluginOAuth, type PluginOAuthOptions } from "../../src/adapters/plugin-oauth.js";
import { grantsWithin, requestedGrants } from "../../src/domain/plugins.js";
import type { AuditEvent } from "../../src/ports.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const ISSUER = "https://issuer.chat.example";
const JWKS = "https://keys.chat.example/jwks";
const TOKEN_URL = "https://login.example.com/oauth2/token";
const MIN = 60_000, HOUR = 60 * MIN;

const manifest = (over: Record<string, unknown> = {}, jwt: Record<string, unknown> = { issuer: ISSUER, jwksUrl: JWKS }) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Chat groups", hook: "events", jwt,
    secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }] }] },
  net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }], ...over,
});
const codes = (m: unknown): string[] => { const r = validateManifest(m); return r.ok ? [] : r.problems.map((p) => p.code); };

// ---- jwt-rs256: a fake key set and a signer.
const b64u = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function jwks() {
  let t = Date.UTC(2026, 11, 30, 12);
  let kp = generateKeyPairSync("rsa", { modulusLength: 2048 }), kid = "k1", down = false, maxAge: string | undefined;
  const fetches: string[] = [], audit: string[] = [];
  const fetch: JwksFetch = async (url) => {
    fetches.push(url);
    if (down) throw Object.assign(new Error("x"), { code: "unreachable" });
    const jwk = { ...createPublicKey(kp.privateKey).export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
    return { status: 200, body: Buffer.from(JSON.stringify({ keys: [jwk] })), ...(maxAge ? { cacheControl: maxAge } : {}) };
  };
  const cache = createJwksCache({ fetch, now: () => t, audit: (k, d) => { audit.push(`${k} ${d}`); } });
  const sign = (claims: Record<string, unknown> = {}, head: Record<string, unknown> = {}, key: KeyObject = kp.privateKey) => {
    const s = Math.floor(t / 1000);
    const h = b64u({ alg: "RS256", kid, typ: "JWT", ...head }), c = b64u({ iss: ISSUER, aud: "bot-a", iat: s, exp: s + 300, ...claims });
    return `${h}.${c}.${rsaSign("RSA-SHA256", Buffer.from(`${h}.${c}`), key).toString("base64url")}`;
  };
  const check = (jwt: string | undefined, audience = "bot-a"): Promise<string | undefined> =>
    cache.verify({ installId: "i1", pluginId: "acme", jwt: { issuer: ISSUER, jwksUrl: JWKS }, audience, header: jwt === undefined ? undefined : `Bearer ${jwt}`, prefix: "Bearer " } satisfies JwtCheck);
  return {
    cache, fetches, audit, sign, check, tick: (ms: number) => { t += ms; },
    rotate: () => { kp = generateKeyPairSync("rsa", { modulusLength: 2048 }); kid = `k${fetches.length + 2}`; },
    fail: (on = true) => { down = on; }, cc: (v: string) => { maxAge = v; },
  };
}

// ---- oauth.token: the SDK's fake endpoint behind a fake pinned request (the 1795-oauth-token.test.ts setup).
const kp = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const KEY_CANARY = "kid-canary-d1795";
function oauth() {
  let t = 1_000_000;
  const audit: string[] = [], sent: string[] = [];
  const ep = fakeTokenEndpoint({ publicKey: kp.publicKey, tokenUrl: TOKEN_URL, scopes: ["chat.bot", "chat.read"], clientId: "bot@example", now: () => t });
  const request: NonNullable<PluginOAuthOptions["request"]> = async (_a, u, init) => {
    sent.push(`${u.href} ${String(init.body)}`);
    const r = ep.handle(String(init.body));
    return new Response(r.body, { status: r.status });
  };
  const o = createPluginOAuth({
    audit: { record: (e: AuditEvent) => { audit.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] } as never,
    resolve: async () => ["93.184.216.34"], own: new Set<string>(), request, now: () => t,
    plugin: (pid) => (pid === "acme" ? { oauth: { tokenUrl: TOKEN_URL, scopes: ["chat.bot", "chat.read"] }, installKeys: ["SA_KEY"], channelKeys: {} } : undefined),
    secretValue: (pid, name) => (pid === "acme" && name === "SA_KEY" ? JSON.stringify({ clientId: "bot@example", privateKey: kp.privateKey, keyId: KEY_CANARY }) : undefined),
    bindingSecretValue: () => undefined,
  });
  return { o, audit, sent, ep, tick: (ms: number) => { t += ms; }, now: () => t };
}
const code = (r: unknown) => (r as { error?: { code: string } }).error?.code ?? "ok";

describe("#1795 acceptance audit", () => {
  it("1. jwt-rs256 issuer and jwksUrl come from the manifest (https only) and are approved with it, never from the call", () => {
    expect(PLUGIN_HOOK_VERIFY_SCHEMES).toContain("jwt-rs256");
    expect(codes(manifest())).toEqual([]);
    expect(codes(manifest({}, { issuer: ISSUER, jwksUrl: "http://keys.chat.example/jwks" }))).toContain("jwks_url_invalid");
    // The call's scheme takes only type, header and prefix; the cache reads issuer and jwksUrl from the approved entry.
    const chan = read("packages/server/src/domain/plugin-chat-channels.ts");
    expect(chan).toMatch(/v\.type === "jwt-rs256"[\s\S]{0,200}\["type", "header", "prefix"\]/);
    // A changed jwksUrl is a wider grant, so the update waits for the owner.
    const a = validateManifest(manifest()), b = validateManifest(manifest({}, { issuer: ISSUER, jwksUrl: "https://evil.example/jwks" }));
    if (!a.ok || !b.ok) throw new Error("manifest");
    expect(grantsWithin(requestedGrants(a.manifest), requestedGrants(a.manifest))).toBe(true);
    expect(grantsWithin(requestedGrants(b.manifest), requestedGrants(a.manifest))).toBe(false);
  });

  // Met (Q109) [automapal-orcie-fe-2]: PR 1912 built the §14.4 lines in PluginApproveForm.tsx, the card PluginInstall.tsx renders,
  // so the audit reads that file. It shows the issuer and the jwksUrl host on a channel entry, and the tokenUrl host and scopes.
  it("2. the install card shows the jwt issuer and jwksUrl host, and the oauth tokenUrl host and scopes, in en and zh-CN (d1662 §14.4)", () => {
    expect(read("apps/web/src/PluginInstall.tsx")).toMatch(/<PluginApproveForm\b/);
    const card = read("apps/web/src/PluginApproveForm.tsx");
    expect(card).toMatch(/tr\("plugins\.grant\.channelJwt"\), \{[^}]*issuer: code\(e\.jwt\.issuer\)[^}]*new URL\(e\.jwt\.jwksUrl\)\.host/);
    expect(card).toMatch(/tr\("plugins\.grant\.oauth"\), \{\s*host: code\(new URL\(m\.oauth\.tokenUrl\)\.host\), scopes: m\.oauth\.scopes\.map/);
    for (const lang of ["en", "zh-CN"]) {
      const cat = JSON.parse(read(`apps/web/src/i18n/${lang}.json`)) as Record<string, string>;
      expect([cat["plugins.grant.channelJwt"], lang]).toEqual([expect.stringMatching(/\{label\}[\s\S]*\{issuer\}[\s\S]*\{host\}/), lang]);
      expect([cat["plugins.grant.oauth"], lang]).toEqual([expect.stringMatching(/\{host\}[\s\S]*\{scopes\}/), lang]);
    }
  });

  it("3. the expected aud is the binding's own value: a token for one bot doesn't verify for another binding", async () => {
    const j = jwks();
    const tok = j.sign({ aud: "bot-a" });
    expect(await j.check(tok, "bot-a")).toBeUndefined();
    expect(await j.check(tok, "bot-b")).toBe("bad_signature");
    expect(await j.check(j.sign({ aud: ["x", "bot-b"] }), "bot-b")).toBeUndefined();
  });

  it("4. RS256 only, kid from the cached JWKS (Cache-Control ≤ 24 h, one refetch on unknown kid, 10 s timeout), 5 min skew → stale, iss/aud → bad_signature, no_keys", async () => {
    const j = jwks();
    expect(await j.check(undefined)).toBe("no_header");
    expect(await j.check(j.sign())).toBeUndefined();
    const [h, c] = j.sign().split(".");
    const none = `${b64u({ alg: "none", kid: "k1" })}.${c}.`, hs = `${b64u({ alg: "HS256", kid: "k1" })}.${c}.${"A".repeat(43)}`;
    expect(await j.check(none)).toBe("bad_signature");
    expect(await j.check(hs)).toBe("bad_signature");
    expect(await j.check(`${h}.${c}.`)).toBe("bad_signature");
    expect(await j.check(j.sign({ iss: "https://other.example" }))).toBe("bad_signature");
    // exp 4 min ago passes in the skew; 6 min ago is stale; nbf/iat 6 min ahead are stale.
    const s = () => Math.floor(Date.UTC(2026, 11, 30, 12) / 1000);
    expect(await j.check(j.sign({ exp: s() - 240 }))).toBeUndefined();
    expect(await j.check(j.sign({ exp: s() - 360 }))).toBe("stale");
    expect(await j.check(j.sign({ nbf: s() + 360 }))).toBe("stale");
    expect(await j.check(j.sign({ iat: s() + 360 }))).toBe("stale");
    expect(L.jwtSkewMs).toBe(5 * MIN);
    // One fetch so far; an unknown kid refetches once, then not again within the minute.
    expect(j.fetches).toHaveLength(1);
    j.rotate();
    expect(await j.check(j.sign())).toBe("bad_signature"); // the set was fetched under a minute ago: no refetch yet
    expect(j.fetches).toHaveLength(1);
    j.tick(L.jwksRefetchMs + 1);
    expect(await j.check(j.sign())).toBeUndefined();
    expect(j.fetches).toHaveLength(2);
    expect(await j.check(j.sign({}, { kid: "nope" }))).toBe("bad_signature");
    expect(j.fetches).toHaveLength(2);
    // max-age 10 days is capped at 24 h.
    const k = jwks(); k.cc("max-age=864000");
    expect(await k.check(k.sign())).toBeUndefined();
    k.tick(23 * HOUR); expect(await k.check(k.sign())).toBeUndefined(); expect(k.fetches).toHaveLength(1);
    k.tick(2 * HOUR); expect(await k.check(k.sign())).toBeUndefined(); expect(k.fetches).toHaveLength(2);
    expect(L.jwksMaxMs).toBe(24 * HOUR);
    // An unreachable set: no_keys, a new code.
    const d = jwks(); d.fail();
    expect(await d.check(d.sign())).toBe("no_keys");
    expect(PLUGIN_HOOK_VERIFY_CODES).toContain("no_keys");
    expect(d.audit).toContain("plugin.keys acme keys.chat.example failed unreachable");
    expect(JWKS_FETCH_TIMEOUT_MS).toBe(10_000);
    expect(L.jwksTimeoutMs).toBe(10_000);
  });

  it("5. oauth.token signs an RFC 7523 assertion with the slot's key inside core, posts it to the manifest's https tokenUrl and returns {accessToken, expiresAt}", async () => {
    const s = oauth();
    const r = await s.o.token("acme", { slot: "SA_KEY", scope: "chat.bot" });
    expect(code(r)).toBe("ok");
    expect(Object.keys(r).sort()).toEqual(["accessToken", "expiresAt"]);
    expect(s.ep.accepted).toHaveLength(1);
    expect(s.ep.accepted[0]!.claims).toMatchObject({ iss: "bot@example", sub: "bot@example", aud: TOKEN_URL, scope: "chat.bot" });
    expect(s.sent[0]!.startsWith(`${TOKEN_URL} grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=`)).toBe(true);
    expect(JSON.stringify(r)).not.toContain("PRIVATE KEY");
    expect(codes(manifest({ oauth: { tokenUrl: TOKEN_URL, scopes: ["chat.bot"] } }))).toEqual([]);
    expect(codes(manifest({ oauth: { tokenUrl: "http://login.example.com/oauth2/token", scopes: ["chat.bot"] } }))).toContain("token_url_invalid");
    // A new or changed oauth holds an update (approved at install).
    expect(read("packages/server/src/domain/plugins.ts")).toMatch(/JSON\.stringify\(r\.current\.manifest\.oauth \?\? null\) !== JSON\.stringify\(r\.pending\.manifest\.oauth \?\? null\)/);
  });

  it("6. scope from the manifest, cache until 60 s before expiry, 30 a minute per install, audit `plugin.oauth <id> <binding> <slot> <scope> ok|<code>` without the token (d1662 §10 adds the binding field)", async () => {
    const s = oauth();
    expect(code(await s.o.token("acme", { slot: "SA_KEY", scope: "admin" }))).toBe("bad_scope");
    const first = await s.o.token("acme", { slot: "SA_KEY", scope: "chat.bot" }) as { accessToken: string; expiresAt: number };
    expect(await s.o.token("acme", { slot: "SA_KEY", scope: "chat.bot" })).toEqual(first);
    expect(s.ep.accepted).toHaveLength(1);
    s.tick(first.expiresAt - s.now() - PLUGIN_OAUTH_LIMITS.marginMs + 1);
    const again = await s.o.token("acme", { slot: "SA_KEY", scope: "chat.bot" }) as { accessToken: string };
    expect(s.ep.accepted).toHaveLength(2);
    expect(again.accessToken).not.toBe(first.accessToken);
    expect(PLUGIN_OAUTH_LIMITS.marginMs).toBe(MIN);
    expect(s.audit).toContain("plugin.oauth acme - SA_KEY admin bad_scope");
    expect(s.audit).toContain("plugin.oauth acme - SA_KEY chat.bot ok");
    const lines = s.audit.join("\n");
    for (const secret of [first.accessToken, again.accessToken, KEY_CANARY, "PRIVATE KEY"]) expect(lines).not.toContain(secret);
    // The rate: 30 calls a minute, cached answers included.
    const r = oauth();
    for (let i = 0; i < 30; i++) expect(code(await r.o.token("acme", { slot: "SA_KEY", scope: "chat.read" }))).toBe("ok");
    expect(code(await r.o.token("acme", { slot: "SA_KEY", scope: "chat.read" }))).toBe("rate_limited");
    expect(PLUGIN_OAUTH_LIMITS.perMinute).toBe(30);
    r.tick(MIN + 1);
    expect(code(await r.o.token("acme", { slot: "SA_KEY", scope: "chat.read" }))).toBe("ok");
    expect(read("docs/design/d1662-chat-channels.md")).toMatch(/plugin\.oauth/);
  });

  it("7. slices: (a) the d1662 §14 addendum, (b) jwt-rs256 with the SDK verifyJwt and the harness fake JWKS, (c) oauth.token with the SDK helper and the fake token endpoint", () => {
    const doc = read("docs/design/d1662-chat-channels.md");
    expect(doc).toMatch(/^## 14\.[^\n]*#1795/m);
    for (const h of ["### 14.1", "### 14.2", "### 14.3", "### 14.4"]) expect(doc, h).toContain(h);
    const rt = read("packages/plugin-sdk/src/runtime.ts");
    for (const w of ["verifyJwt", "\"oauth.token\"", "bearer("]) expect(rt, w).toContain(w);
    const harness = read("packages/plugin-sdk/src/harness.ts");
    for (const w of ["readonly jwks:", "export function fakeTokenEndpoint", "oauthCalls"]) expect(harness, w).toContain(w);
    for (const f of ["1795-jwt-verify", "1795-jwks-fetch", "1795-oauth-token"]) expect(existsSync(join(ROOT, `packages/server/test/plugins/${f}.test.ts`)), f).toBe(true);
    for (const f of ["1795-jwt", "1795-oauth"]) expect(existsSync(join(ROOT, `packages/plugin-sdk/test/${f}.test.ts`)), f).toBe(true);
  });
});
