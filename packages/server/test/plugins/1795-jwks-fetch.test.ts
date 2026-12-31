// #1795 slice (b) [automapal-orcie-be]: core's GET of a manifest's `jwksUrl` (d1662 §14.2) under the plugin-host.md §5 guard, a
// plugin `fetch` naming an audience slot (§14.6), and an update that adds or changes `jwt` held for the owner (§14.1).
// On main there is no jwks fetch, an audience slot falls through to unknown_secret, and `jwt` is not a grant.
import { describe, expect, it } from "vitest";
import { PLUGIN_CHAT_CHANNEL_LIMITS, type PluginChatChannelEntry, type PluginGrants } from "@orcie/contract";
import { createJwksFetch, type JwksFetchOptions } from "../../src/adapters/plugin-jwks-fetch.js";
import { pluginFetcher } from "../../src/adapters/plugin-fetch.js";
import { createJwksCache } from "../../src/domain/plugin-jwks.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import { PluginRpcError } from "../../src/domain/plugin-rpc.js";
import { grantsBeyond, grantsWithin } from "../../src/domain/plugins.js";
import type { AuditEvent, AuditLog } from "../../src/ports.js";

const PUBLIC = "93.184.216.34";
const URL_ = "https://keys.chat.example/jwks";
const none = new Set<string>();
type Sent = { ip: string; port: number; https: boolean; host: string; url: string; method?: string; headers: Record<string, string> };

function make(o: Partial<JwksFetchOptions> & { reply?: () => Response | Promise<Response>; ips?: string[] } = {}) {
  const sent: Sent[] = [];
  const f = createJwksFetch({
    resolve: async () => o.ips ?? [PUBLIC], own: none,
    request: async (a, u, init) => {
      sent.push({ ...a, url: u.href, ...(init.method ? { method: init.method } : {}), headers: { ...(init.headers as Record<string, string> ?? {}) } });
      return (o.reply ?? (() => new Response('{"keys":[]}', { status: 200, headers: { "cache-control": "max-age=600" } })))();
    },
    ...o,
  });
  return { f, sent };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return String((e as { code?: unknown }).code); } };

describe("#1795 (b): the jwksUrl GET (plugin-host.md §5 guard)", () => {
  it("one GET pinned to the checked address on 443, no plugin header, the body and Cache-Control handed back", async () => {
    const { f, sent } = make();
    const r = await f(URL_);
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe('{"keys":[]}');
    expect(r.cacheControl).toBe("max-age=600");
    expect(sent).toEqual([{ ip: PUBLIC, port: 443, https: true, host: "keys.chat.example", url: URL_, method: "GET", headers: { accept: "application/json" } }]);
  });

  it("refuses a private, loopback or own address, and any answer that is one; nothing is sent", async () => {
    for (const ips of [["10.0.0.5"], ["127.0.0.1"], ["169.254.169.254"], ["::1"], [PUBLIC, "192.168.1.2"], []]) {
      const { f, sent } = make({ ips });
      expect(await code(f(URL_))).toBe(ips.length ? "private_address" : "unreachable");
      expect(sent).toEqual([]);
    }
    const own = make({ ips: [PUBLIC], own: new Set([PUBLIC]) });
    expect(await code(own.f(URL_))).toBe("private_address");
  });

  it("refuses http, another port, userinfo and an IP literal before any lookup", async () => {
    let looked = 0;
    for (const [u, c] of [["http://keys.chat.example/jwks", "not_https"], ["https://keys.chat.example:8443/jwks", "bad_port"],
      ["https://u:p@keys.chat.example/jwks", "userinfo"], [`https://${PUBLIC}/jwks`, "bad_url"], ["https://[::1]/jwks", "bad_url"], ["nope", "bad_url"]] as const) {
      const { f, sent } = make({ resolve: async () => { looked++; return [PUBLIC]; } });
      expect(await code(f(u))).toBe(c);
      expect(sent).toEqual([]);
    }
    expect(looked).toBe(0);
  });

  it("never follows a redirect, caps the body at 64 KB, and times out a stalled lookup or body", async () => {
    expect(await code(make({ reply: () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }) }).f(URL_))).toBe("redirect");
    expect(await code(make({ reply: () => new Response("x".repeat(PLUGIN_CHAT_CHANNEL_LIMITS.jwksBytes + 1)) }).f(URL_))).toBe("too_large");
    expect((await make({ reply: () => new Response("x".repeat(PLUGIN_CHAT_CHANNEL_LIMITS.jwksBytes)) }).f(URL_)).body.length).toBe(PLUGIN_CHAT_CHANNEL_LIMITS.jwksBytes);
    expect(await code(make({ timeoutMs: 30, resolve: () => new Promise(() => undefined) }).f(URL_))).toBe("timeout");
    const stalled = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("{")); } }));
    expect(await code(make({ timeoutMs: 30, reply: stalled }).f(URL_))).toBe("timeout");
    expect(await code(make({ request: async () => { throw new Error("refused"); } }).f(URL_))).toBe("unreachable");
  });

  it("through the cache: a private-address jwksUrl answers no_keys and audits plugin.keys … failed private_address", async () => {
    const audit: string[] = [];
    const { f, sent } = make({ ips: ["10.1.2.3"] });
    const cache = createJwksCache({ fetch: f, now: () => 0, audit: (k, d) => { audit.push(`${k} ${d}`); } });
    const tok = `${Buffer.from('{"alg":"RS256","kid":"k1"}').toString("base64url")}.${Buffer.from("{}").toString("base64url")}.AA`;
    expect(await cache.verify({ installId: "i", pluginId: "chat", jwt: { issuer: "https://issuer.chat.example", jwksUrl: URL_ }, audience: "bot-a", header: tok })).toBe("no_keys");
    expect(audit).toEqual(["plugin.keys chat keys.chat.example failed private_address"]);
    expect(sent).toEqual([]);
  });
});

