// #1440 slice 3b: an owner-set URL slot used as the whole `fetch` URL (docs/design/plugin-host.md §2, §5, §6, §10 3b; lead #383,
// #6647, #6662). The slot has `"url": true`, no hosts, and `urlHost`, the host the owner approved; that host is not in `net`. The path
// and query of the URL can be the credential, so they never reach the plugin: not in a refusal, the audit, a reply or a redirect.
// Author: automapal-orcie-be-3.
import { describe, expect, it } from "vitest";
import { createPluginFetch, pluginFetcher, PLUGIN_FETCH_LIMITS, PluginFetchError, type PluginFetchOptions, type PluginFetchRequest } from "../../src/adapters/plugin-fetch.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import { PluginRpcError } from "../../src/domain/plugin-rpc.js";
import type { AuditEvent, AuditLog } from "../../src/ports.js";

const PUBLIC = "93.184.216.34";
const none = new Set<string>();
const PATH = "/services/T0CANARY1/B0CANARY2/c4n4ryW3bh00kS3cr3t";
const HOOK = `https://hooks.example.com${PATH}`;
const BITS = ["T0CANARY1", "B0CANARY2", "c4n4ryW3bh00kS3cr3t", "/services"];

function memAudit(): AuditLog & { lines: string[] } {
  const lines: string[] = [];
  return { lines, record: (e: AuditEvent) => { lines.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] };
}

type Sent = { ip: string; port: number; host: string; url: string; headers: Record<string, string>; body?: string };
function wire(reply: () => Response = () => new Response("ok", { status: 200 })) {
  const sent: Sent[] = [];
  const request: NonNullable<PluginFetchOptions["request"]> = async (a, u, init) => {
    sent.push({ ip: a.ip, port: a.port, host: a.host, url: u.href, headers: { ...(init.headers ?? {}) }, ...(typeof init.body === "string" ? { body: init.body } : {}) });
    return reply();
  };
  return { sent, request };
}

const SLOTS = [
  { name: "WEBHOOK_URL", hosts: [], urlHost: "hooks.example.com" },
  { name: "PENDING_URL", hosts: [] }, // a "url": true slot the owner hasn't approved yet: no urlHost
  { name: "API_KEY", hosts: ["api.example.com"] },
];

function hook(values: Record<string, string>, o: { resolve?: PluginFetchOptions["resolve"]; reply?: () => Response; now?: () => number } = {}) {
  const audit = memAudit();
  const w = wire(o.reply);
  const f = createPluginFetch({
    pluginId: "webhook-notify",
    grants: { net: ["api.example.com"], secrets: SLOTS },
    secretValue: (n) => values[n], resolve: o.resolve ?? (async () => [PUBLIC]), audit, own: none, request: w.request, now: o.now ?? (() => 0),
  });
  return { f, audit, sent: w.sent };
}

/** The refusal's code, and proof that no part of the URL's path is in its message, its name or the audit. */
async function refused(s: ReturnType<typeof hook>, req: PluginFetchRequest): Promise<string> {
  try { await s.f(req); } catch (e) {
    if (!(e instanceof PluginFetchError)) throw e;
    const seen = JSON.stringify([e.message, e.name, String(e), e.stack?.split("\n")[0], s.audit.lines]);
    for (const bit of BITS) expect(seen).not.toContain(bit);
    return e.code;
  }
  return "ok";
}

