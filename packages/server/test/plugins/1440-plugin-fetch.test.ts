// #1440 slice 3: the host-side plugin `fetch` (docs/design/plugin-host.md §5, §6, §10 item 3). Author: automapal-orcie-be-4.
// The allowlist, DNS pinning, the limits, `{{secret:NAME}}` filled in by the host and redacted on the way back, the audit lines,
// and the §6 canary: a plugin secret is absent from the agent container's spec and storage, the vault list, SSE, /api/* and the audit.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPluginFetch, PLUGIN_FETCH_LIMITS, PluginFetchError, type PluginFetchOptions } from "../../src/adapters/plugin-fetch.js";
import { pinnedRequest } from "../../src/adapters/local-fetch.js";
import { selfSignedCert } from "../../src/adapters/peer-identity.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent, AuditLog } from "../../src/ports.js";

const CANARY = "plugin-canary-4d9e2b71c0a6";
const PUBLIC = "93.184.216.34";
const none = new Set<string>();

function memAudit(): AuditLog & { lines: string[] } {
  const lines: string[] = [];
  return { lines, record: (e: AuditEvent) => { lines.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] };
}

type Sent = { ip: string; port: number; host: string; url: string; headers: Record<string, string>; body?: string };
/** A stand-in for pinnedRequest: records what would go on the wire and answers with `reply`. */
function wire(reply: (s: Sent) => Response | Promise<Response> = () => new Response("ok", { status: 200 })) {
  const sent: Sent[] = [];
  const request: NonNullable<PluginFetchOptions["request"]> = async (a, u, init) => {
    const s: Sent = { ip: a.ip, port: a.port, host: a.host, url: u.href, headers: { ...(init.headers ?? {}) }, ...(typeof init.body === "string" ? { body: init.body } : {}) };
    sent.push(s);
    return reply(s);
  };
  return { sent, request };
}

function make(o: Partial<PluginFetchOptions> & { values?: Record<string, string> } = {}) {
  const audit = memAudit();
  const w = wire();
  const values = o.values ?? { APP_SECRET: CANARY };
  const f = createPluginFetch({
    pluginId: "feishu",
    grants: { net: ["open.feishu.cn", "api.example.com"], secrets: [{ name: "APP_SECRET", hosts: ["open.feishu.cn"] }, { name: "UNSET", hosts: ["open.feishu.cn"] }] },
    secretValue: (n) => values[n],
    resolve: async () => [PUBLIC],
    audit, own: none, request: w.request,
    ...o,
  });
  return { f, audit, sent: w.sent };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PluginFetchError ? e.code : `other: ${String(e)}`; } };

describe("#1440 slice 3: the URL allowlist", () => {
  it("only https on 443 to an exactly granted host, no userinfo; each refusal has a fixed code and an audit line, and nothing is sent", async () => {
    const { f, audit, sent } = make();
    const cases: Array<[string, string]> = [
      ["http://open.feishu.cn/x", "not_https"],
      ["https://open.feishu.cn:8443/x", "bad_port"],
      ["https://user:pw@open.feishu.cn/x", "userinfo"],
      ["https://evil.example/x", "host_not_granted"],
      ["https://sub.open.feishu.cn/x", "host_not_granted"],
      ["https://open.feishu.cn.evil.example/x", "host_not_granted"],
      ["https://open.feishu.cn./x", "host_not_granted"],
      ["https://93.184.216.34/x", "host_not_granted"],
      ["https://[::1]/x", "host_not_granted"],
      ["not a url", "bad_url"],
      ["https://open.feishu.cn/x?k={{secret:APP_SECRET}}", "bad_url"],
      ["https://open.feishu.cn/%7B%7Bsecret:APP_SECRET%7D%7D", "bad_url"],
    ];
    for (const [url, want] of cases) expect([url, await code(f({ url }))]).toEqual([url, want]);
    expect(sent).toEqual([]);
    expect(audit.lines).toEqual(cases.map(([, c]) => `plugin.refused feishu ${c}`));
  });

  it("the host compares case-insensitively and :443 is the same as no port", async () => {
    const { f, sent, audit } = make();
    expect((await f({ url: "https://OPEN.Feishu.CN:443/open-apis/x?y=1" })).status).toBe(200);
    expect(sent[0]).toMatchObject({ ip: PUBLIC, port: 443, host: "open.feishu.cn", url: "https://open.feishu.cn/open-apis/x?y=1" });
    expect(audit.lines).toEqual([expect.stringMatching(/^plugin\.fetch feishu GET open\.feishu\.cn 200 \d+$/)]); // no path or query
  });

  it("refuses an unknown method and drops the headers the host sets itself (Host, Content-Length, hop-by-hop)", async () => {
    const { f, sent } = make();
    expect(await code(f({ url: "https://api.example.com/", method: "CONNECT" }))).toBe("bad_method");
    expect(await code(f({ url: "https://api.example.com/", headers: { "x-a": "1\r\nx-b: 2" } }))).toBe("bad_header");
    expect(await code(f({ url: "https://api.example.com/", headers: { "bad name": "1" } }))).toBe("bad_header");
    await f({ url: "https://api.example.com/", method: "post", headers: { Host: "evil.example", "Content-Length": "1", Connection: "close", "x-ok": "1" }, body: "hello" });
    expect(sent.at(-1)!.headers).toEqual({ "x-ok": "1" });
    expect(sent.at(-1)!.body).toBe("hello");
  });
});

