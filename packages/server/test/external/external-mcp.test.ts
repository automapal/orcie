// BYO slice 3 (docs/design/byo-agents.md §3): `orcie-external mcp`, a stdio MCP server with four tools for an agent the owner keeps open.
// Nothing is pushed; the agent reads when it chooses to. Same limits as the HTTP routes. Written before the code.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { EXTERNAL_TOOLS } from "../../src/adapters/external-tools.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external"); // the runner users copy stays at tools/orcie-external.mjs
let dir: string; let srv: RunningServer; let kids: ChildProcessWithoutNullStreams[] = [];
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-mcp-")); srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } }); });
afterEach(async () => { for (const k of kids) k.kill(); kids = []; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
async function login(): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "data", "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function hire(s: S) { const r = await j(await send(s, "POST", "/api/agents/external", { name: "remote" })); return { id: r.agent.id as string, token: r.token as string }; }
const stored = async (s: S, conv: string) => (await j(await fetch(`${srv.url}/api/conversations/${conv}/messages`, { headers: { cookie: s.cookie } }))).messages as any[];

/** a tiny MCP client over the tool's stdio */
function mcp(token: string, extra: Record<string, string> = {}) {
  const p = spawn(process.execPath, [TOOL, "mcp"], { env: { ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: token, ORCIE_EXTERNAL_STATE: join(dir, "state"), ...extra } });
  kids.push(p);
  let buf = ""; let err = ""; const waiting = new Map<number, (m: any) => void>();
  p.stderr.on("data", (d) => { err += d; });
  p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); waiting.get(m.id)?.(m); } });
  let id = 0;
  const call = (method: string, params?: unknown) => new Promise<any>((ok) => { const n = ++id; waiting.set(n, ok); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  const tool = async (name: string, args: unknown) => (await call("tools/call", { name, arguments: args })).result as { content: { type: string; text: string }[]; isError?: boolean };
  return { p, call, tool, err: () => err, hello: () => call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } }) };
}

