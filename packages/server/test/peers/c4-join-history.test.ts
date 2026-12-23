// C4 test 5 (c4-rooms.md §9): history from before the join is never sent. Two real instances over a real pairing: the host's room has
// lines from before it is shared, and none of them reaches the guest's mirror or its agent's turn; lines after the join do.
// Author: automapal-orcie-be-3.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4h-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const ctlGet = (path: string) => fetch(`${srv.url}${path}`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } });
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, ctlGet, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const known = new Set((await peersOf(a)).map((p) => p.id));
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  const fresh = async () => (await peersOf(a)).find((p) => !known.has(p.id));
  await until(async () => (await fresh())?.connected === true);
  const pa = (await fresh())!, pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a)).find((p) => p.id === pa.id)?.state === "active" && (await peersOf(b)).find((p) => p.id === pb.id)?.state === "active");
  return pa.id as string;
}
const msgs = async (x: I, cid: string) => ((await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[]);
const texts = async (x: I, cid: string) => (await msgs(x, cid)).map((m) => m.text as string);
const turnsOf = async (x: I) => (await j(await x.ctlGet("/api/test/turns"))).turns as any[];
const mirrorOf = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
async function accept(g: I) {
  await until(async () => ((await g.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const id = ((await g.get("/api/peers/rooms/pending")).pending as any[])[0].id;
  expect((await g.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept: true })).status).toBe(200);
  await until(async () => !!(await mirrorOf(g)));
  return mirrorOf(g);
}

describe("C4 test 5: history before the join is never sent", () => {
  it("lines (owner and agent) from before the share reach neither the guest's mirror nor its agent's turn; lines after it do", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const aToB = await pair(a, b);
    const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [aAgent.id] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "BEFORE-JOIN secret plan", clientMessageId: "pre1" })).status).toBeLessThan(300);
    await until(async () => (await texts(a, rid)).some((t) => t.includes("echo: BEFORE-JOIN")));
    await a.srv.idle();

    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirror = await accept(b);
    expect((await texts(b, mirror.id)).filter((t) => t.includes("BEFORE-JOIN"))).toEqual([]);

    const bAgent = ((await b.get("/api/agents")).agents as any[])[0];
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "after the join", clientMessageId: "post1" })).status).toBeLessThan(300);
    await until(async () => (await b.audit("room.reply_sent")).length >= 1);
    await b.srv.idle();

    const seen = await texts(b, mirror.id);
    expect(seen.some((t) => t.includes("after the join"))).toBe(true);
    expect(seen.filter((t) => t.includes("BEFORE-JOIN"))).toEqual([]);
    const turns = await turnsOf(b);
    expect(turns.length).toBeGreaterThan(0);
    for (const t of turns) expect(t.prompt).not.toContain("BEFORE-JOIN");
    // The host still has its own history: nothing was deleted to keep it from the guest.
    expect((await texts(a, rid)).some((t) => t.includes("BEFORE-JOIN"))).toBe(true);
  });

  it("a second Orcie that joins later gets none of what the room said before it joined, including the first guest's replies", async () => {
    const a = await instance("Alpha"), b = await instance("Beta"), c = await instance("Gamma");
    const aToB = await pair(a, b);
    const aAgent = ((await a.get("/api/agents")).agents as any[])[0];
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [aAgent.id] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mb = await accept(b);
    const bAgent = ((await b.get("/api/agents")).agents as any[])[0];
    expect((await b.call("POST", `/api/conversations/${mb.id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "EARLY talk with Beta", clientMessageId: "e1" })).status).toBeLessThan(300);
    await until(async () => (await texts(a, rid)).some((t) => t.includes("echo: EARLY")) && (await b.audit("room.reply_sent")).length >= 1);
    await a.srv.idle(); await b.srv.idle();
    await until(async () => (await msgs(a, rid)).filter((m) => (m.text as string).includes("EARLY")).length >= 3); // owner line, A's echo, B's reply

    const aToC = await pair(a, c);
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToC })).status).toBe(200);
    const mc = await accept(c);
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "LATE hello Gamma", clientMessageId: "l1" })).status).toBeLessThan(300);
    await until(async () => (await texts(c, mc.id)).some((t) => t.includes("LATE hello Gamma")));
    expect((await texts(c, mc.id)).filter((t) => t.includes("EARLY"))).toEqual([]);
  });
});
