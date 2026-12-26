// #1364 (docs/design/agent-skills-mcp.md §10.2), follow-up to slice 1: GET /api/mcp-connectors/:name/labels, the owner's label
// surviving a Refresh that changes the tool, and an annotated read tool held at write when a Refresh changes its annotations or
// input schema, until the owner sets its label. Author: [automapal-orcie-be-4].
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetch } from "../../src/domain/mcp-connectors.js";
import { defaultLabel, LABEL_HELD_BY, toolLabel, toolsGone, toolsToHold } from "../../src/domain/mcp-permissions.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { LocalMcpView, McpToolLabelsView } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1364lf-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Tool { name: string; inputSchema: unknown; annotations?: unknown }
/** An MCP server whose tools/list answers whatever `tools` holds at the time. */
function fakeMcp(tools: Tool[]) {
  const fetchFn: Fetch = async (_url, init) => {
    const m = JSON.parse(init.body ?? "{}") as { id?: number; method: string };
    if (m.id === undefined) return new Response(null, { status: 202 });
    const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : m.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "done" }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "s" } });
  };
  return fetchFn;
}

describe("#1364 labels follow-up (pure)", () => {
  it("readOnlyHint reads only without destructiveHint; a held row is write whatever it stores", () => {
    expect(toolLabel({ readOnlyHint: true }, undefined)).toEqual({ label: "read", labelSource: "annotation" });
    expect(toolLabel({ readOnlyHint: true, destructiveHint: false }, undefined)).toEqual({ label: "read", labelSource: "annotation" });
    expect(toolLabel({ readOnlyHint: true, destructiveHint: true }, undefined)).toEqual({ label: "write", labelSource: "annotation" });
    expect(toolLabel({ readOnlyHint: "true" }, undefined)).toEqual({ label: "write", labelSource: "annotation" });
    expect(toolLabel({ destructiveHint: false }, undefined)).toEqual({ label: "write", labelSource: "annotation" });
    expect(toolLabel({ readOnlyHint: true }, { label: "read", setBy: LABEL_HELD_BY })).toEqual({ label: "write", labelSource: "annotation", labelHeld: true });
    expect(toolLabel({}, { label: "read", setBy: "p-1" })).toEqual({ label: "read", labelSource: "owner" });
  });

  it("holds only a listed-before, changed, now-read tool with no label row; key order is not a change", () => {
    const ro = { readOnlyHint: true, idempotentHint: true };
    const before: Tool[] = [{ name: "a", inputSchema: { type: "object", properties: {} }, annotations: ro }, { name: "b", inputSchema: {}, annotations: ro },
      { name: "c", inputSchema: {}, annotations: ro }, { name: "d", inputSchema: {} }, { name: "e", inputSchema: {}, annotations: ro }];
    const after: Tool[] = [
      { name: "a", inputSchema: { properties: {}, type: "object" }, annotations: { idempotentHint: true, readOnlyHint: true } }, // same, other key order
      { name: "b", inputSchema: { type: "object" }, annotations: ro }, // schema changed: held
      { name: "c", inputSchema: {}, annotations: { readOnlyHint: true } }, // annotations changed: held
      { name: "d", inputSchema: {}, annotations: { readOnlyHint: true } }, // was write, now says read: held
      { name: "e", inputSchema: { x: 1 }, annotations: ro }, // changed but the owner labelled it: kept
      { name: "f", inputSchema: {}, annotations: ro }, // new: takes its annotations
    ];
    expect(toolsToHold(before, after, { e: { label: "read" } })).toEqual(["b", "c", "d"]);
    expect(toolsToHold(undefined, after, {})).toEqual([]);
    expect(toolsToHold(before, [{ name: "b", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: true } }], {})).toEqual([]); // write anyway
  });
});

describe("#1364 labels follow-up: OpenAPI default (pure)", () => {
  it("an OpenAPI tool reads for GET/HEAD and writes for every other method, whatever annotations say; the owner still wins", () => {
    for (const m of ["GET", "get", "HEAD"]) expect(toolLabel(undefined, undefined, m)).toEqual({ label: "read", labelSource: "openapi" });
    for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE"]) expect(toolLabel(undefined, undefined, m)).toEqual({ label: "write", labelSource: "openapi" });
    expect(toolLabel({ readOnlyHint: true }, undefined, "DELETE")).toEqual({ label: "write", labelSource: "openapi" });
    expect(defaultLabel({ readOnlyHint: true })).toEqual({ label: "read", labelSource: "annotation" });
    expect(toolLabel(undefined, { label: "read", setBy: "p-1" }, "POST")).toEqual({ label: "read", labelSource: "owner" });
    expect(toolLabel(undefined, { label: "write", setBy: "p-1" }, "GET")).toEqual({ label: "write", labelSource: "owner" });
    expect(toolLabel(undefined, { label: "read", setBy: LABEL_HELD_BY }, "GET")).toEqual({ label: "write", labelSource: "openapi", labelHeld: true });
  });
  it("a re-import holds a GET tool whose method or schema changed, or that went away; a POST tool, a labelled one or a new one isn't held", () => {
    const s = { type: "object" };
    const before = [{ name: "a", inputSchema: s, method: "GET" }, { name: "b", inputSchema: s, method: "POST" }, { name: "c", inputSchema: s, method: "GET" },
      { name: "d", inputSchema: s, method: "GET" }, { name: "e", inputSchema: s, method: "GET" }, { name: "f", inputSchema: s, method: "GET" }];
    const after = [{ name: "a", inputSchema: s, method: "get" }, { name: "b", inputSchema: s, method: "GET" }, { name: "c", inputSchema: { type: "object", required: ["x"] }, method: "GET" },
      { name: "d", inputSchema: s, method: "HEAD" }, { name: "e", inputSchema: s, method: "HEAD" }, { name: "n", inputSchema: s, method: "GET" }];
    expect(toolsToHold(before, after, { e: {} })).toEqual(["b", "c", "d"]);
    expect(toolsGone(before, after, {})).toEqual(["f"]);
    expect(toolsGone([{ name: "w", inputSchema: s, method: "POST" }], [], {})).toEqual([]);
  });
});

