// #1795 slice (c) [automapal-orcie-be-4]: the SDK side of `oauth.token` (d1662 addendum §14.1, §14.3, §14.6(c)): the manifest's
// `oauth` block and RS256 key slots, `orcie.oauth.token`/`bearer` through the harness, and the harness's fake token endpoint.
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PluginError, definePlugin, fakeTokenEndpoint, pluginHarness } from "../src/index.js";
import { isTokenUrl, validateManifest } from "../src/manifest.js";
import { goodManifest } from "./tarfix.js";

const codes = (m: unknown): string[] => {
  const r = validateManifest(m);
  return r.ok ? [] : r.problems.map((p) => `${p.path}:${p.code}`);
};
const TOKEN_URL = "https://oauth2.acme.example/token";
const oauth = { tokenUrl: TOKEN_URL, scopes: ["chat.bot"] };
const keySlot = { name: "CHAT_KEY", label: "Service account key", key: "rs256" };
const channel = (secrets: unknown[]) => ({ ports: { notify: [], channels: [{ id: "groups", label: "Chat groups", secrets }] } });

describe("manifest: oauth and key slots", () => {
  it("accepts an oauth block with a top-level key slot and a channel key slot", () => {
    expect(codes(goodManifest({ oauth, secrets: [keySlot] }))).toEqual([]);
    expect(codes(goodManifest({ oauth, ...channel([keySlot]) }))).toEqual([]);
  });

  it("refuses a key slot without oauth, with hosts, with a url, or with another key type", () => {
    expect(codes(goodManifest({ secrets: [keySlot] }))).toContain("secrets[0].key:key_needs_oauth");
    expect(codes(goodManifest(channel([keySlot])))).toContain("ports.channels[0].secrets[0].key:key_needs_oauth");
    expect(codes(goodManifest({ oauth, secrets: [{ ...keySlot, hosts: ["api.acme.example"] }] }))).toContain("secrets[0].hosts:hosts_with_key");
    expect(codes(goodManifest({ oauth, ...channel([{ ...keySlot, hosts: ["api.acme.example"] }]) }))).toContain("ports.channels[0].secrets[0].hosts:hosts_with_key");
    expect(codes(goodManifest({ oauth, secrets: [{ ...keySlot, url: true }] }))).toContain("secrets[0].url:url_with_key");
    expect(codes(goodManifest({ oauth, secrets: [{ ...keySlot, key: "es256" }] }))).toContain("secrets[0].key:key_invalid");
  });

  it.each([
    "http://oauth2.acme.example/token", "https://oauth2.acme.example:8443/token", "https://u:p@oauth2.acme.example/token",
    "https://10.0.0.1/token", "https://localhost/token", "https://oauth2.acme.example/{{secret:X}}", "https://OAUTH2.acme.example/t",
    "https://oauth2.acme.example/t#f", "not a url", 7,
  ])("refuses the tokenUrl %j", (tokenUrl) => {
    expect(isTokenUrl(tokenUrl)).toBe(false);
    expect(codes(goodManifest({ oauth: { ...oauth, tokenUrl } }))).toContain("oauth.tokenUrl:token_url_invalid");
  });

  it("checks the scopes: 1 to 8, unique, printable with no space", () => {
    expect(codes(goodManifest({ oauth: { ...oauth, scopes: [] } }))).toContain("oauth.scopes:required");
    expect(codes(goodManifest({ oauth: { tokenUrl: TOKEN_URL } }))).toContain("oauth.scopes:not_list");
    expect(codes(goodManifest({ oauth: { ...oauth, scopes: Array.from({ length: 9 }, (_, i) => `s${i}`) } }))).toEqual(expect.arrayContaining([expect.stringMatching(/^oauth\.scopes:/)]));
    expect(codes(goodManifest({ oauth: { ...oauth, scopes: ["a b"] } }))).toContain("oauth.scopes[0]:scope_invalid");
    expect(codes(goodManifest({ oauth: { ...oauth, scopes: ["x".repeat(201)] } }))).toContain("oauth.scopes[0]:scope_invalid");
    expect(codes(goodManifest({ oauth: { ...oauth, scopes: ["a", "a"] } }))).toContain("oauth.scopes[1]:duplicate");
    expect(codes(goodManifest({ oauth: { ...oauth, extra: 1 } }))).toContain("oauth.extra:unknown_field");
    expect(codes(goodManifest({ oauth: "x" }))).toContain("oauth:not_object");
  });
});

