// #1659 slice 4 [automapal-orcie-be] (docs/design/d1659-agent-sharing.md §9, §12, §14, §15 item 4): withdrawing a share.
// Queued work from a requester who no longer talks to the agent is withdrawn, an open claim is stopped on its next renewal,
// the requester is told in the conversation, and a room the agent no longer passes §6's add rule in loses the agent.
// On main a withdrawn share leaves the queued items in the inbox, a claim renews, and nothing is said or removed.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { EXTERNAL_LIMITS } from "@orcie/contract";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type P = S & { id: string };
type Msg = { seq: number; text: string; senderRole: string; noticeReason?: string; noticeParams?: Record<string, string> };
const j = (r: Response) => r.json() as Promise<any>;
const g = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1659s4-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1659s4k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  const owner = await ownerSession(srv.url, dir, true);
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string, rooms: string[] = []): Promise<P> => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))) as { csrfToken: string }).csrfToken;
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!.id;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms })).status).toBe(200);
    return { cookie, csrf, id };
  };
  const r = await call(owner, "POST", "/api/agents/external", { name: "Ada" });
  expect(r.status).toBe(201);
  const b = await j(r);
  const ada = { id: b.agent.id as string, dmId: b.agent.dmId as string, token: b.token as string };
  const x = (method: string, path: string, body?: unknown) =>
    fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${ada.token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  /** Ada's runner: the inbox item for one conversation, or undefined. */
  const inbox = async (cid: string, wait = 2) => ((await j(await x("GET", `/inbox?wait=${wait}`))).conversations as any[]).find((c) => c.conversationId === cid);
  const put = (body: unknown) => call(owner, "PUT", `/api/agents/${ada.id}/sharing`, body);
  const share = (ben: P, see: boolean, talk: boolean, execute: boolean) => put({ people: [{ id: ben.id, ...g(see, talk, execute) }], rooms: [], workspace: null });
  const dmOf = async (s: S) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; title: string }>)
    .find((c) => c.kind === "member-dm" && c.title === "Ada");
  const post = (s: S, cid: string, text: string, n: string) => call(s, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: n });
  const messages = async (s: S, cid: string) => (await j(await call(s, "GET", `/api/conversations/${cid}/messages`))).messages as Msg[];
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, call, person, ada, x, inbox, put, share, dmOf, post, messages, audit };
}

