// #229 security pass on the connected-agent routes. Author: automapal-orcie-be-3.
// A connected agent sends what it reads to a third-party service only our owner agreed to, so it never goes into a room shared
// with another Orcie (any path: add to a shared room, share a room it is in, a mirror of theirs). The routes also refuse a
// sign-in token that could break the outgoing header, a service name with control characters, and a hire over the caps.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { agentShareable } from "../../src/domain/shareable.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d229s-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, ...extra });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}
const connect = async (x: I, name = "svc") => {
  const r = await x.call("POST", "/api/connectors", { name, service: "Example", url: "https://agent.example.com/x", consent: true });
  expect(r.status).toBe(201);
  return (await j(r)).agent as { id: string; name: string };
};

describe("#229 security: a connected agent is never shareable [automapal-orcie-be-3]", () => {
  it("agentShareable refuses a connected agent with its own code, even with the switch on, before the switch's refusal", () => {
    const agents: Record<string, { name: string; providerId?: string; noSharedRooms?: boolean }> = { a: { name: "Ada", providerId: "claude" }, c: { name: "Svc", providerId: "connected" }, n: { name: "Bea", noSharedRooms: true } };
    const look = (id: string) => agents[id];
    expect(agentShareable(["a"], look)).toEqual({ ok: true });
    expect(agentShareable(["a", "c"], look)).toEqual({ ok: false, code: "connected_not_shareable", agent: "Svc" });
    expect(agentShareable(["n"], look)).toEqual({ ok: false, code: "agent_not_shareable", agent: "Bea" });
  });

  it("rooms of ours: sharing a room it is in, and adding it to a shared room, are 409 connected_not_shareable; nothing is shared or added", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const svc = await connect(a);
    const withSvc = (await j(await a.call("POST", "/api/rooms", { title: "With svc", agentIds: [svc.id], connectorConsent: [svc.id] }))).id as string;
    const s1 = await a.call("POST", `/api/conversations/${withSvc}/peers`, { peerId: aToB });
    expect(s1.status).toBe(409);
    const e1 = await j(s1);
    expect(e1).toMatchObject({ code: "connected_not_shareable", agent: svc.name });
    expect(e1.error).toContain("connected agent");
    expect((await a.get(`/api/conversations/${withSvc}`)).sharedWith).toBeUndefined();
    const shared = (await j(await a.call("POST", "/api/rooms", { title: "Shared", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${shared}/peers`, { peerId: aToB })).status).toBe(200);
    const add = await a.call("POST", `/api/rooms/${shared}/members`, { agentId: svc.id, consent: true });
    expect(add.status).toBe(409);
    expect(await j(add)).toMatchObject({ code: "connected_not_shareable", agent: svc.name });
    expect((await a.get(`/api/conversations/${shared}`)).memberIds).not.toContain(svc.id);
  });

  it("rooms shared with us: adding it to a mirror is 409 connected_not_shareable; nothing reaches the host", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const pend = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
    expect((await b.call("POST", `/api/peers/rooms/pending/${pend.id}/answer`, { accept: true })).status).toBe(200);
    await until(async () => !!(await mirrorOf()));
    const mirror = await mirrorOf();
    const svc = await connect(b);
    const r = await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: svc.id });
    expect(r.status).toBe(409);
    expect(await j(r)).toMatchObject({ code: "connected_not_shareable", agent: svc.name });
    expect((await b.get(`/api/conversations/${mirror.id}`)).mirror.agents).toEqual([]);
    expect(await a.audit("room.agent_joined")).toEqual([]);
  });
});

describe("#229 security: connector route inputs [automapal-orcie-be-3]", () => {
  it("sign-in refuses a token with CR/LF, spaces inside, or non-ASCII; nothing is stored and the status is unchanged", async () => {
    const a = await instance("Alpha");
    const svc = await connect(a);
    for (const token of ["abc\r\nX-Evil: 1", "abc def", "tök", "\u0000abc", "   "]) {
      expect((await a.call("POST", `/api/connectors/${svc.id}/signin`, { token })).status).toBe(400);
    }
    expect(await a.audit("connector.call")).toEqual([]);
    // Surrounding white space is trimmed, as before.
    expect((await a.call("POST", `/api/connectors/${svc.id}/signin`, { token: "  sk-live_ABC.123~xyz  " })).status).toBe(200);
  });

  it("add refuses a service name with control or format characters", async () => {
    const a = await instance("Alpha");
    for (const service of ["Ex\nample", "Ex\u0007ample", "Ex\u202eelpmax", "Ex\u2028ample"]) {
      expect((await a.call("POST", "/api/connectors", { name: "svc", service, url: "https://agent.example.com/x", consent: true })).status).toBe(400);
    }
    expect((await a.call("POST", "/api/connectors", { name: "svc", service: "Acme Agent (beta)", url: "https://agent.example.com/x", consent: true })).status).toBe(201);
  });

  it("add is inside the hire caps: with the workspace full it is 409 agent_limit, audited, and no agent is made", async () => {
    const probe = await instance("Probe");
    const n = ((await probe.get("/api/agents")).agents as any[]).length; // the agents a fresh instance starts with
    const a = await instance("Alpha", { hireCaps: { maxAgents: n + 1, perHour: 100 } });
    await connect(a, "one");
    const r = await a.call("POST", "/api/connectors", { name: "two", service: "Example", url: "https://agent.example.com/x", consent: true });
    expect(r.status).toBe(409);
    expect((await j(r)).code).toBe("agent_limit");
    expect(((await a.get("/api/agents")).agents as any[]).some((x) => x.name === "two")).toBe(false);
    expect((await a.audit("hire.refused")).length).toBe(1);
  });
});