describe("#1440 slice 3: DNS pinning", () => {
  it("resolves on every call; any private, loopback, link-local or own answer refuses the call; it connects to the checked address", async () => {
    const answers: string[][] = [["10.0.0.1"], ["127.0.0.1"], ["169.254.169.254"], [PUBLIC, "192.168.1.5"], ["::1"], ["fd00::1"], ["203.0.113.9"], [], [PUBLIC]];
    let i = 0;
    const { f, sent, audit } = make({ resolve: async () => answers[i++]!, own: new Set(["203.0.113.9"]) });
    const got: string[] = [];
    for (let n = 0; n < answers.length; n++) got.push(await code(f({ url: "https://api.example.com/" })));
    expect(got).toEqual(["private_address", "private_address", "private_address", "private_address", "private_address", "private_address", "private_address", "unreachable", "ok"]);
    expect(sent.map((s) => s.ip)).toEqual([PUBLIC]);
    expect(audit.lines.filter((l) => l.startsWith("plugin.refused"))).toHaveLength(8);
    expect(await code(createPluginFetch({ pluginId: "p", grants: { net: ["a.example"], secrets: [] }, secretValue: () => undefined, resolve: async () => { throw new Error("ENOTFOUND"); }, audit: memAudit(), own: none }).call(null, { url: "https://a.example/" }))).toBe("unreachable");
  });

  it("a name that moves to a private address between two calls is refused on the second (checked again each time)", async () => {
    let ip = PUBLIC;
    const { f, sent } = make({ resolve: async () => [ip] });
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("ok");
    ip = "10.0.0.1";
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("private_address");
    expect(sent).toHaveLength(1);
  });
});

describe("#1440 slice 3: a real pinned https request", () => {
  let server: Server | undefined;
  afterEach(async () => { if (server) await new Promise((r) => server!.close(r)); server = undefined; });

  it("connects to the checked IP with the granted name as Host, never follows a redirect, and fills the secret only on the wire", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const hits: Array<{ host?: string; url?: string; auth?: string; body: string }> = [];
    server = createHttpsServer({ key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey) }, (req, res) => {
      let body = ""; req.on("data", (d) => { body += d; });
      req.on("end", () => {
        hits.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization, body });
        if (req.url === "/moved") { res.writeHead(302, { location: "https://evil.example/" }); return res.end(); }
        res.writeHead(200, { "content-type": "application/json", "x-echo": String(req.headers.authorization) }); res.end(JSON.stringify({ youSent: body, auth: req.headers.authorization }));
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const audit = memAudit();
    // The only test seam: the checked address (public) is swapped for the local server's, after every check has passed.
    const f = createPluginFetch({
      pluginId: "feishu", grants: { net: ["open.feishu.cn"], secrets: [{ name: "APP_SECRET", hosts: ["open.feishu.cn"] }] },
      secretValue: () => CANARY, resolve: async () => [PUBLIC], audit, own: none,
      request: (a, u, init) => { expect(a).toEqual({ ip: PUBLIC, port: 443, https: true, host: "open.feishu.cn" }); return pinnedRequest({ ...a, ip: "127.0.0.1", port }, u, init, { rejectUnauthorized: false }); },
    });
    const r = await f({ url: "https://open.feishu.cn/token", method: "POST", headers: { authorization: "Bearer {{secret:APP_SECRET}}" }, body: '{"app_secret":"{{secret:APP_SECRET}}"}' });
    expect(hits[0]).toEqual({ host: "open.feishu.cn", url: "/token", auth: `Bearer ${CANARY}`, body: `{"app_secret":"${CANARY}"}` });
    expect(r.status).toBe(200);
    expect(r.headers["x-echo"]).toBe("Bearer [secret]");
    expect(JSON.parse(r.body)).toEqual({ youSent: '{"app_secret":"[secret]"}', auth: "Bearer [secret]" });
    const moved = await f({ url: "https://open.feishu.cn/moved" });
    expect([moved.status, moved.headers["location"]]).toEqual([302, "https://evil.example/"]);
    expect(hits).toHaveLength(2); // the redirect was handed back, not followed
    expect(audit.lines).toEqual([expect.stringMatching(/^plugin\.fetch feishu POST open\.feishu\.cn 200 \d+$/), expect.stringMatching(/^plugin\.fetch feishu GET open\.feishu\.cn 302 \d+$/)]);
    expect(JSON.stringify([r, moved, audit.lines])).not.toContain(CANARY);
  });
});