describe("#1795 (b): a plugin fetch can't send an audience slot (§14.6)", () => {
  const entry = { id: "groups", label: "Groups", hook: "events", jwt: { issuer: "https://issuer.chat.example", jwksUrl: URL_ },
    secrets: [{ name: "BOT_AUD", label: "Bot id", audience: true }, { name: "BOT_SECRET", label: "Bot secret", hosts: ["api.chat.example"] }] } as unknown as PluginChatChannelEntry;
  const p: InstalledPlugin = {
    pluginId: "chat", packageDir: "/x", entry: "main.js",
    grants: { net: ["api.chat.example"], secrets: [], people: [], ports: { channels: [entry] } } as unknown as InstalledPlugin["grants"],
  };
  function fetcher() {
    const sent: string[] = [];
    const lines: string[] = [];
    const audit: AuditLog = { record: (e: AuditEvent) => { lines.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] };
    const f = pluginFetcher({
      resolve: async () => [PUBLIC], audit, own: none, now: () => 0, secretValue: () => undefined,
      request: async (_a, u) => { sent.push(u.href); return new Response("ok"); },
      bindingScope: () => ({ bindingId: "b1", channelId: "groups" }),
      bindingSecretValue: (_pid, _bid, name) => (name === "BOT_AUD" ? "bot-a" : name === "BOT_SECRET" ? "s3cret" : undefined),
    })(p);
    return { f, sent, lines };
  }

  it("answers secret_scope for {{secret:BOT_AUD}} in a header or the body, audited, and sends nothing", async () => {
    const s = fetcher();
    await expect(s.f({ url: "https://api.chat.example/x", headers: { "x-bot": "{{secret:BOT_AUD}}" } })).rejects.toEqual(new PluginRpcError("secret_scope"));
    await expect(s.f({ url: "https://api.chat.example/x", method: "POST", body: "{{secret:BOT_AUD}}" })).rejects.toEqual(new PluginRpcError("secret_scope"));
    expect(s.sent).toEqual([]);
    expect(s.lines).toEqual(["plugin.refused chat secret_scope", "plugin.refused chat secret_scope"]);
    // The binding's ordinary slot still fills.
    expect(await s.f({ url: "https://api.chat.example/x", headers: { authorization: "{{secret:BOT_SECRET}}" } })).toMatchObject({ status: 200 });
  });
});

describe("#1795 (b): jwt is a grant (§14.1)", () => {
  const aud = { name: "BOT_AUD", label: "Bot id", audience: true };
  const base = { id: "groups", label: "Groups", hook: "events" };
  const jwt = { issuer: "https://issuer.chat.example", jwksUrl: URL_ };
  const g = (e: object): PluginGrants => ({ ports: { hooks: [{ path: "events" }], channels: [e as PluginChatChannelEntry] }, net: [], secrets: [], people: [] });

  it("the same jwt stays within; adding jwt, another issuer or another jwksUrl is held and listed as new", () => {
    const cur = g({ ...base, jwt, secrets: [aud] });
    expect(grantsWithin(g({ ...base, jwt, secrets: [aud] }), cur)).toBe(true);
    expect(grantsBeyond(g({ ...base, jwt, secrets: [aud] }), cur).ports.channels ?? []).toEqual([]);
    for (const next of [{ ...jwt, issuer: "https://other.example" }, { ...jwt, jwksUrl: "https://keys.other.example/jwks" }]) {
      expect(grantsWithin(g({ ...base, jwt: next, secrets: [aud] }), cur)).toBe(false);
      expect(grantsBeyond(g({ ...base, jwt: next, secrets: [aud] }), cur).ports.channels).toEqual([{ id: "groups", label: "Groups", jwt: next }]);
    }
    expect(grantsWithin(g({ ...base, jwt, secrets: [aud] }), g({ ...base }))).toBe(false);
    // A slot that turns into an audience slot is new too.
    expect(grantsWithin(g({ ...base, jwt, secrets: [aud] }), g({ ...base, jwt, secrets: [{ name: "BOT_AUD", label: "Bot id", hosts: ["api.chat.example"] }] }))).toBe(false);
  });
});
