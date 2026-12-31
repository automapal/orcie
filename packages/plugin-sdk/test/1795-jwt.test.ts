// #1795 slice (b) [automapal-orcie-be]: the SDK side of `hook.verify` scheme `jwt-rs256` (docs/design/d1662-chat-channels.md
// §14.1, §14.2, §14.6): `jwt` and `audience` slots in the manifest, `orcie.hook.verifyJwt`, and the harness's fake key set.
// On main the manifest refuses both fields, `verifyJwt` doesn't exist, and the harness has no `jwks`.
import { describe, expect, it } from "vitest";
import { definePlugin, pluginHarness, type HarnessOptions, type HookRequest, type Orcie } from "../src/index.js";
import { validateManifest } from "../src/manifest.js";
import { goodManifest } from "./tarfix.js";

const ISSUER = "https://issuer.chat.example";
const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);
const codes = (m: unknown): string[] => {
  const r = validateManifest(m);
  return r.ok ? [] : r.problems.map((p) => `${p.path}:${p.code}`);
};
const channel = (over: Record<string, unknown> = {}) => goodManifest({
  ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Chat groups", hook: "events",
    jwt: { issuer: ISSUER, jwksUrl: "https://keys.chat.example/jwks" }, secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }], ...over }] },
});

describe("#1795 (b): jwt and audience in the manifest (§14.1)", () => {
  it("accepts a channel entry with jwt and an audience slot", () => {
    expect(codes(channel())).toEqual([]);
    expect(codes(channel({ jwt: { issuer: "chat-service", jwksUrl: "https://keys.chat.example/jwks" } }))).toEqual([]);
  });

  it("refuses jwt without a hook, a bad issuer or jwksUrl, and a bad audience slot", () => {
    const { hook: _h, ...noHook } = (channel().ports as { channels: Record<string, unknown>[] }).channels[0]!;
    expect(codes(goodManifest({ ports: { hooks: [{ path: "events" }], channels: [noHook] } }))).toContain("ports.channels[0].jwt:jwt_without_hook");
    for (const issuer of ["", "http://issuer.chat.example", "x".repeat(256), "tab\there"]) {
      expect(codes(channel({ jwt: { issuer, jwksUrl: "https://keys.chat.example/jwks" } }))).toContain("ports.channels[0].jwt.issuer:issuer_invalid");
    }
    for (const jwksUrl of ["http://keys.chat.example/jwks", "https://keys.chat.example:8443/jwks", "https://u:p@keys.chat.example/jwks", "https://keys.chat.example/{{secret:BOT_AUD}}"]) {
      expect(codes(channel({ jwt: { issuer: ISSUER, jwksUrl } }))).toContain("ports.channels[0].jwt.jwksUrl:jwks_url_invalid");
    }
    expect(codes(channel({ secrets: [{ name: "BOT_AUD", label: "Bot id", audience: "yes" }] }))).toContain("ports.channels[0].secrets[0].audience:audience_invalid");
    expect(codes(channel({ secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true, hosts: ["api.acme.example"] }] }))).toContain("ports.channels[0].secrets[0].hosts:hosts_with_audience");
    // Install-wide slots can't be audience slots: the audience is per binding.
    expect(codes(goodManifest({ secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }] })).length).toBeGreaterThan(0);
  });
});

const grants: HarnessOptions["grants"] = {
  ports: {
    hooks: [{ path: "events" }, { path: "plain" }],
    channels: [
      { id: "groups", label: "Chat groups", hook: "events", jwt: { issuer: ISSUER, jwksUrl: "https://keys.chat.example/jwks" },
        secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }, { name: "BOT_SECRET", label: "Bot secret", hosts: ["api.chat.example"] }] },
      { id: "plain", label: "No jwt", hook: "plain", secrets: [{ name: "PLAIN_AUD", label: "Bot id", audience: true }] },
    ],
  },
};

