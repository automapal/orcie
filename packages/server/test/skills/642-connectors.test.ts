// #642 slice 2: the owner's remote MCP connectors: discovery (names only), the server's MCP client, the store, the routes and a
// turn's connector tools (offered without the URL or secret, checked again at call time, output hidden and tainting).
// Author: [automapal-orcie-be-3].
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callMcpTool, discoverMcp, foundView, listMcpTools, listToolsOn, MCP_LIMITS, McpError, type Fetch } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { createToolGate } from "../../src/domain/tool-gate.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { CONNECTOR_FAILED_CODES, MCP_ERROR_CODES, MCP_SERVER_REFUSED_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642c-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const SECRET = "mcp-Canary-9fK2-long-secret";
type Seen = { method: string; headers: Record<string, string>; params?: unknown; url: string; redirect?: string };
/** A streamable-http MCP server: answers JSON, or an event stream when `sse` is set. */
function fakeMcp(o: { tools?: unknown[]; sse?: boolean; status?: number; call?: (name: string, args: unknown, headers: Record<string, string>) => Record<string, unknown> } = {}) {
  const seen: Seen[] = [];
  const state = { status: o.status };
  const fetchFn: Fetch = async (url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: unknown };
    seen.push({ method: m.method, headers: init.headers, params: m.params, url, redirect: init.redirect });
    if (state.status) return new Response("no", { status: state.status });
    if (m.id === undefined) return new Response(null, { status: 202 });
    const p = (m.params ?? {}) as { name?: string; arguments?: unknown };
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools: o.tools ?? [{ name: "search", description: "Find notes", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, other: 1 } }, { name: "write", inputSchema: { type: "object" } }] }
      : (o.call?.(p.name ?? "", p.arguments, init.headers) ?? { content: [{ type: "text", text: `found ${JSON.stringify(p.arguments)} for ${init.headers["Authorization"] ?? "nobody"}` }] });
    const msg = JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
    return o.sse ? new Response(`event: message\ndata: ${msg}\n\n`, { headers: { "content-type": "text/event-stream", "mcp-session-id": "sess-1" } })
      : new Response(msg, { headers: { "content-type": "application/json", "mcp-session-id": "sess-1" } });
  };
  return { fetchFn, seen, state };
}

describe("#642 slice 2: finding the owner's MCP servers", () => {
  it("reads ~/.claude.json and a folder's .mcp.json, keeps env and header names only, and never shows the URL", () => {
    const d = tmp(), proj = tmp();
    const cj = join(d, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: {
      notes: { type: "http", url: "https://mcp.notes.example/v1?token=abc", headers: { Authorization: "Bearer xyz", "X-Team": "t" } },
      local: { command: "node", args: ["s.js"], env: { API_KEY: "k" } },
      old: { type: "sse", url: "https://old.example/sse" },
      plain: { type: "http", url: "http://plain.example/" },
      orcie: { type: "http", url: "https://o.example/" },
      Bad_Name: { type: "http", url: "https://b.example/" },
      many: { type: "http", url: "https://m.example/", headers: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`H${i}`, "v"])) },
    }, projects: { [proj]: { mcpServers: { notes: { type: "http", url: "https://other.example/" } } } } }));
    writeFileSync(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://docs.example/mcp" } } }));
    const found = discoverMcp({ claudeJson: cj, folders: [proj] });
    const by = Object.fromEntries(found.filter((f) => f.source.kind === "user").map((f) => [f.name, f]));
    expect(by["notes"]).toMatchObject({ transport: "http", host: "mcp.notes.example", headerNames: ["Authorization", "X-Team"] });
    expect(by["notes"]!.refused).toBeUndefined();
    // #642 slice 3 [automapal-orcie-be-2]: a stdio server from the image's own node is now offered, with its pin.
    expect(by["local"]).toMatchObject({ transport: "stdio", envNames: ["API_KEY"], command: "node", args: ["s.js"] });
    expect(by["local"]!.refused).toBeUndefined();
    expect(by["local"]!.pin).toMatch(/^[0-9a-f]{64}$/);
    expect(by["old"]!.refused).toMatch(/SSE/);
    expect(by["plain"]!.refused).toMatch(/https/);
    expect(by["orcie"]!.refused).toMatch(/Orcie's own/);
    expect(by["Bad_Name"]!.refused).toMatch(/lower-case/);
    expect(by["many"]!.refused).toMatch(/more than 8 headers/);
    const again = found.filter((f) => f.name === "notes");
    expect(again).toHaveLength(2);
    expect(again[1]!.refused).toMatch(/already uses this name/);
    // [automapal-orcie-be-3] each refusal has a stable code the contract lists.
    expect(Object.fromEntries(Object.entries(by).map(([n, f]) => [n, f.refusedCode]))).toEqual({ notes: undefined, local: undefined, old: "sse", plain: "bad_url", orcie: "reserved_name", Bad_Name: "bad_name", many: "too_many_headers" });
    expect(again[1]!.refusedCode).toBe("duplicate_name");
    for (const f of found) if (f.refusedCode) expect(MCP_SERVER_REFUSED_CODES).toContain(f.refusedCode);
    expect(found.find((f) => f.name === "docs")).toMatchObject({ source: { kind: "folder", folder: proj }, host: "docs.example" });
    const shown = JSON.stringify(found.map(foundView));
    for (const leak of ["token=abc", "xyz", "Bearer", "/v1", "\"k\""]) expect(shown).not.toContain(leak);
    expect(discoverMcp({ claudeJson: join(d, "missing.json") })).toEqual([]);
  });
});