describe("#1440 3b: the whole-URL {{secret:NAME}} for a url:true slot", () => {
  it("is filled in and sent to the approved host, which is not in net; the audit names only the host", async () => {
    const s = hook({ WEBHOOK_URL: HOOK });
    const r = await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", headers: { "content-type": "application/json" }, body: "{\"text\":\"hi\"}" });
    expect(r.status).toBe(200);
    expect(s.sent).toEqual([{ ip: PUBLIC, port: 443, host: "hooks.example.com", url: HOOK, headers: { "content-type": "application/json" }, body: "{\"text\":\"hi\"}" }]);
    expect(s.audit.lines).toEqual(["plugin.fetch webhook-notify POST hooks.example.com 200 0"]);
  });

  it("the approved host is still not a net grant: a plain URL to it is host_not_granted", async () => {
    const s = hook({ WEBHOOK_URL: HOOK });
    expect(await refused(s, { url: "https://hooks.example.com/x", method: "POST" })).toBe("host_not_granted");
    expect(s.sent).toEqual([]);
  });

  it("a filled-in URL whose host isn't the approved one, or that fails the approval checks, is secret_not_allowed", async () => {
    for (const value of [
      `https://evil.example${PATH}`, `https://hooks.example.com.evil.example${PATH}`, `https://api.example.com${PATH}`, // api is in net: still no
      `https://93.184.216.34${PATH}`, `http://hooks.example.com${PATH}`, `https://hooks.example.com:8443${PATH}`,
      `https://u:p@hooks.example.com${PATH}`, `${HOOK}#frag`, `${HOOK}?k={{secret:API_KEY}}`, `${HOOK}?k=%7B%7Bsecret:API_KEY%7D%7D`,
      `not a url ${PATH}`, `https://hooks.example.com/${"a".repeat(2100)}`,
    ]) {
      const s = hook({ WEBHOOK_URL: value, API_KEY: "k" });
      expect([value.slice(0, 80), await refused(s, { url: "{{secret:WEBHOOK_URL}}", method: "POST" })]).toEqual([value.slice(0, 80), "secret_not_allowed"]);
      expect(s.sent).toEqual([]);
      expect(s.audit.lines).toEqual(["plugin.refused webhook-notify secret_not_allowed"]);
    }
  });

  it("the approved host matches case-insensitively and with :443", async () => {
    const s = hook({ WEBHOOK_URL: `https://HOOKS.Example.com:443${PATH}` });
    expect((await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" })).status).toBe(200);
    expect(s.sent[0]!.host).toBe("hooks.example.com");
  });

  it("a slot not approved yet, a header/body slot, an unset slot or another plugin's name is refused before anything is resolved", async () => {
    let lookups = 0;
    const s = hook({ WEBHOOK_URL: HOOK, PENDING_URL: HOOK, API_KEY: HOOK }, { resolve: async () => { lookups++; return [PUBLIC]; } });
    expect(await refused(s, { url: "{{secret:PENDING_URL}}" })).toBe("secret_not_allowed");
    expect(await refused(s, { url: "{{secret:API_KEY}}" })).toBe("secret_not_allowed");
    expect(await refused(s, { url: "{{secret:OTHER_PLUGINS_HOOK}}" })).toBe("unknown_secret");
    expect(await refused(hook({}), { url: "{{secret:WEBHOOK_URL}}" })).toBe("secret_not_set");
    expect(s.sent).toEqual([]);
    expect(lookups).toBe(0);
  });

  it("anything before or after the placeholder is bad_url, as on main", async () => {
    const s = hook({ WEBHOOK_URL: HOOK });
    for (const url of ["{{secret:WEBHOOK_URL}}/x", " {{secret:WEBHOOK_URL}}", "{{secret:WEBHOOK_URL}} ", "x{{secret:WEBHOOK_URL}}",
      "{{secret:WEBHOOK_URL}}?a=1", "{{secret:WEBHOOK_URL}}{{secret:WEBHOOK_URL}}", "https://hooks.example.com/{{secret:WEBHOOK_URL}}",
      "https://hooks.example.com/%7B%7Bsecret:WEBHOOK_URL%7D%7D"]) {
      expect([url, await refused(s, { url, method: "POST" })]).toEqual([url, "bad_url"]);
    }
    expect(s.sent).toEqual([]);
  });

  it("a URL slot can't be written in a header or the body, even to its own host", async () => {
    const s = hook({ WEBHOOK_URL: HOOK, API_KEY: "k" });
    expect(await refused(s, { url: "https://api.example.com/", headers: { "x-hook": "{{secret:WEBHOOK_URL}}" } })).toBe("secret_not_allowed");
    expect(await refused(s, { url: "https://api.example.com/", method: "POST", body: "{{secret:WEBHOOK_URL}}" })).toBe("secret_not_allowed");
    expect(await refused(s, { url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "again: {{secret:WEBHOOK_URL}}" })).toBe("secret_not_allowed");
    expect(s.sent).toEqual([]);
  });

  it("the approved host still takes the private-address guard on every call", async () => {
    for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1"]) {
      const s = hook({ WEBHOOK_URL: HOOK }, { resolve: async () => [PUBLIC, ip] });
      expect(await refused(s, { url: "{{secret:WEBHOOK_URL}}", method: "POST" })).toBe("private_address");
      expect(s.sent).toEqual([]);
    }
    const self = hook({ WEBHOOK_URL: HOOK });
    const f = createPluginFetch({ pluginId: "webhook-notify", grants: { net: [], secrets: SLOTS }, secretValue: () => HOOK, resolve: async () => [PUBLIC],
      audit: self.audit, own: new Set([PUBLIC]), request: wire().request, now: () => 0 });
    await expect(f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" })).rejects.toEqual(new PluginFetchError("private_address"));
  });

  it("the connection is pinned to the checked address, keeping the approved name", async () => {
    const s = hook({ WEBHOOK_URL: HOOK }, { resolve: async () => ["93.184.216.35", PUBLIC] });
    await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" });
    expect(s.sent.map((x) => [x.ip, x.host, x.port])).toEqual([["93.184.216.35", "hooks.example.com", 443]]);
  });
});

describe("#1440 3b: the URL's path and query never come back to the plugin", () => {
  it("a 3xx loses its Location, absolute or path only, and is not followed", async () => {
    for (const location of [HOOK, PATH, `${PATH}?x=1`, "https://elsewhere.example/next"]) {
      const s = hook({ WEBHOOK_URL: HOOK }, { reply: () => new Response("moved", { status: 302, headers: { location, "x-other": "kept" } }) });
      const r = await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" });
      expect(s.sent).toHaveLength(1);
      expect(r.status).toBe(302);
      expect(r.headers["location"]).toBeUndefined();
      expect(r.headers["x-other"]).toBe("kept");
    }
  });

  it("a non-URL-slot 3xx keeps its Location, as on main", async () => {
    const s = hook({}, { reply: () => new Response("", { status: 301, headers: { location: "https://api.example.com/v2" } }) });
    expect((await s.f({ url: "https://api.example.com/" })).headers["location"]).toBe("https://api.example.com/v2");
  });

  it("the whole URL, its path+query, and its parsed form are redacted from the reply's headers and body", async () => {
    const raw = "https://hooks.example.com/services/T0CANARY1/B0CANARY2/c4n4ryW3bh00kS3cr3t?t=a b";
    const echo = () => new Response(`url=${raw} parsed=${new URL(raw).href} path=${PATH} q=${new URL(raw).pathname}${new URL(raw).search}`,
      { status: 400, headers: { "x-echo": PATH } });
    const s = hook({ WEBHOOK_URL: raw }, { reply: echo });
    const r = await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" });
    for (const bit of BITS) expect(JSON.stringify(r)).not.toContain(bit);
    expect(r.headers["x-echo"]).toBe("[secret]");
    expect(s.audit.lines).toEqual(["plugin.fetch webhook-notify POST hooks.example.com 400 0"]);
  });

  it("a URL slot's path is redacted from replies to other granted hosts too", async () => {
    const s = hook({ WEBHOOK_URL: HOOK }, { reply: () => new Response(`seen ${PATH}`) });
    expect((await s.f({ url: "https://api.example.com/" })).body).toBe("seen [secret]");
  });
});

describe("#1440 3b: the 60/min limit is shared", () => {
  it("URL-slot calls and plain calls count toward the same 60 a minute", async () => {
    const s = hook({ WEBHOOK_URL: HOOK });
    for (let n = 0; n < 30; n++) await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" });
    for (let n = 0; n < PLUGIN_FETCH_LIMITS.perMinute - 30; n++) await s.f({ url: "https://api.example.com/" });
    expect(await refused(s, { url: "{{secret:WEBHOOK_URL}}", method: "POST" })).toBe("rate_limited");
    expect(await refused(s, { url: "https://api.example.com/" })).toBe("rate_limited");
    expect(s.sent).toHaveLength(PLUGIN_FETCH_LIMITS.perMinute);
  });
});

describe("#1440 3b: pluginFetcher hands URL slots through with their approved host", () => {
  const p = (secrets: string[]): InstalledPlugin => ({
    pluginId: "webhook-notify", packageDir: "/x", entry: "main.js",
    grants: { net: [], secrets } as unknown as InstalledPlugin["grants"],
    secretSlots: [{ name: "WEBHOOK_URL", hosts: [], urlHost: "hooks.example.com" }],
  });
  function fetcher(secrets: string[]) {
    const w = wire();
    const f = pluginFetcher({ resolve: async () => [PUBLIC], audit: memAudit(), own: none, request: w.request, now: () => 0, secretValue: () => HOOK })(p(secrets));
    return { f, sent: w.sent };
  }
  it("with net [] the plugin reaches its approved webhook", async () => {
    const s = fetcher(["WEBHOOK_URL"]);
    expect(await s.f({ url: "{{secret:WEBHOOK_URL}}", method: "POST" })).toMatchObject({ status: 200 });
    expect(s.sent.map((x) => x.url)).toEqual([HOOK]);
  });
  it("a slot not granted by name is unknown_secret over RPC", async () => {
    const s = fetcher([]);
    await expect(s.f({ url: "{{secret:WEBHOOK_URL}}" })).rejects.toEqual(new PluginRpcError("unknown_secret"));
    expect(s.sent).toEqual([]);
  });
});

// [automapal-orcie-be-3]
