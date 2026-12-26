// #1364 slice 3: remote MCP connectors the owner adds by URL in Orcie (source "workspace", header-token auth) and the
// private-address guard on them (docs/design/agent-skills-mcp.md §10.1): every address the host resolves to is checked, the call
// connects to the checked address, redirects are never followed and a URL at a new origin drops the stored header.
// Author: [automapal-orcie-be-2].
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { checkMcpAddress, pinnedMcpFetch, refusedAddress } from "../../src/adapters/mcp-egress.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { selfSignedCert } from "../../src/adapters/peer-identity.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { ADD_MCP_ERROR_CODES, CONNECTOR_FAILED_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "ws-Canary-7hQ3-long-secret";
type Seen = { method: string; headers: Record<string, string>; url: string };
function fakeMcp() {
  const seen: Seen[] = [];
  const state: { status?: number } = {};
  const fetchFn: Fetch = async (url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { arguments?: unknown } };
    seen.push({ method: m.method, headers: init.headers, url });
    if (state.status) return new Response("moved", { status: state.status, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    if (m.id === undefined) return new Response(null, { status: 202 });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: `found for ${init.headers["Authorization"] ?? "nobody"}` }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s-1" } });
  };
  return { fetchFn, seen, state };
}

describe("#1364 slice 3: the private-address check", () => {
  const none = new Set<string>();
  const resolveTo = (ips: string[]) => async () => ips;
  it("refuses metadata, loopback (also mapped), unspecified, multicast, broadcast and the host's own addresses; private only with the switch", async () => {
    for (const ip of ["169.254.169.254", "127.0.0.1", "::1", "::ffff:127.0.0.1", "0.0.0.0", "::", "224.0.0.1", "255.255.255.255", "fe80::1", "64:ff9b::a9fe:a9fe"])
      for (const allow of [false, true]) expect(refusedAddress(ip, allow, none), `${ip} ${allow}`).toBeDefined();
    for (const ip of ["10.0.0.1", "192.168.1.5", "172.16.0.1", "100.64.0.1", "fd00::1"]) {
      expect(refusedAddress(ip, false, none), ip).toBeDefined();
      expect(refusedAddress(ip, true, none), ip).toBeUndefined();
    }
    expect(refusedAddress("93.184.216.34", false, none)).toBeUndefined();
    expect(refusedAddress("93.184.216.34", false, new Set(["93.184.216.34"]))).toMatch(/this computer/);
    expect(refusedAddress("::ffff:93.184.216.34", false, new Set(["93.184.216.34"]))).toMatch(/this computer/);
  });
  it("checks IP literals directly, every answer of a name, and returns the checked address", async () => {
    await expect(checkMcpAddress(new URL("https://169.254.169.254/"), resolveTo([]), false, none)).rejects.toMatchObject({ code: "private_address" });
    await expect(checkMcpAddress(new URL("https://[::ffff:127.0.0.1]/"), resolveTo([]), true, none)).rejects.toMatchObject({ code: "private_address" });
    await expect(checkMcpAddress(new URL("https://0.0.0.0/"), resolveTo([]), true, none)).rejects.toMatchObject({ code: "private_address" });
    await expect(checkMcpAddress(new URL("https://mcp.example/"), resolveTo(["10.0.0.1"]), false, none)).rejects.toMatchObject({ code: "private_address" });
    await expect(checkMcpAddress(new URL("https://mcp.example/"), resolveTo(["93.184.216.34", "127.0.0.1"]), true, none)).rejects.toMatchObject({ code: "private_address" });
    await expect(checkMcpAddress(new URL("https://mcp.example/"), resolveTo([]), false, none)).rejects.toMatchObject({ code: "unreachable" });
    await expect(checkMcpAddress(new URL("https://mcp.example/"), async () => { throw new Error("ENOTFOUND"); }, false, none)).rejects.toMatchObject({ code: "unreachable" });
    expect(await checkMcpAddress(new URL("https://mcp.example/"), resolveTo(["10.0.0.1"]), true, none)).toBe("10.0.0.1");
    expect(CONNECTOR_FAILED_CODES).toContain("private_address");
  });
  it("the pinned fetch connects to the checked address with the name's Host header, and never follows a redirect", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const hits: Array<{ host?: string; url?: string }> = [];
    const server = createHttpsServer({ key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: selfSignedCert(privateKey, publicKey) }, (req, res) => {
      hits.push({ host: req.headers.host, url: req.url });
      if (req.url === "/moved") { res.writeHead(302, { location: "/elsewhere" }); return res.end(); }
      res.writeHead(200, { "content-type": "text/plain" }); res.end("hi");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const origin = `https://mcp.example.test:${port}`;
      const f = pinnedMcpFetch("127.0.0.1", origin, { rejectUnauthorized: false });
      const ok = await f(`${origin}/mcp?x=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", redirect: "error" });
      expect([ok.status, await ok.text()]).toEqual([200, "hi"]);
      const moved = await f(`${origin}/moved`, { method: "POST", headers: {}, body: "{}", redirect: "error" });
      expect(moved.status).toBe(302);
      expect(hits).toEqual([{ host: `mcp.example.test:${port}`, url: "/mcp?x=1" }, { host: `mcp.example.test:${port}`, url: "/moved" }]);
      await expect(f(`https://other.example.test:${port}/`, { method: "POST", headers: {}, redirect: "error" })).rejects.toMatchObject({ code: "unreachable" });
      expect(hits).toHaveLength(2);
    } finally { await new Promise((r) => server.close(r)); }
  });
});

describe("#1364 slice 3: the store keeps the workspace columns", () => {
  it("source, auth, added_by and allow_private round-trip; config rows read as before; the switch is off by default", () => {
    const d = tmp();
    const s = openSqliteMcpConnectors(d);
    expect(s.allowPrivate()).toBe(false);
    s.put({ name: "ws", url: "https://a.example/", headers: {}, tools: [], refreshedAt: "t", source: "workspace", auth: { kind: "none" }, addedBy: "owner", allowPrivate: true });
    s.put({ name: "cfg", url: "https://b.example/", headers: {}, tools: [], refreshedAt: "t" });
    s.setAllowPrivate(true);
    expect(s.get("ws")).toMatchObject({ source: "workspace", auth: { kind: "none" }, addedBy: "owner", allowPrivate: true });
    expect(s.get("cfg")).toEqual({ name: "cfg", url: "https://b.example/", headers: {}, tools: [], refreshedAt: "t" });
    s.put({ name: "dir", url: "https://c.example/", headers: {}, tools: [], refreshedAt: "t", folders: ["/srv/a"] });
    expect(s.get("dir")?.folders).toEqual(["/srv/a"]);
    expect(s.allowPrivate()).toBe(true);
  });
});

describe("#1364 slice 3: adding a connector by URL", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup(enroll = true) {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { fromcfg: { type: "http", url: "https://cfg.example/" } } }));
    const fake = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(fake);
    const mcp = fakeMcp();
    const dns = new Map<string, string[]>([["mcp.example", ["93.184.216.34"]], ["other.example", ["93.184.216.35"]], ["intranet.example", ["10.0.0.1"]]]);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: mcp.fetchFn,
      mcpResolve: async (h) => { const a = dns.get(h); if (!a) throw new Error("ENOTFOUND"); return a; } });
    const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
    const url = srv.url;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const agent = (await call("POST", "/api/agents", { name: "Wes", providerId: "claude" })).body as { id: string; dmId: string };
    return { call, agent, fake, mcp, dns, dir };
  }
  const audits = async (s: Awaited<ReturnType<typeof setup>>, kind: string) => ((await s.call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ detail: string }>).map((e) => e.detail);
  const entry = async (s: Awaited<ReturnType<typeof setup>>) => {
    const e = await s.call("POST", "/api/vault", { service: "ws-mcp", account: "me", secret: SECRET, url: "https://mcp.example/" });
    expect(e.status).toBeLessThan(300);
    return e.body.id as string;
  };
  const add = (s: Awaited<ReturnType<typeof setup>>, url: string, name = "ws", auth: unknown = { kind: "none" }) => s.call("POST", "/api/mcp-connectors", { name, url, auth });

  it("needs the second sign-in step", async () => {
    const s = await setup(false);
    expect((await add(s, "https://mcp.example/")).status).toBe(403);
    expect((await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://mcp.example/" })).status).toBe(403);
    expect((await s.call("PUT", "/api/settings/mcp-allow-private", { allow: true })).status).toBe(403);
  });

  it("adds one with a header token: tools listed at the URL, the secret never shown, audited without it", async () => {
    const s = await setup();
    const id = await entry(s);
    const r = await add(s, "https://mcp.example/mcp", "ws", { kind: "header", header: "Authorization", entry: id, bearer: true });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "ws", host: "mcp.example", source: "workspace", auth: { kind: "header" }, tools: [{ name: "search" }] });
    expect(r.text).not.toContain(SECRET);
    expect(s.mcp.seen.at(-1)!.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
    const list = (await s.call("GET", "/api/local/mcp")).body;
    expect(list.connectors.find((c: { name: string }) => c.name === "ws")).toMatchObject({ source: "workspace" });
    expect(list.connectors.find((c: { name: string }) => c.name === "ws")).not.toHaveProperty("url");
    const ad = await audits(s, "connector.added");
    expect(ad).toEqual(["ws (mcp.example): workspace, auth header, 1 tools"]);
    expect(JSON.stringify(ad)).not.toContain(SECRET);
  });

  it("refuses metadata, a name resolving to 10.0.0.1, a mapped loopback and 0.0.0.0 before any contact", async () => {
    const s = await setup();
    for (const u of ["https://169.254.169.254/latest/", "https://intranet.example/", "https://[::ffff:127.0.0.1]/", "https://0.0.0.0/"]) {
      const r = await add(s, u);
      expect([u, r.status, r.body.code]).toEqual([u, 400, "private_address"]);
    }
    expect(s.mcp.seen).toEqual([]);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toEqual([]);
  });

  it("the owner's switch lets a private address through (audited); never loopback or metadata", async () => {
    const s = await setup();
    expect((await s.call("GET", "/api/settings/mcp-allow-private")).body).toEqual({ allow: false });
    expect((await s.call("PUT", "/api/settings/mcp-allow-private", { allow: "yes" })).status).toBe(400);
    expect((await s.call("PUT", "/api/settings/mcp-allow-private", { allow: true })).body).toEqual({ allow: true });
    expect((await add(s, "https://intranet.example/")).status).toBe(201);
    expect((await add(s, "https://169.254.169.254/", "meta")).body.code).toBe("private_address");
    expect((await add(s, "https://127.0.0.1/", "loop")).body.code).toBe("private_address");
    expect(await audits(s, "connector.private_allowed")).toEqual(["on by owner"]);
    // Off again: the row added while it was on can't reach its private address any more.
    expect((await s.call("PUT", "/api/settings/mcp-allow-private", { allow: false })).body).toEqual({ allow: false });
    const re = await s.call("POST", "/api/mcp-connectors/ws/refresh", {});
    expect([re.status, re.body.reason]).toEqual([502, "private_address"]);
  });

  it("re-checks the address at call time: a name that moves to a private address is refused", async () => {
    const s = await setup();
    expect((await add(s, "https://mcp.example/")).status).toBe(201);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "ws", tools: ["search"] }] })).status).toBe(200);
    const go = async (id: string) => {
      s.fake.script([{ text: "done", tools: [{ name: "mcp__ws__search", args: {} }] }]);
      expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: id })).status).toBe(201);
      await srv!.idle();
      return s.fake.turns.at(-1)!.toolResults;
    };
    expect((await go("m-1")).map((r) => r.ok)).toEqual([true]);
    const calls = s.mcp.seen.length;
    s.dns.set("mcp.example", ["10.0.0.1"]);
    const refused = await go("m-2");
    expect(refused.map((r) => r.ok)).toEqual([false]);
    expect(refused[0]!.out).toMatch(/private address/);
    expect(s.mcp.seen.length).toBe(calls);
  });

  it("the refresh route's body url gets the same check: no side door around the guard [automapal-orcie-fe-3]", async () => {
    const s = await setup();
    for (const [n, u] of [["meta", "https://169.254.169.254/latest/"], ["intra", "https://intranet.example/"], ["loop", "https://[::1]/"], ["dec", "https://2130706433/"]] as const) {
      const r = await s.call("POST", `/api/mcp-connectors/${n}/refresh`, { url: u });
      expect([u, r.status, r.body.code, r.body.reason]).toEqual([u, 502, "connector_failed", "private_address"]);
    }
    expect(s.mcp.seen).toEqual([]);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toEqual([]);
    // With the owner's switch a private (not loopback or metadata) address is allowed, as for a workspace connector.
    expect((await s.call("PUT", "/api/settings/mcp-allow-private", { allow: true })).status).toBe(200);
    expect((await s.call("POST", "/api/mcp-connectors/intra/refresh", { url: "https://intranet.example/" })).status).toBe(200);
    expect((await s.call("POST", "/api/mcp-connectors/meta/refresh", { url: "https://169.254.169.254/" })).body.reason).toBe("private_address");
  });

  it("a tool call on a row a body url stored is checked again: a name that moves to the metadata address is refused [automapal-orcie-fe-3]", async () => {
    const s = await setup();
    const folder = tmp();
    writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { fromdir: { type: "http", url: "https://dir.example/" } } }));
    expect((await s.call("POST", "/api/mcp-connectors/bodyurl/refresh", { url: "https://mcp.example/" })).status).toBe(200);
    expect((await s.call("POST", "/api/mcp-connectors/fromcfg/refresh", {})).status).toBe(200);
    expect((await s.call("POST", "/api/mcp-connectors/fromdir/refresh", { folders: [folder] })).status).toBe(200);
    const servers = ["bodyurl", "fromcfg", "fromdir"];
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: servers.map((server) => ({ server, tools: ["search"] })) })).status).toBe(200);
    // One tool per turn: a connector's answer is untrusted input, so a second call in the same turn would be refused.
    let n = 0;
    const go = async () => {
      const out: Array<{ ok: boolean; out: string }> = [];
      for (const sv of servers) {
        s.fake.script([{ text: "done", tools: [{ name: `mcp__${sv}__search`, args: {} }] }]);
        expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: `m-${++n}` })).status).toBe(201);
        await srv!.idle();
        out.push(s.fake.turns.at(-1)!.toolResults[0]!);
      }
      return out;
    };
    expect((await go()).map((r) => r.ok)).toEqual([true, true, true]);
    s.dns.set("mcp.example", ["169.254.169.254"]);
    const before = s.mcp.seen.length;
    const r = await go();
    // The owner's own config entries (also one from a folder given at Refresh) are not DNS-checked; the body-url row is refused.
    expect(r.map((x) => x.ok)).toEqual([false, true, true]);
    expect(r[0]!.out).toMatch(/metadata/);
    expect(s.mcp.seen.slice(before).some((x) => x.url.startsWith("https://mcp.example"))).toBe(false);
    // Once the owner's config no longer names it at that URL, a config row is checked too (dir.example has no DNS answer here).
    writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { fromdir: { type: "http", url: "https://dir2.example/" } } }));
    expect((await go()).map((x) => x.ok)).toEqual([false, true, false]);
  });

  it("a redirect is a failure: nothing stored", async () => {
    const s = await setup();
    s.mcp.state.status = 302;
    const r = await add(s, "https://mcp.example/");
    expect([r.status, r.body.code, r.body.reason]).toEqual([502, "connector_failed", "http_error"]);
    expect(s.mcp.seen).toHaveLength(1);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toEqual([]);
  });

  it("PATCH to a new origin drops the stored header unless it is mapped again; the same origin keeps it", async () => {
    const s = await setup();
    const id = await entry(s);
    expect((await add(s, "https://mcp.example/a", "ws", { kind: "header", header: "Authorization", entry: id, bearer: true })).status).toBe(201);
    const same = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://mcp.example/b" });
    expect([same.status, same.body.auth]).toEqual([200, { kind: "header" }]);
    expect(s.mcp.seen.at(-1)!.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
    const moved = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://other.example/" });
    expect([moved.status, moved.body.auth, moved.body.headers]).toEqual([200, { kind: "none" }, {}]);
    expect(s.mcp.seen.filter((x) => x.url.startsWith("https://other.example/")).every((x) => x.headers["Authorization"] === undefined)).toBe(true);
    const again = await s.call("PATCH", "/api/mcp-connectors/ws", { url: "https://mcp.example/", auth: { kind: "header", header: "Authorization", entry: id } });
    expect([again.status, again.body.auth]).toEqual([200, { kind: "header" }]);
    expect(s.mcp.seen.at(-1)!.headers["Authorization"]).toBe(SECRET);
    expect(await audits(s, "connector.changed")).toHaveLength(3);
  });

  it("every refusal sends a listed code", async () => {
    const s = await setup();
    const code = async (method: string, path: string, body?: unknown) => {
      const r = await s.call(method, path, body);
      expect(ADD_MCP_ERROR_CODES).toContain(r.body.code);
      return [r.status, r.body.code];
    };
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://mcp.example/" })).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "Bad", url: "https://mcp.example/", auth: { kind: "none" } })).toEqual([400, "bad_name"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "orcie", url: "https://mcp.example/", auth: { kind: "none" } })).toEqual([400, "bad_name"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "http://mcp.example/", auth: { kind: "none" } })).toEqual([400, "bad_url"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://mcp.example/", auth: { kind: "header", header: "Host", entry: "v_x" } })).toEqual([400, "bad_header"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://mcp.example/", auth: { kind: "oauth" } })).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://mcp.example/", auth: { kind: "header", header: "Authorization", entry: "v_missing0000" } })).toEqual([409, "entry_not_found"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "fromcfg", url: "https://mcp.example/", auth: { kind: "none" } })).toEqual([409, "name_taken"]);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://nowhere.example/", auth: { kind: "none" } })).toEqual([502, "connector_failed"]);
    expect((await add(s, "https://mcp.example/")).status).toBe(201);
    expect(await code("POST", "/api/mcp-connectors", { name: "ws", url: "https://mcp.example/", auth: { kind: "none" } })).toEqual([409, "name_taken"]);
    expect(await code("PATCH", "/api/mcp-connectors/nope", { url: "https://mcp.example/" })).toEqual([404, "not_found"]);
    expect(await code("PATCH", "/api/mcp-connectors/ws", {})).toEqual([400, "bad_body"]);
    expect(await code("POST", "/api/mcp-connectors/ws/refresh", { url: "https://other.example/" })).toEqual([400, "bad_url"]);
  });
});
