// #1659 slice 4 [automapal-orcie-be] (docs/design/d1659-agent-sharing.md §9, §12, §14, §15 item 4): withdrawing queued work.
// D3667 slice 2 [automapal-orcie-be-2] (§5, lead #9617): agent sharing is retired, so only the room-membership cases stay. A
// person who leaves a room has their queued items there withdrawn, and an open claim is stopped on its next renewal.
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
  const dmOf = async (s: S) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; title: string }>)
    .find((c) => c.kind === "member-dm" && c.title === "Ada");
  const post = (s: S, cid: string, text: string, n: string) => call(s, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: n });
  const messages = async (s: S, cid: string) => (await j(await call(s, "GET", `/api/conversations/${cid}/messages`))).messages as Msg[];
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, call, person, ada, x, inbox, dmOf, post, messages, audit };
}

describe("#1659 slice 4: losing a room withdraws queued work", () => {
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
    // D3667 §5: leaving a room takes no agent away, so no "no longer shared" line is posted.
    expect((await w.messages(w.owner, cid)).filter((m) => m.noticeReason === "sharing.revoked")).toEqual([]);
  };

  // Lead follow-up #607 on PR 1781: a revoked claim that lapses without a renewal is not offered again; claim finishes it.
  // Cal's post in the same batch is not withdrawn, so without the revoked check the lapsed claim would come back with it.
  it("an open claim revoked and then left to lapse is not offered again: the next claim finishes it and starts a new one", async () => {
    const w = await boot();
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const advance = (ms: number) => fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ advanceMs: ms }) });
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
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

  it("a person losing the room grant has their posts there withdrawn (access PUT, and removal from the room)", async () => {
    const w = await boot();
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    const ben = await w.person("ben@example.com", [ops.id]);
    const claimId = await claimed(w, ben, ops.id);
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    await revoked(w, ben, ops.id, claimId, 2);
    expect(await w.inbox(ops.id, 0)).toBeUndefined();

    const cy = await w.person("cy@example.com", [ops.id]);
    expect((await w.post(cy, ops.id, "@Ada from cy", "c1")).status).toBe(201);
    expect((await w.call(w.owner, "DELETE", `/api/rooms/${ops.id}/members/${cy.id}`)).status).toBe(204);
    expect(await w.audit("sharing.withdrawn")).toContain(`${w.ada.id} 1 item(s) (person:${cy.id})`);
  });

  // Lead follow-up (#604): an agent reached only through the lost room, with no member DM with the person.
  it("an access PUT dropping the only room an agent is reached through withdraws its queued items there", async () => {
    const w = await boot();
    const ops = await j(await w.call(w.owner, "POST", "/api/rooms", { title: "Ops", agentIds: [w.ada.id] }));
    // Ben never lists conversations, so no member DM is made for him.
    const ben = await w.person("ben@example.com", [ops.id]);
    const claimId = await claimed(w, ben, ops.id);
    const all = (await j(await w.call(w.owner, "GET", "/api/conversations"))).conversations as Array<{ kind: string }>;
    expect(all.filter((c) => c.kind === "member-dm")).toEqual([]);
    expect((await w.call(w.owner, "PUT", `/api/people/${ben.id}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    await revoked(w, ben, ops.id, claimId, 2);
    expect(await w.inbox(ops.id, 0)).toBeUndefined();
  });
});