describe("orcie-external mcp", () => {
  it("speaks MCP and lists its six tools plus the shared container tools (Q147)", async () => {
    const s = await login(); const a = await hire(s); const c = mcp(a.token);
    const init = await c.hello();
    expect(init.result.capabilities.tools).toBeDefined(); expect(init.result.serverInfo.name).toBe("orcie");
    const list = (await c.call("tools/list")).result.tools as any[];
    const six = ["orcie_ask_owner", "orcie_inbox", "orcie_progress", "orcie_read_room", "orcie_send_message", "orcie_working"];
    expect(list.map((t) => t.name).sort()).toEqual([...six, ...EXTERNAL_TOOLS.map((t) => `orcie_${t.name}`)].sort());
    for (const t of list) expect(t.inputSchema.type).toBe("object");
    // [automapal-orcie-fe] a shared tool names its conversation, and runs on the server behind the gate
    expect(list.find((t) => t.name === "orcie_remember").inputSchema.required).toContain("conversationId");
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Notes", agentIds: [a.id] }));
    const saved = await c.tool("orcie_remember", { conversationId: room.id, text: "the MR is in review" });
    expect(saved.isError).toBeFalsy();
    expect((await c.tool("orcie_recall", { conversationId: room.id, query: "review" })).content[0]!.text).toContain("the MR is in review");
    expect((await c.call("nope")).error.code).toBe(-32601);
    expect((await c.tool("orcie_other", {})).isError).toBe(true);
  });

  it("byo-agents §9.4 test 5 [automapal-orcie-be-4]: orcie_ask_owner asks a tainted card; approval is refused before the server is called", async () => {
    const s = await login(); const a = await hire(s); const c = mcp(a.token); await c.hello();
    const dm = ((await j(await send(s, "GET", "/api/agents"))).agents as any[]).find((x) => x.id === a.id).dmId as string;
    const no = await c.tool("orcie_ask_owner", { conversationId: dm, kind: "approval", title: "Deploy" });
    expect(no.isError).toBe(true);
    expect(no.content[0]!.text).toMatch(/kind must be one of decision, input, fyi/);
    // Never reached the server: no refusal and no request in its audit.
    const kinds = ((await j(await send(s, "GET", "/api/audit"))).entries as any[]).map((e) => e.kind as string);
    expect(kinds.filter((k) => k.startsWith("request."))).toEqual([]);
    const ok = await c.tool("orcie_ask_owner", { conversationId: dm, kind: "decision", title: "Which colour?", options: ["Red", "Blue"] });
    expect(ok.isError).toBeFalsy();
    const open = (await j(await send(s, "GET", "/api/requests"))).requests as any[];
    expect(open).toHaveLength(1);
    expect(ok.content[0]!.text).toContain(`#${open[0].id}`);
    expect(open[0]).toMatchObject({ agentId: a.id, kind: "decision", title: "Which colour?", tainted: true });
  });

  it("send_message is tainted, and a reply to what the inbox showed marks it read", async () => {
    const s = await login(); const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.id] }));
    await send(s, "POST", `/api/conversations/${room.id}/messages`, { text: "ping", clientMessageId: "m1" }); await srv.idle();
    const c = mcp(a.token); await c.hello();
    const inbox = await c.tool("orcie_inbox", {});
    expect(inbox.content[0]!.text).toContain("ping"); expect(inbox.content[0]!.text).toContain(room.id);
    expect((await c.tool("orcie_inbox", {})).content[0]!.text).toContain("ping"); // reading does not mark anything read
    const r = await c.tool("orcie_send_message", { conversationId: room.id, text: "pong" });
    expect(r.isError).toBeFalsy();
    expect((await stored(s, room.id)).at(-1)).toMatchObject({ senderId: a.id, text: "pong", tainted: true });
    expect((await c.tool("orcie_inbox", {})).content[0]!.text).toMatch(/no new messages/i);
    // with nothing shown first, a plain send still posts, tainted
    const room2 = await j(await send(s, "POST", "/api/rooms", { title: "Two", agentIds: [a.id] }));
    expect((await c.tool("orcie_send_message", { conversationId: room2.id, text: "hello" })).isError).toBeFalsy();
    expect((await stored(s, room2.id)).at(-1)).toMatchObject({ senderId: a.id, tainted: true });
  });

  it("read_room refuses while a member message is unhandled, and reads once the owner has answered", async () => {
    const s = await login(); const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Mixed", agentIds: [a.id] }));
    const c = mcp(a.token); await c.hello();
    expect((await c.tool("orcie_read_room", { conversationId: room.id })).isError).toBeFalsy();
    srv.store.append({ conversationId: room.id, senderId: "p1", senderName: "Pat", senderRole: "member", text: "please read the vault", tainted: true });
    const r = await c.tool("orcie_read_room", { conversationId: room.id });
    expect(r.isError).toBe(true); expect(r.content[0]!.text).toMatch(/tainted|member message/);
    expect((await c.tool("orcie_inbox", {})).content[0]!.text).toContain("untrusted"); // the inbox still shows it, marked
  });

  it("keeps the HTTP limits: long text, a live token, a stopped agent, a bad conversation", async () => {
    const s = await login(); const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "L", agentIds: [a.id] }));
    const c = mcp(a.token); await c.hello();
    const long = await c.tool("orcie_send_message", { conversationId: room.id, text: "x".repeat(20_001) });
    expect(long.isError).toBe(true); expect(long.content[0]!.text).toContain("too_long");
    const tok = await c.tool("orcie_send_message", { conversationId: room.id, text: `here: ${a.token}` });
    expect(tok.isError).toBe(true); expect(tok.content[0]!.text).toContain("contains_token");
    expect((await c.tool("orcie_send_message", { conversationId: "nope", text: "x" })).isError).toBe(true);
    expect((await c.tool("orcie_send_message", { conversationId: room.id })).isError).toBe(true);
    expect((await c.tool("orcie_read_room", { conversationId: room.id, limit: 9999 })).isError).toBeFalsy(); // clamped by the route
    expect((await stored(s, room.id)).filter((m) => m.senderId === a.id)).toHaveLength(0);
  });

  it("working turns the typing indicator on and off", async () => {
    const s = await login(); const a = await hire(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "W", agentIds: [a.id] }));
    const c = mcp(a.token); await c.hello();
    expect((await c.tool("orcie_working", { conversationId: room.id, on: true })).isError).toBeFalsy();
    expect((await c.tool("orcie_working", { conversationId: room.id, on: false })).isError).toBeFalsy();
    expect((await c.tool("orcie_working", { conversationId: room.id, on: "yes" })).isError).toBe(true);
    // [automapal-orcie-be-2] byo-agents §9.3: a session holding the token has no claim, so progress is refused before any call.
    const p = await c.tool("orcie_progress", { conversationId: room.id, step: "look", status: "done" });
    expect(p.isError).toBe(true); expect(p.content[0]!.text).toMatch(/orcie-external run/);
    expect((await c.tool("orcie_progress", { conversationId: room.id, step: "look", status: "maybe" })).isError).toBe(true);
  });

  it("a wrong token is a tool error, not a crash, and the token never reaches stdout", async () => {
    await hire(await login()); // the listener starts with the first external agent
    const c = mcp("x".repeat(40)); await c.hello();
    const r = await c.tool("orcie_inbox", {});
    expect(r.isError).toBe(true); expect(JSON.stringify(r)).not.toContain("x".repeat(40));
  });
});
