// #223 [automapal-orcie-be]: two local servers paired as peers on loopback, each with a fake-provider agent in one shared room.
// The host's owner speaks; each side's own agent answers, and each answer reaches the other side as a peer line. When either agent
// next reads the room, the other side's agent is tagged `agent:remote "<name> (<org>)"`, never as a bare name or as `user`.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// Two real instances, 2FA owner sign-in each, a real TLS pairing and a shared room before anything is checked (as c4-guest-turn).
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d223e-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const ctl = (path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${token()}` } }))).turns as any[];
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, dir, call, get, ctl, turns, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
const msgs = async (x: I, cid: string) => (await x.get(`/api/conversations/${cid}/messages?limit=200`)).messages as any[];

/** `a` makes a code on loopback, `b` accepts it, both owners confirm the fingerprint; retries a handshake that timed out under load. */
async function pair(a: I, b: I) {
  for (let tries = 1; ; tries++) {
    const code = await j(await a.call("POST", "/api/peers/codes", {}));
    const r = await b.call("POST", "/api/peers/accept", { code: code.code });
    if (r.status === 502 && tries < 3 && (await peersOf(a)).length === 0 && (await peersOf(b)).length === 0) continue;
    expect(r.status).toBe(200);
    break;
  }
  await until(async () => (await peersOf(a))[0]?.connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string };
}

describe("#223 [automapal-orcie-be]: a shared room between two paired servers on loopback", () => {
  it("each side's agent answers the host owner, and each sees the other's answer tagged agent:remote with its org", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    const aAgent = ((await a.get("/api/agents")).agents as any[])[0], bAgent = ((await b.get("/api/agents")).agents as any[])[0];
    expect(aAgent.providerId).toBe("fake"); expect(bAgent.providerId).toBe("fake");
    // Alpha hosts the room with its agent and shares it; Beta's owner accepts and adds Beta's agent to the mirror.
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Plan", agentIds: [aAgent.id] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
    const pending = async () => (await b.get("/api/peers/rooms/pending")).pending as any[];
    await until(async () => (await pending()).length === 1);
    expect((await b.call("POST", `/api/peers/rooms/pending/${(await pending())[0].id}/answer`, { accept: true })).status).toBe(200);
    const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
    await until(async () => !!(await mirrorOf()));
    const mirror = await mirrorOf();
    expect((await b.call("POST", `/api/conversations/${mirror.id}/mirror/agents`, { agentId: bAgent.id })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);

    // Round 1: the host owner speaks. Both agents answer (the fake provider echoes), each on its own server.
    await a.ctl("/api/test/script", { replies: [{ text: "Alpha agent here" }, { text: "Alpha again" }] });
    await b.ctl("/api/test/script", { replies: [{ text: "Beta agent here" }, { text: "Beta again" }] });
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "round one", clientMessageId: "r1" })).status).toBeLessThan(300);
    // Host side: its own agent's line, and Beta's agent's answer as a tainted peer line stamped with Beta's org.
    await until(async () => { const m = await msgs(a, rid); return m.some((x) => x.text === "Alpha agent here") && m.some((x) => x.text === "Beta agent here"); });
    const hostLines = await msgs(a, rid);
    expect(hostLines.find((m) => m.text === "Alpha agent here")).toMatchObject({ senderId: aAgent.id, senderRole: "agent" });
    expect(hostLines.find((m) => m.text === "Beta agent here")).toMatchObject({ senderId: "remote", senderRole: "agent", senderName: bAgent.name, senderOrg: "Beta", tainted: true });
    // Guest side: its own agent's line, and Alpha's agent's answer mirrored as a peer line with Alpha's org.
    await until(async () => { const m = await msgs(b, mirror.id); return m.some((x) => x.text === "Alpha agent here") && m.some((x) => x.text === "Beta agent here"); });
    const guestLines = await msgs(b, mirror.id);
    expect(guestLines.find((m) => m.text === "Beta agent here")).toMatchObject({ senderId: bAgent.id, senderRole: "agent" });
    expect(guestLines.find((m) => m.text === "Alpha agent here")).toMatchObject({ senderId: "remote", senderRole: "agent", senderName: aAgent.name, senderOrg: "Alpha" });

    // Alpha's answer reaching the mirror wakes Beta's agent once more; let that settle before round 2.
    for (let i = 0; i < 3; i++) { await a.srv.idle(); await b.srv.idle(); await new Promise((r) => setTimeout(r, 100)); }

    // Round 2: the host owner speaks again. Each agent's turn now reads the other side's round-1 answer, tagged agent:remote.
    const aBefore = (await a.turns()).length, bBefore = (await b.turns()).length;
    expect((await a.call("POST", `/api/conversations/${rid}/messages`, { text: "round two", clientMessageId: "r2" })).status).toBeLessThan(300);
    await until(async () => (await a.turns()).slice(aBefore).some((t) => t.prompt.includes("round two")) && (await b.turns()).slice(bBefore).some((t) => t.prompt.includes("round two")));
    const aPrompt = (await a.turns()).slice(aBefore).find((t) => t.prompt.includes("round two")).prompt as string;
    const bPrompt = (await b.turns()).slice(bBefore).find((t) => t.prompt.includes("round two")).prompt as string;
    const line = (p: string, text: string) => p.split("\n").find((l) => l.includes(text)) ?? "";
    expect(line(aPrompt, "Beta agent here")).toContain(`agent:remote "${bAgent.name} (Beta)"`);
    expect(line(bPrompt, "Alpha agent here")).toContain(`agent:remote "${aAgent.name} (Alpha)"`);
    for (const l of [line(aPrompt, "Beta agent here"), line(bPrompt, "Alpha agent here")]) expect(l).not.toMatch(/^\s*\S*\s*user\b/);
    // Each side's own agent is not tagged remote on its own server.
    expect(line(aPrompt, "Alpha agent here")).not.toContain(":remote");
    expect(line(bPrompt, "Beta agent here")).not.toContain(":remote");
  });
});