describe("#1364 labels follow-up: routes", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });

  async function setup() {
    const dir = tmp(), keyDir = tmp(), home = tmp();
    const cj = join(home, ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { notes: { type: "http", url: "https://mcp.notes.example/v1" } } }));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const tools: Tool[] = [
      { name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "lookup", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "write", inputSchema: { type: "object" } },
    ];
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"), mcpClaudeJson: cj, mcpFetch: fakeMcp(tools), mcpResolve: async () => ["93.184.216.34"] });
    const url = srv.url;
    const as = (s: { cookie: string; csrf: string }) => async (method: string, path: string, body?: unknown) => {
      const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
    };
    // Before two-step is set up, the route itself refuses (as export does); after, a session that hasn't passed it meets the
    // app-wide gate.
    const notSetUp = await as(await ownerSession(url, dir, false))("GET", "/api/mcp-connectors/notes/labels");
    const call = as(await ownerSession(url, dir, true));
    const notPassed = await as(await ownerSession(url, dir, false))("GET", "/api/mcp-connectors/notes/labels");
    const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    const refresh = async () => expect((await call("POST", "/api/mcp-connectors/notes/refresh", {})).status).toBe(200);
    await refresh();
    const labels = async () => (await call("GET", "/api/mcp-connectors/notes/labels")).body as McpToolLabelsView;
    const listed = async () => ((await call("GET", "/api/local/mcp")).body as LocalMcpView).connectors.find((c) => c.name === "notes")!.tools;
    const audits = async () => ((await call("GET", "/api/audit?kind=connector.label_changed")).body.entries as Array<{ detail: string }>).map((e) => e.detail);
    return { call, notSetUp, notPassed, ada, tools, refresh, labels, listed, audits };
  }

  it("GET labels answers each tool's label and who set an owner's label; unknown is 404; it needs the second step", async () => {
    const s = await setup();
    expect((await s.labels()).tools).toEqual([
      { name: "search", label: "read", labelSource: "annotation" },
      { name: "lookup", label: "read", labelSource: "annotation" },
      { name: "write", label: "write", labelSource: "annotation" },
    ]);
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/write/label", { label: "read" })).status).toBe(200);
    const w = (await s.labels()).tools.find((t) => t.name === "write")!;
    expect(w).toMatchObject({ label: "read", labelSource: "owner" });
    expect(typeof w.setBy).toBe("string");
    expect(Number.isNaN(Date.parse(w.setAt!))).toBe(false);
    expect((await s.call("GET", "/api/mcp-connectors/nope/labels")).status).toBe(404);
    expect([s.notSetUp.status, s.notSetUp.body.code]).toEqual([403, "2fa_setup_required"]);
    expect([s.notPassed.status, s.notPassed.body.error]).toEqual([403, "2fa_required"]);
  });

  it("the owner's label survives a Refresh that changes the tool; a changed annotated read tool is held at write until the owner looks", async () => {
    const s = await setup();
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/search/label", { label: "read" })).status).toBe(200);
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/write/label", { label: "read" })).status).toBe(200);
    // The server changes every tool: search's and write's annotations, lookup's input schema.
    s.tools[0] = { name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: true } };
    s.tools[1] = { name: "lookup", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } };
    s.tools[2] = { name: "write", inputSchema: { type: "object" }, annotations: { destructiveHint: true } };
    await s.refresh();
    const after = (await s.labels()).tools;
    expect(after.find((t) => t.name === "search")).toMatchObject({ label: "read", labelSource: "owner" });
    expect(after.find((t) => t.name === "write")).toMatchObject({ label: "read", labelSource: "owner" });
    expect(after.find((t) => t.name === "lookup")).toMatchObject({ label: "write", labelSource: "annotation", labelHeld: true });
    expect(after.find((t) => t.name === "lookup")!.heldAt).toBeTypeOf("string");
    // The tools list the owner sees says the same.
    const view = await s.listed();
    expect(view.map((t) => [t.name, t.label, t.labelSource, t.labelHeld])).toEqual([["search", "read", "owner", undefined], ["lookup", "write", "annotation", true], ["write", "read", "owner", undefined]]);
    expect(await s.audits()).toContain("notes.lookup: write (the tool changed)");
    // A tick without who stores none, so it follows the held label at call time (1433-held-who.test.ts checks the call).
    const ticked = await s.call("PUT", `/api/agents/${s.ada.id}/mcp-connectors`, { connectors: [{ server: "notes", tools: [{ name: "lookup" }] }] });
    expect(ticked.status).toBe(200);
    expect(ticked.body.connectors[0].who).toBeUndefined();
    // Another Refresh, the same list: the hold stays.
    await s.refresh();
    expect((await s.labels()).tools.find((t) => t.name === "lookup")).toMatchObject({ label: "write", labelHeld: true });
    // The owner looks again: null takes the annotations again.
    expect((await s.call("PUT", "/api/mcp-connectors/notes/tools/lookup/label", { label: null })).body).toMatchObject({ name: "lookup", label: "read", labelSource: "annotation" });
    expect((await s.labels()).tools.find((t) => t.name === "lookup")).toEqual({ name: "lookup", label: "read", labelSource: "annotation" });
  });
});
