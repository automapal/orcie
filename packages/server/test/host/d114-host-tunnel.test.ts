// D114: the host agents' model tunnel (D46's checks, a session-bound key). Author: automapal-backend-dev.
import { describe, expect, it } from "vitest";
import { anthropicRules, createModelLimiter } from "../../src/adapters/model-proxy.js";
import { createHostKeys, hostModelCall, type HostTunnelDeps } from "../../src/adapters/host-tunnel.js";

const enc = (o: unknown) => { const b = new TextEncoder().encode(JSON.stringify(o)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const good = () => enc({ model: "claude-sonnet-4-5", max_tokens: 100, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] });

function world(o: Partial<HostTunnelDeps> = {}) {
  const keys = createHostKeys();
  const sent: Array<{ url: string; headers: Record<string, string>; body?: string; redirect?: string }> = [];
  const audits: string[] = [];
  let on = true;
  const d: HostTunnelDeps = {
    keys,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, ...(init.redirect ? { redirect: init.redirect } : {}), ...(init.body ? { body: Buffer.from(init.body as ArrayBuffer).toString("utf8") } : {}) });
      return new Response("{\"ok\":true}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
    agent: (id) => (id === "h1" ? { hiredModel: "sonnet", rules: anthropicRules("https://api.example"), webAllowed: false } : undefined),
    enabled: () => on,
    credential: () => "sk-ant-api03-real",
    limiter: createModelLimiter(),
    audit: (id, line) => audits.push(`${id}: ${line}`),
    ...o,
  };
  return { d, keys, sent, audits, off: () => { on = false; } };
}
const call = (d: HostTunnelDeps, key: string | undefined, body: ArrayBuffer | undefined = good(), path = "/v1/messages?beta=true", headers: Record<string, string> = {}) =>
  hostModelCall(d, { method: "POST", path, headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}), ...headers }, ...(body ? { body } : {}) }, new AbortController().signal);

describe("D114 host model tunnel", () => {
  it("a session key passes with D46's checks; upstream gets the real credential, never the key", async () => {
    const w = world();
    const k = w.keys.issue("h1");
    const r = await call(w.d, k);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("{\"ok\":true}");
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.url).toBe("https://api.example/v1/messages?beta=true");
    expect(w.sent[0]!.redirect).toBe("manual"); // QA on 7fd9f653: a redirect is never followed with the real credential
    expect(JSON.stringify(w.sent[0]!.headers)).not.toContain(k);
    expect(JSON.stringify(w.sent[0]!.headers)).toContain("sk-ant-api03-real");
    expect(w.audits.join("\n")).toContain("h1: POST /v1/messages 200");
  });
  it("no key, a wrong key, an old key and a revoked key are refused before anything goes upstream", async () => {
    const w = world();
    const old = w.keys.issue("h1");
    const k = w.keys.issue("h1");
    for (const bad of [undefined, "orcie-host-" + "0".repeat(64), "sk-ant-api03-real", old]) expect((await call(w.d, bad)).status).toBe(401);
    expect((await call(w.d, k)).status).toBe(200);
    w.keys.revoke("h1");
    expect((await call(w.d, k)).status).toBe(401);
    expect(w.sent).toHaveLength(1);
  });
  it("D46's rules hold: another model, a server-side tool, a path off the list", async () => {
    const w = world();
    const k = w.keys.issue("h1");
    expect((await call(w.d, k, enc({ model: "claude-opus-4-1", max_tokens: 10, messages: [] }))).status).toBe(403);
    expect((await call(w.d, k, enc({ model: "claude-sonnet-4-5", max_tokens: 10, messages: [], mcp_servers: [{ url: "https://x" }] }))).status).toBe(403);
    expect((await call(w.d, k, good(), "/v1/files")).status).toBe(403);
    expect(w.sent).toHaveLength(0);
    expect(w.audits.filter((a) => a.includes("refused 403"))).toHaveLength(3);
  });
  // [automapal-orcie-be-3] D46 betas amendment (PR 97 port): an unknown beta is dropped and reported, not refused.
  it("an unknown beta is dropped and reported once per call, and never goes upstream; a known drop is not reported", async () => {
    const drops: string[] = [];
    const w = world({ betaDropped: (a, n) => drops.push(`${a}: ${n}`) });
    const k = w.keys.issue("h1");
    expect((await call(w.d, k, good(), "/v1/messages", { "anthropic-beta": "claude-code-20250219,mcp-client-2025-04-04,fallback-credit-2026-06-01" })).status).toBe(200);
    expect(w.sent).toHaveLength(1);
    expect(JSON.stringify(w.sent[0]!.headers)).not.toMatch(/mcp-client|fallback-credit/);
    expect(drops).toEqual(["h1: mcp-client-2025-04-04"]);
  });
  it("the switch off, or an agent that is no host agent, is refused", async () => {
    const w = world();
    const k = w.keys.issue("h1"), other = w.keys.issue("c1");
    expect((await call(w.d, other)).status).toBe(403);
    w.off();
    expect((await call(w.d, k)).status).toBe(403);
    expect(w.sent).toHaveLength(0);
  });
  it("the limiter applies per agent and is released after the answer", async () => {
    const w = world({ limiter: createModelLimiter(Date.now, 100, 1) });
    const k = w.keys.issue("h1");
    const r = await call(w.d, k);
    expect((await call(w.d, k)).status).toBe(429); // the first answer is still being passed on
    await r.text();
    expect((await call(w.d, k)).status).toBe(200);
    expect(w.audits.some((a) => a.startsWith("h1: refused 429"))).toBe(true);
  });
  it("a redirect from upstream is refused, not followed", async () => {
    const w = world({ fetch: (async () => new Response(null, { status: 307, headers: { location: "https://elsewhere" } })) as unknown as typeof fetch });
    expect((await call(w.d, w.keys.issue("h1"))).status).toBe(502);
  });
});

describe("D114 host model tunnel over HTTP", () => {
  it("answers on the loopback listener at /host-model; a request with an Origin, or with no tunnel set, is 404", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { startServer } = await import("../../src/adapters/http/server.js");
    const w = world();
    const k = w.keys.issue("h1");
    const dir = mkdtempSync(join(tmpdir(), "d114t-"));
    const srv = await startServer({ port: 0, dataDir: dir, hostTunnel: w.d });
    const bare = mkdtempSync(join(tmpdir(), "d114t0-"));
    const srv0 = await startServer({ port: 0, dataDir: bare });
    try {
      const post = (url: string, extra: Record<string, string> = {}) => fetch(`${url}/host-model/v1/messages?beta=true`, { method: "POST", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": k, ...extra }, body: Buffer.from(good()) });
      const r = await post(srv.url);
      expect(r.status).toBe(200);
      expect(await r.text()).toBe("{\"ok\":true}");
      expect(w.sent[0]!.url).toBe("https://api.example/v1/messages?beta=true");
      expect((await post(srv.url, { origin: srv.url })).status).toBe(404);
      expect((await post(srv0.url)).status).toBe(404);
      expect(w.sent).toHaveLength(1);
    } finally { await srv.stop(); await srv0.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(bare, { recursive: true, force: true }); }
  });
});
