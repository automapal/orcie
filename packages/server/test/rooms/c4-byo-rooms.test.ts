// byo-agents §9.6 [automapal-orcie-be-2]: a bring-your-own agent in a room another Orcie hosts, over real HTTP and a real pairing.
// Opt-in on the guest's side (the agent starts with "Don't add to shared rooms" on), consent on the host's side (its owner accepts the
// ask before the agent is a member), "discuss" by default on the inbox, and "execute" as a separate local, owner-only grant that a
// removal drops. Written before the code: every test here fails on main.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, enroll = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4byo-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 }, external: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  const x = (token: string, path: string) => fetch(`${srv.externalUrl}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { srv, dir, call, get, audit, x };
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
/** A (host) shares a room with B (guest); B accepts; B hires a bring-your-own agent. */
async function setup(guestTwoStep = true) {
  const a = await instance("Alpha"), b = await instance("Beta", guestTwoStep);
  const { aToB } = await pair(a, b);
  const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
  expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: aToB })).status).toBe(200);
  await until(async () => ((await b.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
  const inv = ((await b.get("/api/peers/rooms/pending")).pending as any[])[0];
  expect((await b.call("POST", `/api/peers/rooms/pending/${inv.id}/answer`, { accept: true })).status).toBe(200);
  const mirrorOf = async () => ((await b.get("/api/conversations")).conversations as any[]).find((c) => c.mirror);
  await until(async () => !!(await mirrorOf()));
  const mirror = (await mirrorOf()).id as string;
  const hired = await j(await b.call("POST", "/api/agents/external", { name: "Cody" }));
  return { a, b, rid, mirror, ext: hired.agent.id as string, token: hired.token as string };
}
// The external API rate-limits a tight loop, so waits use its own long poll (?wait=) instead of `until`.
const inboxFor = async (b: I, token: string, conv: string, wait = 0) => { const r = await j(await b.x(token, `/inbox?wait=${wait}`)); if (!r.conversations) throw new Error(JSON.stringify(r)); return (r.conversations as any[]).find((c) => c.conversationId === conv); };
const waitInbox = async (b: I, token: string, conv: string) => { for (let i = 0; i < 4; i++) { const it = await inboxFor(b, token, conv, 5); if (it) return it; } throw new Error("nothing in the inbox"); };
const post = (x: I, conv: string, text: string) => x.call("POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m-${Math.random().toString(36).slice(2)}` });

describe("byo-agents §9.6: a bring-your-own agent in a room another Orcie hosts", () => {
  it("test 1 and 2: offered only after the owner's opt-in; joins only on the host's accept; the inbox says discuss", async () => {
    const { a, b, rid, mirror, ext, token } = await setup();
    // Test 1: hired with "Don't add to shared rooms" on, so the add is refused and nothing reaches the host.
    expect((await b.get("/api/agents")).agents.find((x: any) => x.id === ext).sharedRooms).toBe(false);
    const no = await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext });
    expect(no.status).toBe(409);
    expect((await j(no)).code).toBe("agent_not_shareable");
    expect((await a.get(`/api/rooms/${rid}/external-agents`)).pending).toEqual([]);
    // The owner opts in: the add is sent as an ask, not a membership.
    expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
    await until(async () => ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[]).length === 1);
    const ask = ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[])[0];
    expect(ask.name).toBe("Cody (external, bring-your-own)");
    expect(ask.org).toBe("Beta");
    expect((await a.audit("room.external_ask")).length).toBe(1);
    // #7498: there is no accept/refuse UI yet (#1702), so the notice must not send the owner to one.
    await until(async () => ((await a.get(`/api/conversations/${rid}/messages`)).messages as any[]).some((m) => m.reason?.[0] === "room.external_ask" || /asks to join/.test(m.text ?? "")));
    const askLine = ((await a.get(`/api/conversations/${rid}/messages`)).messages as any[]).find((m) => /asks to join/.test(m.text ?? ""));
    expect(askLine.text).toBe("Cody (external, bring-your-own) (Beta) asks to join. It stays out of the room until the room's owner accepts it.");
    expect(await a.audit("room.agent_joined")).toEqual([]);
    // Before the accept, a host post reaches the room but never wakes the agent.
    await post(a, rid, "before the accept");
    await until(async () => ((await b.get(`/api/conversations/${mirror}/messages`)).messages as any[]).some((m) => m.text === "before the accept"));
    expect(await inboxFor(b, token, mirror)).toBeUndefined();
    // Bad answers: a bad body is 400, an unknown ask 404; the owner's routes on a mirror are 404.
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, accept: true })).status).toBe(400);
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: "nope", accept: true })).status).toBe(404);
    expect((await b.call("GET", `/api/rooms/${mirror}/external-agents`)).status).toBe(404);
    // The host accepts: now a member, and a host post shows in the inbox as discuss.
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: true })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    expect((await a.get(`/api/rooms/${rid}/external-agents`)).pending).toEqual([]);
    await post(a, rid, "after the accept");
    // (the inbox answers at once with the earlier post, its context now it is a member, so wait for this post to reach the mirror)
    await until(async () => ((await b.get(`/api/conversations/${mirror}/messages`)).messages as any[]).some((m) => m.text === "after the accept"));
    const item = await inboxFor(b, token, mirror);
    expect(item.grant).toBe("discuss");
    expect((item.messages as any[]).some((m) => m.text === "after the accept")).toBe(true);
    // A direct chat with the agent carries no grant.
    const dm = (await b.get("/api/agents")).agents.find((x: any) => x.id === ext).dmId as string;
    await post(b, dm, "hello");
    expect((await waitInbox(b, token, dm)).grant).toBeUndefined();
  });

  it("a refused ask adds nothing and is audited", async () => {
    const { a, b, rid, mirror, ext } = await setup();
    expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
    await until(async () => ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[]).length === 1);
    const ask = ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[])[0];
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: false })).status).toBe(200);
    expect((await a.audit("room.external_refused")).length).toBe(1);
    expect(await a.audit("room.agent_joined")).toEqual([]);
    expect((await a.get(`/api/rooms/${rid}/external-agents`)).pending).toEqual([]);
  });

  it("#7531: allowing tools (execute) needs the owner's second step on the server; discuss does not", async () => {
    const { a, b, rid, mirror, ext } = await setup(false);
    const grant = `/api/agents/${ext}/rooms/${mirror}/grant`;
    expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
    await until(async () => ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[]).length === 1);
    const ask = ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[])[0];
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: true })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    // The host audits the join, then tells this side in a frame: wait until the guest has it too (#595 [automapal-orcie-be]).
    await until(async () => (await b.call("GET", grant)).status === 200);
    const put = await b.call("PUT", grant, { grant: "execute" });
    expect(put.status).toBe(403);
    expect((await j(put)).code).toBe("2fa_setup_required");
    expect(await b.get(grant)).toEqual({ grant: "discuss" });
    expect(await b.audit("agent.external_grant")).toEqual([]);
    expect(await b.audit("owner.refused")).toEqual([`PUT /api/agents/:id/rooms/:roomId/grant needs_2fa`]);
    // Back to discuss takes nothing away, so it needs no second step.
    expect((await b.call("PUT", grant, { grant: "discuss" })).status).toBe(200);
  });

  it("test 4 and 6: execute is a local owner grant per room; a removal drops it, and a re-add starts at discuss", async () => {
    const { a, b, rid, mirror, ext, token } = await setup();
    const grant = `/api/agents/${ext}/rooms/${mirror}/grant`;
    // Not in the mirror yet: 404.
    expect((await b.call("GET", grant)).status).toBe(404);
    expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: true })).status).toBe(200);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
    await until(async () => ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[]).length === 1);
    const ask = ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[])[0];
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept: true })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 1);
    // The host audits the join, then tells this side in a frame: wait until the guest has it too (#595 [automapal-orcie-be]).
    await until(async () => (await b.call("GET", grant)).status === 200);

    expect(await b.get(grant)).toEqual({ grant: "discuss" });
    for (const bad of [{}, { grant: "all" }, { grant: "execute", extra: 1 }, []]) expect((await b.call("PUT", grant, bad)).status, JSON.stringify(bad)).toBe(400);
    const put = await b.call("PUT", grant, { grant: "execute" });
    expect(put.status).toBe(200);
    expect(await j(put)).toEqual({ grant: "execute" });
    expect(await b.audit("agent.external_grant")).toEqual([`${mirror}: execute`]);
    await post(a, rid, "go build it");
    expect((await waitInbox(b, token, mirror)).grant).toBe("execute");
    // Only for a bring-your-own agent in a mirror: a built-in agent, the agent's direct chat, or the host's own room is 404.
    const builtIn = ((await b.get("/api/agents")).agents as any[]).find((x) => x.id !== ext).id as string;
    expect((await b.call("GET", `/api/agents/${builtIn}/rooms/${mirror}/grant`)).status).toBe(404);
    const dm = (await b.get("/api/agents")).agents.find((x: any) => x.id === ext).dmId as string;
    expect((await b.call("GET", `/api/agents/${ext}/rooms/${dm}/grant`)).status).toBe(404);
    const aExt = (await j(await a.call("POST", "/api/agents/external", { name: "Hosty" }))).agent.id as string;
    expect((await a.call("GET", `/api/agents/${aExt}/rooms/${rid}/grant`)).status).toBe(404);

    // Test 6: removing it from the mirror drops the grant; a re-add (accepted again) starts at discuss.
    expect((await b.call("DELETE", `/api/conversations/${mirror}/mirror/agents/${ext}`)).status).toBeLessThan(300);
    expect((await b.call("GET", grant)).status).toBe(404);
    expect((await b.call("POST", `/api/conversations/${mirror}/mirror/agents`, { agentId: ext })).status).toBe(200);
    await until(async () => ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[]).length === 1);
    const again = ((await a.get(`/api/rooms/${rid}/external-agents`)).pending as any[])[0];
    expect((await a.call("POST", `/api/rooms/${rid}/external-agents/answer`, { peerId: again.peerId, agentRef: again.agentRef, accept: true })).status).toBe(200);
    await until(async () => (await a.audit("room.agent_joined")).length === 2);
    // The host audits the join, then tells this side in a frame: wait until the guest has it too (#595 [automapal-orcie-be]).
    await until(async () => (await b.call("GET", grant)).status === 200);
    expect(await b.get(grant)).toEqual({ grant: "discuss" });
    // Turning "Don't add to shared rooms" back on takes it out (the D119 confirm) and the grant goes with it.
    expect((await b.call("PUT", grant, { grant: "execute" })).status).toBe(200);
    expect((await b.call("PATCH", `/api/agents/${ext}`, { sharedRooms: false, confirmLeave: true })).status).toBe(200);
    expect((await b.call("GET", grant)).status).toBe(404);
  });
});
