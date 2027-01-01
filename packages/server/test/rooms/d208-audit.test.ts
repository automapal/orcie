// #208 acceptance audit [automapal-orcie-fe], server side: the per-agent Stop in the activity status bar calls
// POST /api/agents/:id/stop for one agent. In a room where two agents are working, stopping one ends only its turn; the other
// keeps working and its reply lands. The route is the owner's (or the agent's manager's, #1317); the web shows Stop to the owner only. The web half is apps/web/test/chat/d208-audit.test.tsx.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const dirs: string[] = []; const servers: RunningServer[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await s.stop(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;
const until = async (f: () => Promise<boolean> | boolean, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } if (await f()) return; throw new Error("timed out"); };

async function instance() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-208-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  servers.push(srv);
  const service = { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` };
  const login = async (as: Record<string, string>) => {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: service, body: JSON.stringify(as) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
    return (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  };
  const ctl = (path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: service, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: service }))).turns as Array<{ agentId: string; prompt: string }>;
  const owner = await login({ as: "owner" });
  const status = async (id: string) => ((await j(await owner("GET", "/api/agents"))).agents as Array<{ id: string; status: string }>).find((a) => a.id === id)?.status;
  return { srv, owner, login, ctl, turns, status };
}

describe("#208 audit (server): Stop one agent in the activity status bar", () => {
  it("in a room with two working agents, stopping one ends only its turn; the other keeps working and replies", async () => {
    const x = await instance();
    const bo = x.srv.store.createAgent({ name: "Bo", providerId: "fake", model: "fake-default" });
    const room = x.srv.store.createRoom({ title: "Plan", agentIds: ["echo", bo.id] });
    if (room === "no-agent") throw new Error("room");
    // Each agent's turn runs a held tool, so both are working at once until the test releases them.
    for (const [agentId, text] of [["echo", "echo done"], [bo.id, "bo done"]] as const) {
      expect((await x.ctl("/api/test/script", { agentId, replies: [{ text, tools: [{ name: "Bash", args: {}, hold: true }] }] })).status).toBe(200);
    }
    expect((await x.owner("POST", `/api/conversations/${room.id}/messages`, { text: "@Echo @Bo both of you, please", clientMessageId: "d208-1" })).status).toBe(201);
    await until(async () => { const t = await x.turns(); return t.some((u) => u.agentId === "echo") && t.some((u) => u.agentId === bo.id); });
    await until(async () => (await x.status("echo")) === "working" && (await x.status(bo.id)) === "working");
    const r = await x.owner("POST", `/api/agents/${bo.id}/stop`, {});
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual({ stopped: true });
    await until(async () => (await x.status(bo.id)) !== "working");
    expect(await x.status("echo"), "the other agent keeps working").toBe("working");
    await x.ctl("/api/test/release");
    await x.srv.idle();
    const msgs = (await j(await x.owner("GET", `/api/conversations/${room.id}/messages`))).messages as Array<{ senderId?: string; text: string }>;
    expect(msgs.map((m) => m.text)).toContain("echo done");
    expect(msgs.map((m) => m.text)).not.toContain("bo done");
  });

  it("the stop is the owner's (or the agent's manager's, #1317): a member who does not manage it is refused and the agent keeps working", async () => {
    const x = await instance();
    const member = await x.login({ as: "person", email: "m208@example.com" });
    // An approved member who can send, so the refusal is the "not managed" check, not the pending gate.
    const pid = ((await j(await x.owner("GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === "m208@example.com")!.id;
    expect((await x.owner("POST", `/api/people/${pid}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    expect((await x.ctl("/api/test/script", { agentId: "echo", replies: [{ text: "still here", tools: [{ name: "Bash", args: {}, hold: true }] }] })).status).toBe(200);
    expect((await x.owner("POST", "/api/conversations/dm-echo/messages", { text: "long job", clientMessageId: "d208-2" })).status).toBe(201);
    await until(async () => (await x.status("echo")) === "working");
    const r = await member("POST", "/api/agents/echo/stop", {});
    expect([403, 404]).toContain(r.status);
    expect(await x.status("echo")).toBe("working");
    await x.ctl("/api/test/release");
    await x.srv.idle();
    const msgs = (await j(await x.owner("GET", "/api/conversations/dm-echo/messages"))).messages as Array<{ text: string }>;
    expect(msgs.map((m) => m.text)).toContain("still here");
  });
});