describe("#1440 slice 3: limits", () => {
  it("60 calls a minute per plugin; the 61st is refused and audited; the window slides", async () => {
    let t = 1_000_000;
    const { f, audit } = make({ now: () => t });
    for (let n = 0; n < PLUGIN_FETCH_LIMITS.perMinute; n++) expect(await code(f({ url: "https://api.example.com/" }))).toBe("ok");
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("rate_limited");
    expect(audit.lines.at(-1)).toBe("plugin.refused feishu rate_limited");
    t += 60_001;
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("ok");
    // Another plugin has its own budget.
    const other = make({ now: () => t, pluginId: "other" });
    expect(await code(other.f({ url: "https://api.example.com/" }))).toBe("ok");
  });

  it("a plugin looping on rate_limited writes at most one rate_limited audit line a minute (lead #6429)", async () => {
    let t = 1_000_000;
    const { f, audit } = make({ now: () => t });
    for (let n = 0; n < PLUGIN_FETCH_LIMITS.perMinute; n++) await f({ url: "https://api.example.com/" });
    const before = audit.lines.length;
    for (let n = 0; n < 500; n++) { t += 10; expect(await code(f({ url: "https://api.example.com/" }))).toBe("rate_limited"); }
    expect(audit.lines.slice(before)).toEqual(["plugin.refused feishu rate_limited"]);
    // Still refused 30 s on (the window is full again), and a new minute gets one more line.
    t = 1_000_000 + 59_999;
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("rate_limited");
    expect(audit.lines.slice(before)).toEqual(["plugin.refused feishu rate_limited"]);
    for (let n = 0; n < PLUGIN_FETCH_LIMITS.perMinute; n++) { t = 1_000_000 + 60_001 + n; await f({ url: "https://api.example.com/" }); }
    t += 1;
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("rate_limited");
    expect(await code(f({ url: "https://api.example.com/" }))).toBe("rate_limited");
    expect(audit.lines.filter((l) => l === "plugin.refused feishu rate_limited")).toHaveLength(2);
  });

  it("a request body over 1 MB (after secrets are filled in) is refused before anything is sent", async () => {
    const { f, sent } = make({ values: { APP_SECRET: "x".repeat(1024) } });
    expect(await code(f({ url: "https://api.example.com/", method: "POST", body: "a".repeat(PLUGIN_FETCH_LIMITS.requestMaxBytes + 1) }))).toBe("too_big");
    expect(await code(f({ url: "https://open.feishu.cn/", method: "POST", body: "a".repeat(PLUGIN_FETCH_LIMITS.requestMaxBytes - 10) + "{{secret:APP_SECRET}}" }))).toBe("too_big");
    expect(sent).toEqual([]);
  });

  it("a reply over 5 MB is cut off and refused", async () => {
    const big = new Uint8Array(1024 * 1024);
    let n = 0;
    const audit = memAudit();
    const f = createPluginFetch({ pluginId: "p", grants: { net: ["a.example"], secrets: [] }, secretValue: () => undefined, resolve: async () => [PUBLIC], audit, own: none,
      request: async () => new Response(new ReadableStream({ pull(c) { if (n++ > 10) c.close(); else c.enqueue(big); } })) });
    expect(await code(f({ url: "https://a.example/" }))).toBe("response_too_big");
    expect(n).toBeLessThanOrEqual(7); // stopped reading once over the cap
    expect(audit.lines).toEqual(["plugin.refused p response_too_big"]);
  });

  it("a call that takes over 10 s (a stalled DNS lookup, headers or a stalled body) is a timeout", { timeout: 30_000 }, async () => {
    const audit = memAudit();
    const stall = createPluginFetch({ pluginId: "p", grants: { net: ["a.example"], secrets: [] }, secretValue: () => undefined, resolve: async () => [PUBLIC], audit, own: none,
      request: (_a, _u, init) => new Promise((_ok, fail) => init.signal!.addEventListener("abort", () => fail(new Error("aborted")))) });
    const slowBody = createPluginFetch({ pluginId: "p", grants: { net: ["a.example"], secrets: [] }, secretValue: () => undefined, resolve: async () => [PUBLIC], audit, own: none,
      request: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)); } })) });
    // A resolver that never answers: the 10 s starts before the lookup, so it still ends (lead #6429). Nothing is sent.
    const sent: string[] = [];
    const stallDns = createPluginFetch({ pluginId: "p", grants: { net: ["a.example"], secrets: [] }, secretValue: () => undefined, resolve: () => new Promise<string[]>(() => {}), audit, own: none,
      request: async (a) => { sent.push(a.ip); return new Response("ok"); } });
    const t0 = Date.now();
    expect(await Promise.all([code(stall({ url: "https://a.example/" })), code(slowBody({ url: "https://a.example/" })), code(stallDns({ url: "https://a.example/" }))])).toEqual(["timeout", "timeout", "timeout"]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(PLUGIN_FETCH_LIMITS.timeoutMs - 50);
    expect(Date.now() - t0).toBeLessThan(PLUGIN_FETCH_LIMITS.timeoutMs + 5_000);
    expect(audit.lines).toEqual(["plugin.refused p timeout", "plugin.refused p timeout", "plugin.refused p timeout"]);
    expect(sent).toEqual([]);
  });
});