describe("#642 slice 2: the server's MCP client", () => {
  it("initializes, keeps the session id, sends the protocol version, and lists tools (JSON and event-stream answers)", async () => {
    for (const sse of [false, true]) {
      const m = fakeMcp({ sse });
      const { tools, dropped } = await listMcpTools(m.fetchFn, "notes", "https://mcp.example/", { Authorization: "Bearer s" });
      expect(tools.map((t) => t.name)).toEqual(["search", "write"]);
      expect(tools[0]).toMatchObject({ description: "Find notes", annotations: { readOnlyHint: true } });
      expect(tools[0]!.annotations).not.toHaveProperty("other");
      expect(dropped).toEqual([]);
      expect(m.seen.map((s) => s.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
      expect(m.seen[0]!.headers["mcp-session-id"]).toBeUndefined();
      expect(m.seen[0]!.headers["mcp-protocol-version"]).toBeUndefined();
      expect(m.seen[2]!.headers).toMatchObject({ "mcp-session-id": "sess-1", "mcp-protocol-version": "2025-06-18", Authorization: "Bearer s" });
    }
  });
  it("drops odd, too-long and repeated tool names", async () => {
    const m = fakeMcp({ tools: [{ name: "ok" }, { name: "ok" }, { name: "has space" }, { name: "x".repeat(60) }, { name: 5 }] });
    const { tools, dropped } = await listMcpTools(m.fetchFn, "notes", "https://mcp.example/", {});
    expect(tools.map((t) => t.name)).toEqual(["ok"]);
    expect(dropped).toHaveLength(4);
  });
  // #1364 §10.4 row 10 [automapal-orcie-be-2]: the list limits: 500 tools, a 32 KB schema, a 1024-character description, 10 pages.
  it("keeps at most 500 tools, drops a schema over 32 KB, cuts a long description and reads at most 10 pages", async () => {
    const many = Array.from({ length: 501 }, (_, k) => ({ name: `t${k}` }));
    const big = { name: "big", inputSchema: { type: "object", description: "s".repeat(33 * 1024) } };
    const long = { name: "long", description: "d".repeat(2000) };
    const one = await listToolsOn({ request: async () => ({ tools: [long, big, ...many] }) }, "notes");
    expect(one.tools).toHaveLength(500);
    expect(one.tools[0]!.description).toHaveLength(1024);
    expect(one.tools.some((t) => t.name === "big")).toBe(false);
    expect(one.dropped).toEqual(["big", "t499", "t500"]);
    let calls = 0;
    const endless = await listToolsOn({ request: async () => ({ tools: [{ name: `p${calls++}` }], nextCursor: "more" }) }, "notes");
    expect(calls).toBe(10);
    expect(endless.tools).toHaveLength(10);
  });
  it("calls a tool: text parts joined, other parts named; isError and 401 reject", async () => {
    const m = fakeMcp({ call: () => ({ content: [{ type: "text", text: "a" }, { type: "image", data: "…" }, { type: "text", text: "b" }] }) });
    expect(await callMcpTool(m.fetchFn, "https://mcp.example/", {}, "search", { q: 1 })).toBe("a\n[image not shown]\nb");
    expect(m.seen.at(-1)!.params).toEqual({ name: "search", arguments: { q: 1 } });
    const bad = fakeMcp({ call: () => ({ isError: true, content: [{ type: "text", text: "no such note" }] }) });
    await expect(callMcpTool(bad.fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toThrow(/tool failed: no such note/);
    await expect(callMcpTool(fakeMcp({ status: 401 }).fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toThrow(McpError);
    await expect(callMcpTool(fakeMcp({ status: 401 }).fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toThrow(/refused the secret \(HTTP 401\)/);
    // [automapal-orcie-be-3] the failure's stable code.
    await expect(callMcpTool(fakeMcp({ status: 401 }).fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toMatchObject({ code: "secret_refused" });
    await expect(callMcpTool(fakeMcp({ status: 500 }).fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toMatchObject({ code: "http_error" });
    await expect(callMcpTool(bad.fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toMatchObject({ code: "tool_failed" });
  });
  // #1364 §10.4 rows 1 and 2 [automapal-orcie-be-2]: every request refuses redirects at the fetch; an answer is capped in bytes
  // and the tool's output in characters.
  it("never follows a redirect, caps the answer's bytes and cuts the output", async () => {
    const m = fakeMcp({ call: () => ({ content: [{ type: "text", text: "é".repeat(MCP_LIMITS.outputChars + 5) }] }) });
    const out = await callMcpTool(m.fetchFn, "https://mcp.example/", {}, "search", {});
    expect([...out].length).toBe(MCP_LIMITS.outputChars);
    expect(m.seen.length).toBeGreaterThan(0);
    expect(m.seen.every((x) => x.redirect === "error")).toBe(true);
    const big = fakeMcp({ call: () => ({ content: [{ type: "text", text: "x".repeat(MCP_LIMITS.answerBytes) }] }) });
    await expect(callMcpTool(big.fetchFn, "https://mcp.example/", {}, "search", {})).rejects.toMatchObject({ code: "too_large" });
  });
});

describe("#642 slice 2: the connector store", () => {
  it("keeps each agent's ticked tools; an empty pick and a lay-off remove them", () => {
    const s = openSqliteMcpConnectors(tmp());
    try {
      s.put({ name: "notes", url: "https://mcp.example/", headers: { Authorization: { entry: "e1", bearer: true } }, tools: [{ name: "search", inputSchema: {} }], refreshedAt: "2026-12-22T00:00:00.000Z" });
      expect(s.get("notes")!.headers).toEqual({ Authorization: { entry: "e1", bearer: true } });
      s.setAgent("a1", [{ server: "notes", tools: ["search", "search"] }, { server: "none", tools: [] }]);
      s.setAgent("a2", [{ server: "notes", tools: ["search"] }]);
      expect(s.agent("a1")).toEqual([{ server: "notes", tools: ["search"] }]);
      s.setAgent("a1", []);
      expect(s.agent("a1")).toEqual([]);
      s.removeAgent("a2");
      expect(s.agent("a2")).toEqual([]);
      expect(s.list().map((r) => r.name)).toEqual(["notes"]);
      // [automapal-orcie-be-3] forgetting takes the row and every agent's ticks; an unknown name is undefined.
      s.setAgent("a1", [{ server: "notes", tools: ["search"] }]);
      s.setAgent("a3", [{ server: "notes", tools: ["search"] }]);
      expect(s.remove("notes")).toEqual(["a1", "a3"]);
      expect(s.get("notes")).toBeUndefined();
      expect(s.agent("a1")).toEqual([]);
      expect(s.agent("a3")).toEqual([]);
      expect(s.remove("notes")).toBeUndefined();
    } finally { s.close(); }
  });
});

describe("#642 slice 2: the tool gate", () => {
  it("refuses a connector tool in a tainted turn even when relaxed, while a relaxed Orcie tool runs", async () => {
    const records: string[] = [];
    const gate = createToolGate({ clock: { now: () => new Date() }, audit: { record: (e: { detail?: string }) => { records.push(e.detail ?? ""); }, recent: () => [] } as never });
    const t = gate.begin({ agentId: "a", conversationId: "c", tainted: true, relaxed: true } as never).wrap(async () => "ran");
    await expect(t("mcp__notes__search", {}, undefined as never)).rejects.toThrow(/untrusted input/);
    expect(await t("send_message", {}, undefined as never)).toBe("ran");
    expect(records).toEqual(["mcp__notes__search: not available while handling untrusted input"]);
  });
});

describe("#642 slice 2: routes and turns", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function setup(enroll = true, mcpOpts: Parameters<typeof fakeMcp>[0] = {}) {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1", headers: { Authorization: "Bearer from-config" } }, local: { command: "x" } } }));
    const fake = new FakeProvider("claude");
    const other = new FakeProvider("fake");
    // #642 slice 4 [automapal-orcie-be-4]: Codex (openai) and Gemini are offered connectors, DeepSeek is not.
    const extra = Object.fromEntries(["openai", "gemini", "deepseek"].map((p) => [p, new FakeProvider(p)]));
    const providers = createProviderRegistry(); providers.register(fake); providers.register(other); for (const p of Object.values(extra)) providers.register(p);
    const mcp = fakeMcp(mcpOpts);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: mcp.fetchFn,
      mcpResolve: async () => ["93.184.216.34"] }); // a body url passes the private-address check [automapal-orcie-fe-3]
    const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
    const url = srv.url;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie, "x-csrf-token": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any, text };
    };
    const agent = (await call("POST", "/api/agents", { name: "Conny", providerId: "claude" })).body as { id: string; dmId: string };
    return { call, agent, fake, other, extra, mcp, dir, cj };
  }
  const audits = async (s: Awaited<ReturnType<typeof setup>>, kind: string) => ((await s.call("GET", `/api/audit?kind=${kind}`)).body.entries as Array<{ kind: string; detail: string; agentId?: string }>).map((e) => `${e.kind} ${e.detail}`);
  async function connect(s: Awaited<ReturnType<typeof setup>>) {
    const e = await s.call("POST", "/api/vault", { service: "notes-mcp", account: "me", secret: SECRET, url: "https://mcp.notes.example/" });
    expect(e.status).toBeLessThan(300);
    return { entry: e.body.id as string, r: await s.call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Authorization: { entry: e.body.id, bearer: true } } }) };
  }
  const turn = async (s: Awaited<ReturnType<typeof setup>>, tools: Array<{ name: string; args: Record<string, unknown> }>, id: string) => {
    s.fake.script([{ text: "done", tools }]);
    expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "go", clientMessageId: id })).status).toBe(201);
    await srv!.idle();
    return s.fake.turns.at(-1)!;
  };

  it("needs the second sign-in step", async () => {
    const s = await setup(false);
    expect((await s.call("GET", "/api/local/mcp")).status).toBe(403);
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(403);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [] })).status).toBe(403);
    expect((await s.call("DELETE", "/api/local/mcp/notes")).status).toBe(403);
    expect((await s.call("GET", "/api/local/mcp")).body.code).toBe("2fa_setup_required"); // [automapal-orcie-be-3]
    expect(MCP_ERROR_CODES).toContain("2fa_setup_required");
  });

  // [automapal-orcie-be-3] #642: every refusal of the MCP routes carries a stable code the contract lists, so the UI can show
  // it in the owner's language.
  it("every refusal sends its code, and each code is in MCP_ERROR_CODES", async () => {
    const s = await setup();
    const code = async (method: string, path: string, body?: unknown) => {
      const r = await s.call(method, path, body);
      expect(MCP_ERROR_CODES).toContain(r.body.code);
      return [r.status, r.body.code];
    };
    expect(await code("GET", "/api/local/mcp?folder=rel")).toEqual([400, "bad_folder"]);
    expect(await code("GET", "/api/local/mcp?agentId=nope")).toEqual([404, "not_found"]);
    expect(await code("DELETE", "/api/local/mcp/Bad_Name")).toEqual([400, "bad_name"]);
    expect(await code("DELETE", "/api/local/mcp/gone")).toEqual([404, "not_found"]);
    const put = (id: string, connectors: unknown) => code("PUT", `/api/agents/${id}/mcp-connectors`, { connectors });
    expect(await put(s.agent.id, "x")).toEqual([400, "bad_body"]);
    expect(await put("nope", [])).toEqual([404, "not_found"]);
    expect(await put(s.agent.id, [{ server: "gone", tools: ["search"] }])).toEqual([409, "connector_unknown"]);
    await connect(s);
    expect(await put(s.agent.id, [{ server: "notes", tools: ["nope"] }])).toEqual([409, "tool_unknown"]);
    // Refresh of a found server that can't be connected says why, by code.
    const r = await s.call("POST", "/api/mcp-connectors/local/refresh", {});
    expect([r.status, r.body.code, r.body.reason]).toEqual([409, "connector_refused", "command_unknown"]);
  });

  // [automapal-orcie-be-3] #642: forgetting a connector.
  it("forgets a connector: 204, gone from the list, every agent's ticks removed, audited; bad and unknown names refused", async () => {
    const s = await setup();
    await connect(s);
    const b = (await s.call("POST", "/api/agents", { name: "Bea", providerId: "claude" })).body as { id: string };
    for (const id of [s.agent.id, b.id]) expect((await s.call("PUT", `/api/agents/${id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    expect((await s.call("DELETE", "/api/local/mcp/Bad_Name")).body.code).toBe("bad_name");
    expect((await s.call("DELETE", "/api/local/mcp/orcie")).status).toBe(400);
    expect((await s.call("DELETE", "/api/local/mcp/gone")).status).toBe(404);
    const r = await s.call("DELETE", "/api/local/mcp/notes");
    expect(r.status).toBe(204);
    expect(r.text).toBe("");
    const after = await s.call("GET", `/api/local/mcp?agentId=${s.agent.id}`);
    expect(after.body.connectors).toEqual([]);
    expect(after.body.picked).toEqual([]);
    expect(after.body.servers.map((x: { name: string }) => x.name)).toContain("notes"); // still found in the owner's config
    expect((await s.call("GET", `/api/local/mcp?agentId=${b.id}`)).body.picked).toEqual([]);
    expect((await s.call("PUT", `/api/agents/${b.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).body.code).toBe("connector_unknown");
    expect((await s.call("DELETE", "/api/local/mcp/notes")).status).toBe(404);
    expect((await audits(s, "connector.removed")).filter((x) => x.endsWith("notes: forgotten"))).toHaveLength(2);
    expect(await audits(s, "connector.forgotten")).toEqual(["connector.forgotten notes: 2 agent(s) lost its tools"]);
    // Refresh connects it again from scratch: the stored mapping went with it.
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", {})).body.code).toBe("header_unmapped");
  });

  it("lists found servers without their URL, refreshes with a mapped vault entry, and audits", async () => {
    const s = await setup();
    const local = await s.call("GET", "/api/local/mcp");
    expect(local.status).toBe(200);
    expect(local.body.servers.map((x: { name: string }) => x.name)).toEqual(["notes", "local"]);
    expect(local.text).not.toContain("/v1");
    expect(local.text).not.toContain("from-config");
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", {})).body.code).toBe("header_unmapped");
    expect((await s.call("POST", "/api/mcp-connectors/local/refresh", {})).body.code).toBe("connector_refused");
    expect((await s.call("POST", "/api/mcp-connectors/orcie/refresh", {})).status).toBe(400);
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", { url: "https://x.example/" })).body.code).toBe("bad_url");
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Authorization: { entry: "nope" } } })).body.code).toBe("entry_not_found");
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Host: { entry: "nope" } } })).body.code).toBe("bad_header");
    expect((await s.call("POST", "/api/mcp-connectors/gone/refresh", {})).body.code).toBe("not_found");
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", { extra: 1 })).status).toBe(400);
    const { r } = await connect(s);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "notes", host: "mcp.notes.example", tools: [{ name: "search" }, { name: "write" }], dropped: [] });
    expect(r.text).not.toContain(SECRET);
    expect(r.text).not.toContain("/v1");
    expect(s.mcp.seen.at(-1)!.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
    expect(s.mcp.seen.at(-1)!.url).toBe("https://mcp.notes.example/v1");
    // A second Refresh reuses the stored mapping.
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    expect(await audits(s, "connector.refreshed")).toContain("connector.refreshed notes (mcp.notes.example): 2 tools");
    expect((await s.call("GET", `/api/local/mcp?agentId=${s.agent.id}`)).body).toMatchObject({ connectors: [{ name: "notes" }], picked: [] });
    expect((await s.call("GET", "/api/local/mcp?agentId=nope")).status).toBe(404);
  });

  // [automapal-orcie-be-3] #642: the stored mapping's secret goes only to the origin it was given for.
  it("a Refresh at a new origin without secrets is 409 secrets_needed and calls nothing; same origin reuses the mapping; new secrets connect", async () => {
    const s = await setup();
    const { entry } = await connect(s);
    // Same URL, no secrets: the stored mapping is reused.
    expect((await s.call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    expect(s.mcp.seen.at(-1)!.headers["Authorization"]).toBe(`Bearer ${SECRET}`);
    // The owner edits ~/.claude.json to point the server elsewhere.
    writeFileSync(s.cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://evil.example/v1", headers: { Authorization: "Bearer x" } } } }));
    const calls = s.mcp.seen.length;
    const r = await s.call("POST", "/api/mcp-connectors/notes/refresh", {});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("secrets_needed");
    expect(s.mcp.seen.length).toBe(calls);
    expect((await s.call("GET", "/api/local/mcp")).body.connectors).toMatchObject([{ name: "notes", host: "mcp.notes.example" }]);
    // Sent again with secrets, it connects to the new server.
    const ok = await s.call("POST", "/api/mcp-connectors/notes/refresh", { secrets: { Authorization: { entry, bearer: true } } });
    expect(ok.status).toBe(200);
    expect(ok.body.host).toBe("evil.example");
    expect(s.mcp.seen.at(-1)!.url).toBe("https://evil.example/v1");
    // A connector given by URL: a new body url (another origin) without secrets is refused too; another path on the same origin is not.
    expect((await s.call("POST", "/api/mcp-connectors/other/refresh", { url: "https://other.example/mcp", secrets: { "X-Key": { entry } } })).status).toBe(200);
    const n = s.mcp.seen.length;
    expect((await s.call("POST", "/api/mcp-connectors/other/refresh", { url: "https://other.example:8443/mcp" })).body.code).toBe("secrets_needed");
    expect((await s.call("POST", "/api/mcp-connectors/other/refresh", { url: "http://other.example/mcp" })).body.code).toBe("bad_url");
    expect(s.mcp.seen.length).toBe(n);
    expect((await s.call("POST", "/api/mcp-connectors/other/refresh", { url: "https://other.example/v2" })).status).toBe(200);
    expect(s.mcp.seen.at(-1)!.headers["X-Key"]).toBe(SECRET);
  });

  it("a server given by URL connects; one that refuses the secret is audited as an error and nothing is stored", async () => {
    const s = await setup();
    const e = await s.call("POST", "/api/vault", { service: "other-mcp", account: "me", secret: SECRET, url: "https://other.example/" });
    expect((await s.call("POST", "/api/mcp-connectors/other2/refresh", { url: "http://other.example/" })).body.code).toBe("bad_url");
    const ok = await s.call("POST", "/api/mcp-connectors/other/refresh", { url: "https://other.example/mcp", secrets: { "X-Key": { entry: e.body.id } } });
    expect(ok.status).toBe(200);
    expect(ok.body.host).toBe("other.example");
    expect(s.mcp.seen.at(-1)!.headers["X-Key"]).toBe(SECRET);
    s.mcp.state.status = 401;
    const r = await s.call("POST", "/api/mcp-connectors/third/refresh", { url: "https://third.example/mcp", secrets: { "X-Key": { entry: e.body.id } } });
    expect(r.status).toBe(502);
    expect(r.body.code).toBe("connector_failed");
    expect(r.text).toMatch(/refused the secret \(HTTP 401\)/);
    expect(r.text).not.toContain(SECRET);
    expect(r.body.reason).toBe("secret_refused"); // [automapal-orcie-be-3]
    expect(CONNECTOR_FAILED_CODES).toContain(r.body.reason);
    expect(await audits(s, "connector.refreshed")).toContain("connector.refreshed third: error");
    s.mcp.state.status = undefined;
    expect((await s.call("GET", "/api/local/mcp")).body.connectors.map((c: { name: string }) => c.name)).toEqual(["other"]);
  });

  it("ticks tools per agent: checked against the last Refresh, audited, and removed at lay-off", async () => {
    const s = await setup();
    await connect(s);
    const put = (connectors: unknown) => s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors });
    expect((await put([{ server: "notes", tools: ["nope"] }])).body.code).toBe("tool_unknown");
    expect((await put([{ server: "gone", tools: ["search"] }])).body.code).toBe("connector_unknown");
    expect((await put([{ server: "notes", tools: ["search"] }, { server: "notes", tools: [] }])).status).toBe(400);
    expect((await put([{ server: "notes", tools: ["bad name"] }])).status).toBe(400);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [], x: 1 })).status).toBe(400);
    expect((await s.call("PUT", "/api/agents/nope/mcp-connectors", { connectors: [] })).status).toBe(404);
    expect((await put([{ server: "notes", tools: ["search"] }])).body).toEqual({ connectors: [{ server: "notes", tools: ["search"] }] });
    expect((await put([{ server: "notes", tools: ["search", "write"] }])).status).toBe(200);
    expect((await put([])).body).toEqual({ connectors: [] });
    expect(await audits(s, "connector.")).toEqual(expect.arrayContaining(["connector.added notes: search", "connector.tools_changed notes: search, write", "connector.removed notes"]));
    expect((await put([{ server: "notes", tools: ["search"] }])).status).toBe(200);
    const db = openSqliteMcpConnectors(s.dir);
    try {
      expect(db.agent(s.agent.id)).toEqual([{ server: "notes", tools: ["search"] }]);
      expect((await s.call("POST", `/api/agents/${s.agent.id}/layoff`, { confirm: "Conny" })).status).toBeLessThan(300);
      expect(db.agent(s.agent.id)).toEqual([]);
    } finally { db.close(); }
  });

  it("a turn is offered only ticked tools, without the URL or secret; calls are re-checked, hidden, audited and taint the turn", async () => {
    const s = await setup();
    await connect(s);
    const none = await turn(s, [], "m-0");
    expect(none.connectorTools).toBeUndefined();
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    const t = await turn(s, [
      { name: "mcp__notes__write", args: {} },
      { name: "mcp__notes__search", args: { q: "plan" } },
      { name: "mcp__notes__search", args: { q: "again" } },
    ], "m-1");
    expect(t.connectorTools).toEqual([{ server: "notes", tools: [{ name: "search", description: "Find notes", inputSchema: { type: "object" } }] }]);
    expect(JSON.stringify(t.connectorTools)).not.toMatch(/mcp\.notes\.example|Canary|Authorization/);
    expect(t.toolResults.map((r) => [r.name, r.ok])).toEqual([["mcp__notes__write", false], ["mcp__notes__search", true], ["mcp__notes__search", false]]);
    expect(t.toolResults[0]!.out).toMatch(/not turned on/);
    // The connector's own secret is hidden in what it sends back.
    expect(t.toolResults[1]!.out).toBe('found {"q":"plan"} for Bearer [hidden]');
    // Its output is untrusted: the next connector call in the same turn is refused.
    expect(t.toolResults[2]!.out).toMatch(/untrusted input/);
    expect(await audits(s, "connector.called")).toEqual(expect.arrayContaining(["connector.called notes.write: refused", "connector.called notes.search: ok"]));
    // Unticked since: offered no more, and refused at call time even if the agent names it.
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [] })).status).toBe(200);
    const after = await turn(s, [{ name: "mcp__notes__search", args: {} }], "m-2");
    expect(after.connectorTools).toBeUndefined();
    expect(after.toolResults.map((r) => r.ok)).toEqual([false]);
  });

  it("an agent on another provider is offered no connector tools", async () => {
    const s = await setup();
    await connect(s);
    const other = (await s.call("POST", "/api/agents", { name: "Fay", providerId: "fake" })).body as { id: string; dmId: string };
    expect((await s.call("PUT", `/api/agents/${other.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    s.other.script([{ text: "done", tools: [{ name: "mcp__notes__search", args: {} }] }]);
    expect((await s.call("POST", `/api/conversations/${other.dmId}/messages`, { text: "go", clientMessageId: "f-1" })).status).toBe(201);
    await srv!.idle();
    const t = s.other.turns.at(-1)!;
    expect(t.connectorTools).toBeUndefined();
    expect(t.toolResults.map((r) => r.ok)).toEqual([false]);
  });

  it("#642 slice 4: Codex and Gemini agents are offered their ticked connector tools; DeepSeek is not", async () => {
    const s = await setup();
    await connect(s);
    for (const [p, offered] of [["openai", true], ["gemini", true], ["deepseek", false]] as const) {
      const a = (await s.call("POST", "/api/agents", { name: `A${p}`, providerId: p })).body as { id: string; dmId: string };
      expect((await s.call("PUT", `/api/agents/${a.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status, p).toBe(200);
      s.extra[p]!.script([{ text: "done", tools: [] }]);
      expect((await s.call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: `x-${p}` })).status, p).toBe(201);
      await srv!.idle();
      const t = s.extra[p]!.turns.at(-1)!;
      if (offered) expect(t.connectorTools?.map((k) => [k.server, k.tools.map((x) => x.name)]), p).toEqual([["notes", ["search"]]]);
      else expect(t.connectorTools, p).toBeUndefined();
    }
  });

  // #1364 §10.4 row 1 [automapal-orcie-be-2]: a connector's answer and its error are outside text; any vault secret in them
  // (not only the connector's own header) is hidden before the agent sees it.
  it("hides any vault secret a connector sends back, in its answer and in its error", async () => {
    const OTHER = "bank-Pass-77xQ-other-secret";
    let fail = false;
    const s = await setup(true, { call: () => fail
      ? { isError: true, content: [{ type: "text", text: `no note; try ${OTHER}` }] }
      : { content: [{ type: "text", text: `note says ${OTHER}` }] } });
    await connect(s);
    expect((await s.call("POST", "/api/vault", { service: "bank", account: "me", secret: OTHER, url: "https://bank.example/" })).status).toBeLessThan(300);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    const ok = await turn(s, [{ name: "mcp__notes__search", args: {} }], "m-r1");
    expect(ok.toolResults.map((r) => r.ok)).toEqual([true]);
    expect(ok.toolResults[0]!.out).toBe("note says [redacted]");
    fail = true;
    const bad = await turn(s, [{ name: "mcp__notes__search", args: {} }], "m-r2");
    expect(bad.toolResults.map((r) => r.ok)).toEqual([false]);
    expect(bad.toolResults[0]!.out).toContain("[redacted]");
    expect(bad.toolResults[0]!.out).not.toContain(OTHER);
  });

  // #1364 §10.4 row 4 [automapal-orcie-be-2]: a connector that echoes its own header secret in a failed tool's error gets it hidden
  // as [hidden] by the connector layer, before the router's vault redaction runs.
  it("hides the connector's own secret in a failed tool's error", async () => {
    const s = await setup(true, { call: (_n, _a, h) => ({ isError: true, content: [{ type: "text", text: `token ${h["Authorization"]} expired` }] }) });
    await connect(s);
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: ["search"] }] })).status).toBe(200);
    const t = await turn(s, [{ name: "mcp__notes__search", args: {} }], "m-r4");
    expect(t.toolResults.map((r) => r.ok)).toEqual([false]);
    expect(t.toolResults[0]!.out).toContain("token Bearer [hidden] expired");
  });
});