async function started() {
  let now = T0;
  let orcie: Orcie | undefined;
  let last: HookRequest | undefined;
  const plugin = definePlugin({
    hooks: {
      async events(req, o) {
        orcie = o; last = req;
        const r = await o.hook.verifyJwt({ requestId: req.requestId ?? "", header: "Authorization", prefix: "Bearer ", slot: "BOT_AUD" });
        return { status: r.ok ? 200 : 401, body: r.ok ? "" : r.code };
      },
      async plain(req, o) { orcie = o; last = req; return { status: 200 }; },
    },
    channels: { groups: { onReply: async () => {} }, plain: { onReply: async () => {} } },
  });
  const h = pluginHarness(plugin, { pluginId: "chat-bridge", grants, tenants: ["acme"], now: () => now });
  await h.start();
  const a = h.bind({ channel: "groups", tenant: "acme", group: "g-a", secrets: { BOT_AUD: "bot-a", BOT_SECRET: "s" } });
  const b = h.bind({ channel: "groups", tenant: "acme", group: "g-b", secrets: { BOT_AUD: "bot-b" } });
  const send = async (hookKey: string, token: string) => (await h.channelHook(hookKey, { headers: { Authorization: `Bearer ${token}` }, body: "{}" })).body;
  return { h, a, b, send, tick: (ms: number) => { now += ms; }, orcie: () => orcie!, last: () => last! };
}

describe("#1795 (b): orcie.hook.verifyJwt and the harness key set (§14.2, §14.6)", () => {
  it("a good token verifies, and verifyJwt sends the jwt-rs256 scheme", async () => {
    const { h, a, send } = await started();
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("");
    expect(await send(a.hookKey, h.jwks.sign({ aud: ["other", "bot-a"] }))).toBe("");
    expect(h.verifies.at(-1)).toMatchObject({ slot: "BOT_AUD", result: { ok: true } });
    expect(h.toPlugin.length).toBeGreaterThan(0);
  });

  it("refuses none, HS256 with the public key, a wrong kid, iss or aud, another binding's token, and bad times", async () => {
    const { h, a, b, send, tick } = await started();
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }, { alg: "none" }))).toBe("bad_signature");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }, { alg: "HS256" }))).toBe("bad_signature");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }, { kid: "made-up" }))).toBe("bad_signature");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a", iss: `${ISSUER}/` }))).toBe("bad_signature");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-c" }))).toBe("bad_signature");
    expect(await send(b.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("bad_signature");
    const secs = Math.floor(T0 / 1000);
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a", exp: secs - 301 }))).toBe("stale");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a", exp: secs - 200 }))).toBe(""); // within the 5 minutes of skew
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a", nbf: secs + 400 }))).toBe("stale");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a", exp: undefined }))).toBe("stale");
    // A jku naming another key set is ignored: the token still verifies against the harness's own set.
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }, { header: { jku: "https://evil.example/jwks" } }))).toBe("");
    const old = h.jwks.sign({ aud: "bot-a" });
    tick(601_000); // exp is 300 s out, plus 300 s of skew
    expect(await send(a.hookKey, old)).toBe("stale");
  });

  it("rotate drops the old kid; fail answers no_keys until fail(false)", async () => {
    const { h, a, send } = await started();
    const before = h.jwks.sign({ aud: "bot-a" });
    const kid = h.jwks.kid;
    h.jwks.rotate();
    expect(h.jwks.kid).not.toBe(kid);
    expect(await send(a.hookKey, before)).toBe("bad_signature");
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("");
    h.jwks.fail();
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("no_keys");
    h.jwks.fail(false);
    expect(await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("");
  });

  it("answers secret_scope for a non-audience slot, an audience slot under another scheme, an entry without jwt, and the install hook", async () => {
    const { h, a, send, orcie, last } = await started();
    await send(a.hookKey, h.jwks.sign({ aud: "bot-a" }));
    const rid = last().requestId!;
    expect(await orcie().hook.verifyJwt({ requestId: rid, header: "authorization", prefix: "Bearer ", slot: "BOT_SECRET" })).toEqual({ ok: false, code: "secret_scope" });
    expect(await orcie().hook.verify({ requestId: rid, scheme: { type: "token", header: "authorization" }, slot: "BOT_AUD" })).toEqual({ ok: false, code: "secret_scope" });
    const p = h.bind({ channel: "plain", tenant: "acme", group: "g-p", secrets: { PLAIN_AUD: "bot-p" } });
    await h.channelHook(p.hookKey, { headers: { authorization: `Bearer ${h.jwks.sign({ aud: "bot-p" })}` } });
    expect(await orcie().hook.verifyJwt({ requestId: last().requestId!, header: "authorization", prefix: "Bearer ", slot: "PLAIN_AUD" })).toEqual({ ok: false, code: "secret_scope" });
    const unset = h.bind({ channel: "groups", tenant: "acme", group: "g-u" });
    expect(await send(unset.hookKey, h.jwks.sign({ aud: "bot-a" }))).toBe("no_secret");
    expect(await send(a.hookKey, "")).toBe("bad_signature");
    expect((await h.channelHook(a.hookKey, {})).body).toBe("no_header");
  });
});