describe("#1659 slice 4: revoking a share", () => {
  it("withdraws a requester's unclaimed items, tells them once, refuses their next post, and hands out nothing of theirs", async () => {
    const { person, ada, inbox, share, dmOf, post, messages, audit } = await boot();
    const ben = await person("ben@example.com");
    expect((await share(ben, true, true, false)).status).toBe(204);
    const dm = (await dmOf(ben))!;
    expect((await post(ben, dm.id, "one", "b1")).status).toBe(201);
    expect((await post(ben, dm.id, "two", "b2")).status).toBe(201);
    expect((await inbox(dm.id))?.messages.map((m: Msg) => m.text)).toEqual(["one", "two"]);

    // Talk is withdrawn (Ben keeps see, so he still reads the DM and the notice in it).
    expect((await share(ben, true, false, false)).status).toBe(204);
    expect(await audit("sharing.withdrawn")).toEqual([`${ada.id} 2 item(s) (person:${ben.id})`]);
    const lines = (await messages(ben, dm.id)).filter((m) => m.noticeReason === "sharing.revoked");
    expect(lines).toEqual([expect.objectContaining({ senderRole: "system", text: "Ada is no longer shared with you.", noticeParams: { agent: "Ada" } })]);
    const refused = await post(ben, dm.id, "three", "b3");
    expect([refused.status, (await j(refused)).code]).toEqual([403, "agent_not_shared"]);
    // §9.5: nothing of Ben's is handed out, now or after a wait; the claim route finds nothing either.
    expect(await inbox(dm.id, 0)).toBeUndefined();
    expect(await inbox(dm.id, 3)).toBeUndefined();

    // Shared again: the withdrawn items stay withdrawn; only what Ben says now is offered.
    expect((await share(ben, true, true, false)).status).toBe(204);
    expect((await post(ben, dm.id, "four", "b4")).status).toBe(201);
    expect((await inbox(dm.id))?.messages.map((m: Msg) => m.text)).toEqual(["four"]);
    // A second share edit that takes nothing away withdraws and says nothing more.
    expect((await share(ben, true, true, true)).status).toBe(204);
    expect(await audit("sharing.withdrawn")).toHaveLength(1);
    expect((await messages(ben, dm.id)).filter((m) => m.noticeReason === "sharing.revoked")).toHaveLength(1);
  });

  it("an open claim is told to stop on its next renewal, and its reply is kept back, not posted", async () => {
    const { person, x, share, dmOf, post, messages, inbox } = await boot();
    const ben = await person("ben@example.com");
    expect((await share(ben, true, true, false)).status).toBe(204);
    const dm = (await dmOf(ben))!;
    expect((await post(ben, dm.id, "please look", "b1")).status).toBe(201);
    const cl = await j(await x("POST", "/claim", { conversationId: dm.id }));
    expect(cl.claimId).toEqual(expect.any(String));
    expect((await x("POST", "/working", { conversationId: dm.id, on: true, claimId: cl.claimId })).status).toBe(200);

    expect((await share(ben, true, false, false)).status).toBe(204);
    const renew = await x("POST", "/working", { conversationId: dm.id, on: true, claimId: cl.claimId });
    expect([renew.status, (await j(renew)).code]).toEqual([409, "revoked"]);
    const reply = await x("POST", "/reply", { conversationId: dm.id, text: "here it is", claimId: cl.claimId });
    expect([reply.status, (await j(reply)).code]).toEqual([409, "revoked"]);
    expect((await messages(ben, dm.id)).map((m) => m.text)).not.toContain("here it is");
    // The batch is done with: nothing to claim again.
    expect(await inbox(dm.id, 0)).toBeUndefined();
    expect(await j(await x("POST", "/claim", { conversationId: dm.id }))).toMatchObject({ claimId: null, messages: [] });
  });

  // Lead follow-up #607 on PR 1781: a revoked claim that lapses without a renewal is not offered again; claim finishes it.
  // Cal's post in the same batch is not withdrawn, so without the revoked check the lapsed claim would come back with it.
  it("an open claim revoked and then left to lapse is not offered again: the next claim finishes it and starts a new one", async () => {
    const w = await boot();
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const advance = (ms: number) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ advanceMs: ms }) });
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    expect((await w.put({ people: [], rooms: [{ id: ops.id, ...g(true, true, false) }], workspace: null })).status).toBe(204);
    const ben = await w.person("ben@example.com", [ops.id]);
    const cal = await w.person("cal@example.com", [ops.id]);
    expect((await w.post(ben, ops.id, "@Ada from ben", "b1")).status).toBe(201);
    expect((await w.post(cal, ops.id, "@Ada from cal", "c1")).status).toBe(201);
    const cl = await j(await w.x("POST", "/claim", { conversationId: ops.id }));
    expect(cl.messages.map((m: Msg) => m.text)).toEqual(["@Ada from ben", "@Ada from cal"]);

    // Ben loses the room with no renewal after it, then the claim lapses.
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    expect((await advance(EXTERNAL_LIMITS.claimTtlMs + 1000)).ok).toBe(true);
    const next = await j(await w.x("POST", "/claim", { conversationId: ops.id }));
    expect(next.claimId).toEqual(expect.any(String));
    expect(next.claimId).not.toBe(cl.claimId);
    expect(next.messages.map((m: Msg) => m.text)).toEqual(["@Ada from cal"]);
    // The old claim is finished, not left open: a reply on it is refused.
    const reply = await w.x("POST", "/reply", { conversationId: ops.id, text: "late", claimId: cl.claimId });
    expect(reply.status).toBeGreaterThanOrEqual(400);
  });

  it("losing only execute re-marks unclaimed items discuss and withdraws nothing", async () => {
    const { person, inbox, share, dmOf, post, messages, audit } = await boot();
    const ben = await person("ben@example.com");
    expect((await share(ben, true, true, true)).status).toBe(204);
    const dm = (await dmOf(ben))!;
    expect((await post(ben, dm.id, "deploy it", "b1")).status).toBe(201);
    expect(await inbox(dm.id)).toMatchObject({ wakes: true, grant: "execute" });
    expect((await share(ben, true, true, false)).status).toBe(204);
    expect(await inbox(dm.id)).toMatchObject({ wakes: true, grant: "discuss", messages: [expect.objectContaining({ text: "deploy it" })] });
    expect(await audit("sharing.withdrawn")).toEqual([]);
    expect((await messages(ben, dm.id)).filter((m) => m.noticeReason === "sharing.revoked")).toEqual([]);
  });

  it("a room the agent no longer passes the add rule in loses it, with a room line and an audit; other rooms keep it", async () => {
    const { owner, call, person, ada, inbox, share, post, messages, audit } = await boot();
    const ops = await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] }));
    const quiet = await j(await call(owner, "POST", "/api/rooms", { title: "Quiet", agentIds: [ada.id] }));
    const ben = await person("ben@example.com", [ops.id]);
    expect((await share(ben, true, true, false)).status).toBe(204);
    expect((await post(ben, ops.id, "@Ada status?", "r1")).status).toBe(201);
    expect(await inbox(ops.id)).toMatchObject({ wakes: true });

    expect((await share(ben, true, false, false)).status).toBe(204);
    const room = await j(await call(owner, "GET", `/api/conversations/${ops.id}`));
    expect(room.conversation?.memberIds ?? room.memberIds).not.toContain(ada.id);
    const ms = await messages(owner, ops.id);
    expect(ms.filter((m) => m.noticeReason === "sharing.removed_from_room")).toEqual([expect.objectContaining({
      senderRole: "system", text: "Ada left this room: it is no longer shared here.", noticeParams: { agent: "Ada" } })]);
    expect(ms.filter((m) => m.noticeReason === "sharing.revoked")).toHaveLength(1);
    expect(await audit("room.agent_removed")).toEqual([`room ${ops.id}: agent ${ada.id} removed (unshared)`]);
    expect(await audit("sharing.withdrawn")).toEqual([`${ada.id} 1 item(s) (person:${ben.id})`]);
    // A room with no member reader passed before and passes now: Ada stays.
    const q = await j(await call(owner, "GET", `/api/conversations/${quiet.id}`));
    expect(q.conversation?.memberIds ?? q.memberIds).toContain(ada.id);
  });
  // Lead review on PR 1781: §9 covers revokes made outside the sharing PUT too.
  const claimed = async (w: Awaited<ReturnType<typeof boot>>, ben: P, cid: string) => {
    expect((await w.post(ben, cid, "@Ada please look", "p1")).status).toBe(201);
    const cl = await j(await w.x("POST", "/claim", { conversationId: cid }));
    expect(cl.claimId).toEqual(expect.any(String));
    expect((await w.post(ben, cid, "@Ada and this", "p2")).status).toBe(201);
    return cl.claimId as string;
  };
  const revoked = async (w: Awaited<ReturnType<typeof boot>>, ben: P, cid: string, claimId: string, n: number) => {
    expect(await w.audit("sharing.withdrawn")).toEqual([`${w.ada.id} ${n} item(s) (person:${ben.id})`]);
    const renew = await w.x("POST", "/working", { conversationId: cid, on: true, claimId });
    expect([renew.status, (await j(renew)).code]).toEqual([409, "revoked"]);
    expect((await w.messages(w.owner, cid)).filter((m) => m.noticeReason === "sharing.revoked")).toHaveLength(1);
  };

  it("the Policy API deleting the talk row withdraws as the sharing PUT does", async () => {
    const w = await boot();
    const ben = await w.person("ben@example.com");
    expect((await w.share(ben, true, true, false)).status).toBe(204);
    const dm = (await w.dmOf(ben))!;
    const claimId = await claimed(w, ben, dm.id);
    const rows = (await j(await w.call(w.owner, "GET", `/api/policies?principal=person:${ben.id}&resource=agent:${w.ada.id}`))).policies as Array<{ id: string; perm: string }>;
    const talk = rows.find((r) => r.perm === "agent.talk")!;
    expect((await w.call(w.owner, "DELETE", `/api/policies/${talk.id}`)).status).toBe(204);
    await revoked(w, ben, dm.id, claimId, 2);
    expect(await w.inbox(dm.id, 0)).toBeUndefined();
  });

  it("the Policy API adding a talk deny withdraws as the sharing PUT does", async () => {
    const w = await boot();
    const ben = await w.person("ben@example.com");
    expect((await w.share(ben, true, true, false)).status).toBe(204);
    const dm = (await w.dmOf(ben))!;
    const claimId = await claimed(w, ben, dm.id);
    expect((await w.call(w.owner, "POST", "/api/policies", { principal: `person:${ben.id}`, effect: "deny", perm: "agent.talk", resource: `agent:${w.ada.id}` })).status).toBe(201);
    await revoked(w, ben, dm.id, claimId, 2);
  });

  it("a person losing the room grant has their posts there withdrawn (access PUT, and removal from the room)", async () => {
    const w = await boot();
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    const ben = await w.person("ben@example.com", [ops.id]);
    expect((await w.share(ben, true, true, false)).status).toBe(204);
    const claimId = await claimed(w, ben, ops.id);
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    await revoked(w, ben, ops.id, claimId, 2);
    expect(await w.inbox(ops.id, 0)).toBeUndefined();

    const cy = await w.person("cy@example.com", [ops.id]);
    expect((await w.share(cy, true, true, false)).status).toBe(204);
    expect((await w.post(cy, ops.id, "@Ada from cy", "c1")).status).toBe(201);
    expect((await w.call(w.owner, "DELETE", `/api/rooms/${ops.id}/members/${cy.id}`)).status).toBe(204);
    expect(await w.audit("sharing.withdrawn")).toContain(`${w.ada.id} 1 item(s) (person:${cy.id})`);
  });

  // Lead review on PR 1781 (#8052): a room:<id> policy row and a member DM reached by an access PUT.
  it("the Policy API adding a read deny on room:<id> withdraws the queued items for that room's agent", async () => {
    const w = await boot();
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    const ben = await w.person("ben@example.com", [ops.id]);
    expect((await w.share(ben, true, true, false)).status).toBe(204);
    const claimId = await claimed(w, ben, ops.id);
    expect((await w.call(w.owner, "POST", "/api/policies", { principal: `person:${ben.id}`, effect: "deny", perm: "room.read", resource: `room:${ops.id}` })).status).toBe(201);
    await revoked(w, ben, ops.id, claimId, 2);
    expect(await w.inbox(ops.id, 0)).toBeUndefined();
  });

  it("an access PUT that drops an agent grant withdraws that agent's queued DM items and says so", async () => {
    const w = await boot();
    const ben = await w.person("ben@example.com");
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [], agents: [w.ada.id] })).status).toBe(200);
    const dm = (await w.dmOf(ben))!;
    expect(dm).toBeDefined();
    const claimId = await claimed(w, ben, dm.id);
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] })).status).toBe(200);
    await revoked(w, ben, dm.id, claimId, 2);
    expect((await w.messages(w.owner, dm.id)).filter((m) => m.noticeReason === "sharing.revoked")).toEqual([
      expect.objectContaining({ senderRole: "system", text: "Ada is no longer shared with you." })]);
    expect(await w.inbox(dm.id, 0)).toBeUndefined();
  });

  // Lead follow-up (#604): an agent reached only through the lost room, with no member DM with the person.
  it("an access PUT dropping the only room an agent is reached through withdraws its queued items there", async () => {
    const w = await boot();
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    // Shared with the room before Ben joins, and Ben never lists conversations, so no member DM is made for him.
    expect((await w.put({ people: [], rooms: [{ id: ops.id, ...g(true, true, false) }], workspace: null })).status).toBe(204);
    const ben = await w.person("ben@example.com", [ops.id]);
    const claimId = await claimed(w, ben, ops.id);
    const all = (await j(await w.call(w.owner, "GET", "/api/conversations"))).conversations as Array<{ kind: string }>;
    expect(all.filter((c) => c.kind === "member-dm")).toEqual([]);
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    await revoked(w, ben, ops.id, claimId, 2);
    expect(await w.inbox(ops.id, 0)).toBeUndefined();
  });
});