describe("#1440 slice 3: secrets are filled in by the host and never handed to the plugin", () => {
  it("a placeholder is filled only for a host the slot allows; an unknown, unset or other plugin's slot is refused and audited", async () => {
    const { f, sent, audit } = make();
    expect(await code(f({ url: "https://api.example.com/", headers: { authorization: "{{secret:APP_SECRET}}" } }))).toBe("secret_not_allowed");
    expect(await code(f({ url: "https://open.feishu.cn/", headers: { authorization: "{{secret:OTHER_PLUGINS_KEY}}" } }))).toBe("unknown_secret");
    expect(await code(f({ url: "https://open.feishu.cn/", method: "POST", body: "{{secret:UNSET}}" }))).toBe("secret_not_set");
    expect(await code(f({ url: "https://open.feishu.cn/", headers: { "{{secret:APP_SECRET}}": "x" } }))).toBe("bad_header");
    expect(sent).toEqual([]);
    expect(audit.lines).toEqual(["plugin.refused feishu secret_not_allowed", "plugin.refused feishu unknown_secret", "plugin.refused feishu secret_not_set", "plugin.refused feishu bad_header"]);
    await f({ url: "https://open.feishu.cn/", method: "POST", headers: { "x-key": "k={{secret:APP_SECRET}}" }, body: "{{secret:APP_SECRET}}/{{secret:APP_SECRET}}" });
    expect(sent[0]).toMatchObject({ headers: { "x-key": `k=${CANARY}` }, body: `${CANARY}/${CANARY}` });
  });

  it("a secret whose value would split a header is refused", async () => {
    const { f, sent } = make({ values: { APP_SECRET: "a\r\nx-evil: 1" } });
    expect(await code(f({ url: "https://open.feishu.cn/", headers: { authorization: "{{secret:APP_SECRET}}" } }))).toBe("bad_header");
    expect(sent).toEqual([]);
  });

  it("every exact copy of any of the plugin's secrets in the reply's headers or body comes back as [secret], even one not used in the call", async () => {
    const audit = memAudit();
    const f = createPluginFetch({ pluginId: "feishu", grants: { net: ["open.feishu.cn"], secrets: [{ name: "A", hosts: ["open.feishu.cn"] }, { name: "B", hosts: ["open.feishu.cn"] }] },
      secretValue: (n) => (n === "A" ? CANARY : `${CANARY}-longer`), resolve: async () => [PUBLIC], audit, own: none,
      request: async () => new Response(`a=${CANARY} b=${CANARY}-longer`, { headers: { "set-cookie": `s=${CANARY}` } }) });
    const r = await f({ url: "https://open.feishu.cn/" });
    expect(r.body).toBe("a=[secret] b=[secret]");
    expect(r.headers["set-cookie"]).toBe("s=[secret]");
  });
});