describe("orcie.oauth through the harness", () => {
  const plugin = () => definePlugin({
    notify: {
      dm: {
        async send(_p, orcie) {
          const r = await orcie.oauth.token({ slot: "CHAT_KEY", scope: "chat.bot" });
          await orcie.log("info", "error" in r ? r.error.code : `${r.accessToken} ${r.expiresAt}`);
          await orcie.log("info", await orcie.oauth.bearer({ slot: "CHAT_KEY", scope: "chat.bot" }));
        },
      },
    },
  });

  it("token returns the answer, bearer the Authorization value; the call is recorded", async () => {
    const h = pluginHarness(plugin(), { pluginId: "p1", oauth: () => ({ accessToken: "tok-1", expiresAt: 5 }) });
    await h.start();
    await h.call("notify.send", { id: "dm", personRef: "pr_1", notice: { title: "", text: "" } });
    expect(h.logs.map((l) => l.text)).toEqual(["tok-1 5", "Bearer tok-1"]);
    expect(h.oauthCalls).toEqual([{ slot: "CHAT_KEY", scope: "chat.bot" }, { slot: "CHAT_KEY", scope: "chat.bot" }]);
  });

  it("bearer throws a PluginError with the code when the host refuses", async () => {
    let caught: unknown;
    const h = pluginHarness(definePlugin({
      notify: { dm: { async send(_p, orcie) { try { await orcie.oauth.bearer({ slot: "CHAT_KEY", scope: "chat.bot" }); } catch (e) { caught = e; } } } },
    }), { pluginId: "p1", oauth: () => ({ error: { code: "token_refused" } }) });
    await h.start();
    await h.call("notify.send", { id: "dm", personRef: "pr_1", notice: { title: "", text: "" } });
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe("token_refused");
  });
});

describe("fakeTokenEndpoint", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const t = 1_800_000_000;
  const jwt = (claims: Record<string, unknown>, key = privateKey): string => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const input = `${enc({ alg: "RS256", typ: "JWT" })}.${enc(claims)}`;
    return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
  };
  const claims = { iss: "bot@acme", sub: "bot@acme", aud: TOKEN_URL, scope: "chat.bot", iat: t, exp: t + 300, jti: randomBytes(16).toString("base64url") };
  const form = (assertion: string) => new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString();
  const ep = () => fakeTokenEndpoint({ publicKey: publicKey.export({ type: "spki", format: "pem" }) as string, tokenUrl: TOKEN_URL, scopes: ["chat.bot"], now: () => t * 1000 });

  it("answers a good assertion with a Bearer token", () => {
    const e = ep();
    const r = e.handle(form(jwt(claims)));
    expect(r.status).toBe(200);
    const b = JSON.parse(r.body) as Record<string, unknown>;
    expect(b).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(e.accepted[0]?.accessToken).toBe(b["access_token"]);
    expect(e.accepted[0]?.claims["scope"]).toBe("chat.bot");
  });

  it("refuses a wrong signature, aud, scope, expiry or grant type", () => {
    const other = createPrivateKey(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }));
    const e = ep();
    expect(e.handle(form(jwt(claims, other))).status).toBe(400);
    expect(e.handle(form(jwt({ ...claims, aud: "https://elsewhere.example/token" }))).status).toBe(400);
    expect(e.handle(form(jwt({ ...claims, scope: "chat.admin" }))).status).toBe(400);
    expect(e.handle(form(jwt({ ...claims, iat: t - 400, exp: t - 100 }))).status).toBe(400);
    expect(e.handle(form(jwt({ ...claims, exp: t + 3600 }))).status).toBe(400);
    expect(e.handle(form(jwt({ ...claims, sub: "else" }))).status).toBe(400);
    expect(e.handle(new URLSearchParams({ grant_type: "client_credentials", assertion: jwt(claims) }).toString()).status).toBe(400);
    expect(e.accepted).toEqual([]);
  });
});
// [automapal-orcie-be-4]