// §6 canary, end to end: a server with a hired agent, its SSE open, and the plugin fetch auditing into the server's own audit log.
describe("#1440 slice 3: the §6 canary", () => {
  let srv: RunningServer | undefined; let dir = ""; const streams: AbortController[] = [];
  afterEach(async () => { for (const s of streams.splice(0)) s.abort(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

  const filesUnder = (p: string): string[] => readdirSync(p).flatMap((n) => { const q = join(p, n); return statSync(q).isDirectory() ? filesUnder(q) : [q]; });

  it("the canary is absent from the agent container's env and mounts, the vault list, SSE, /api/* replies and the audit", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440-"));
    const providers = createProviderRegistry();
    providers.register(new FakeProvider("claude"));
    const runtime = new FakeRuntime();
    const credentials = openFileCredentials(dir, "default");
    credentials.put("provider", "claude", "test-login-not-a-secret");
    const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const get = async (path: string) => { const r = await call("GET", path); const t = await r.text(); expect([path, r.status]).toEqual([path, 200]); return t; };
    const ac = new AbortController(); streams.push(ac);
    const ev = await fetch(`${srv.url}/api/events`, { headers: { cookie }, signal: ac.signal });
    expect(ev.status).toBe(200);
    const sse = { text: "" };
    void (async () => { const rd = ev.body!.getReader(); const dec = new TextDecoder(); try { for (;;) { const { value, done } = await rd.read(); if (done) return; sse.text += dec.decode(value, { stream: true }); } } catch { /* aborted */ } })();

    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus" })).json() as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${ada.dmId}/messages`, { text: "hello", clientMessageId: "m1" })).status).toBeLessThan(300);
    await srv.idle();
    expect(runtime.specs.get(ada.id)).toBeDefined(); // the agent's container was made, so there is a spec to check

    // The plugin's calls: one filled in and echoed back, the refusals, all auditing into the server's own log.
    const audit = openSqliteAudit(dir, "default");
    const wireSeen: string[] = [];
    const f = createPluginFetch({
      pluginId: "feishu", grants: { net: ["open.feishu.cn", "api.example.com"], secrets: [{ name: "APP_SECRET", hosts: ["open.feishu.cn"] }] },
      secretValue: () => CANARY, resolve: async () => [PUBLIC], audit, own: none,
      request: async (_a, _u, init) => { const echo = `${JSON.stringify(init.headers)} ${String(init.body)}`; wireSeen.push(echo); return new Response(echo, { status: 200, headers: { "x-echo": echo.slice(0, 200) } }); },
    });
    const plugin: string[] = [];
    plugin.push(JSON.stringify(await f({ url: "https://open.feishu.cn/t", method: "POST", headers: { authorization: "Bearer {{secret:APP_SECRET}}" }, body: "{{secret:APP_SECRET}}" })));
    for (const req of [{ url: "https://api.example.com/", headers: { authorization: "{{secret:APP_SECRET}}" } }, { url: "https://evil.example/" }, { url: "https://open.feishu.cn/?{{secret:APP_SECRET}}" }]) {
      try { await f(req); } catch (e) { plugin.push(`${String(e)} ${JSON.stringify(e)} ${(e as Error).stack ?? ""}`); }
    }
    audit.close();
    expect(wireSeen.join("")).toContain(CANARY); // the host did send it, to the granted host only

    const spec = runtime.specs.get(ada.id)!;
    const agentFiles = filesUnder(spec.storageDir).map((p) => readFileSync(p, "utf8"));
    const seen = [
      ...plugin,
      JSON.stringify(spec), // env and mounts
      ...agentFiles,
      sse.text,
      await get("/api/vault"),
      await get("/api/audit?limit=200"),
      await get("/api/agents"),
      await get(`/api/conversations/${ada.dmId}/messages`),
      await get("/api/requests"),
      await get("/api/session"),
    ].join("\n");
    expect(seen).not.toContain(CANARY);
    const auditBody = await get("/api/audit?limit=200");
    expect(auditBody).toContain("feishu POST open.feishu.cn 200");
    expect(auditBody).toContain("feishu secret_not_allowed");
  });
});

// [automapal-orcie-be-4]
