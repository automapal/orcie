// D88a: a member who can send is answered by every agent in the rooms they were given (the per-agent grant no longer limits it),
// capped at MEMBER_ROOM_TURNS turns per member per room, all or nothing; the post then carries the one notice, never stored or streamed.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqlitePeople } from "../src/adapters/sqlite-people.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { memberReach, memberReachLine } from "../src/cli/member-reach.js";
import { MEMBER_ROOM_TURNS } from "@orcie/contract";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => r.json() as Promise<any>;
/** Written out, not imported: a change to the contract's text must fail here. */
const NOTICE = "You've reached this room's limit for now. Try again later.";
const HOUR = 60 * 60 * 1000;

/**
 * Owner; room "Two" with Echo and Quiet; room "Other" with Scout only. Mia: member, can send, rooms Two and Other, granted no agent.
 * Vic: viewer of Two.
 */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d88a-")); dirs.push(dir);
  const providers = createProviderRegistry(); providers.register(new FakeProvider("fake"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
  const owner = await login({ as: "owner" });
  const quiet = (await json(await call(owner, "POST", "/api/agents", { name: "Quiet", providerId: "fake" }))).id as string;
  const scout = (await json(await call(owner, "POST", "/api/agents", { name: "Scout", providerId: "fake" }))).id as string;
  const two = (await json(await call(owner, "POST", "/api/rooms", { title: "Two", agentIds: ["echo", quiet] }))).id as string;
  const other = (await json(await call(owner, "POST", "/api/rooms", { title: "Other", agentIds: [scout] }))).id as string;
  const person = async (email: string, access: Record<string, unknown>) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, access)).status).toBe(200);
    return p;
  };
  const mia = await person("mia@example.com", { role: "member", canSend: true, rooms: [two, other], agents: [] });
  const vic = await person("vic@example.com", { role: "viewer", canSend: false, rooms: [two], agents: ["echo"] });
  return { owner, mia, vic, two, other, quiet, scout };
}
const agentReplies = async (w: { owner: S }, room: string) =>
  ((await json(await call(w.owner, "GET", `/api/conversations/${room}/messages`))).messages as any[]).filter((m) => m.senderRole === "agent");
/** Mia's turns in a room within the hour, read from the server's own database. */
const turns = (w: { mia: S }, room: string) => { const p = openSqlitePeople(dir, "default", new Date()); try { return p.roomTurns(w.mia.id, room, new Date(), HOUR); } finally { p.close(); } };
const preload = (w: { mia: S }, room: string, n: number) => { const p = openSqlitePeople(dir, "default", new Date()); try { expect(p.takeRoomTurns(w.mia.id, room, n, new Date(), 200, HOUR)).toBe(true); } finally { p.close(); } };

describe("D88a: who answers a member", () => {
  it("a member with no agent grant is answered by every agent in the room; the turns are still tainted", async () => {
    const w = await world();
    const r = await call(w.mia, "POST", `/api/conversations/${w.two}/messages`, { text: "hello all", clientMessageId: "a1" });
    expect(r.status).toBe(201);
    await srv!.idle();
    const replies = await agentReplies(w, w.two);
    expect(new Set(replies.map((m) => m.senderId))).toEqual(new Set(["echo", w.quiet]));
    expect(replies.every((m) => m.tainted === true)).toBe(true);
    expect(turns(w, w.two)).toBe(2);
  });

  it("a viewer is answered by none: no agent answers them in the room view, and they cannot post", async () => {
    const w = await world();
    const c = await json(await call(w.vic, "GET", `/api/conversations/${w.two}`));
    expect(c.agents.length).toBe(2);
    expect(c.agents.every((a: any) => a.answersYou === false)).toBe(true);
    expect((await call(w.vic, "POST", `/api/conversations/${w.two}/messages`, { text: "@Echo hi", clientMessageId: "v1" })).status).toBe(403);
    await srv!.idle();
    expect(await agentReplies(w, w.two)).toEqual([]);
  });

  it("a post in one room never wakes another room's agent, even by name", async () => {
    const w = await world();
    expect((await call(w.mia, "POST", `/api/conversations/${w.two}/messages`, { text: "@Scout are you there?", clientMessageId: "x1" })).status).toBe(201);
    await srv!.idle();
    expect((await agentReplies(w, w.two)).some((m) => m.senderId === w.scout)).toBe(false);
    expect(await agentReplies(w, w.other)).toEqual([]);
  });
});

describe("D88a: the member's room limit", () => {
  it("is 200 agent turns per member per room per hour (owner 2026-12-08)", () => {
    expect(MEMBER_ROOM_TURNS).toEqual({ max: 200, windowMs: HOUR });
  });

  it("a message that fits exactly starts all its turns", async () => {
    const w = await world();
    preload(w, w.two, 198);
    const r = await json(await call(w.mia, "POST", `/api/conversations/${w.two}/messages`, { text: "both of you", clientMessageId: "f1" }));
    expect(r.notice).toBeUndefined();
    await srv!.idle();
    expect(new Set((await agentReplies(w, w.two)).map((m) => m.senderId))).toEqual(new Set(["echo", w.quiet]));
    expect(turns(w, w.two)).toBe(200);
  });

  it("over the limit no turn starts at all, the message is kept, the post carries the notice, and nothing is counted", async () => {
    const w = await world();
    preload(w, w.two, 199); // one turn would still fit; the message wants two
    const res = await call(w.mia, "POST", `/api/conversations/${w.two}/messages`, { text: "both of you", clientMessageId: "o1" });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.notice).toBe(NOTICE);
    expect(body.message.text).toBe("both of you");
    await srv!.idle();
    expect(await agentReplies(w, w.two)).toEqual([]);
    expect(turns(w, w.two)).toBe(199);
    const audit = ((await json(await call(w.owner, "GET", "/api/audit"))).entries as any[]).filter((e) => e.kind === "member.room_limit");
    expect(audit.length).toBe(1);
    // The notice is the sender's only: never stored in the room.
    const all = (await json(await call(w.owner, "GET", `/api/conversations/${w.two}/messages`))).messages as any[];
    expect(all.some((m) => m.text.includes("limit"))).toBe(false);
  });

  it("the limit is per room, and the owner is never capped", async () => {
    const w = await world();
    preload(w, w.two, 200);
    expect((await json(await call(w.mia, "POST", `/api/conversations/${w.two}/messages`, { text: "again", clientMessageId: "p1" }))).notice).toBe(NOTICE);
    expect((await json(await call(w.mia, "POST", `/api/conversations/${w.other}/messages`, { text: "hi scout", clientMessageId: "p2" }))).notice).toBeUndefined();
    const own = await json(await call(w.owner, "POST", `/api/conversations/${w.two}/messages`, { text: "owner here", clientMessageId: "p3" }));
    expect(own.notice).toBeUndefined();
    await srv!.idle();
    expect((await agentReplies(w, w.other)).length).toBeGreaterThan(0);
    expect(new Set((await agentReplies(w, w.two)).map((m) => m.senderId))).toEqual(new Set(["echo", w.quiet]));
  });
});

describe("D88a: the owner is never capped", () => {
  it("the owner's messages start more than 200 turns in one room within the hour, with no notice", async () => {
    const w = await world();
    for (let i = 0; i < 101; i++) { // 101 messages x 2 agents = 202 turns
      const r = await json(await call(w.owner, "POST", `/api/conversations/${w.two}/messages`, { text: `round ${i}`, clientMessageId: `own${i}` }));
      expect(r.notice, `message ${i}`).toBeUndefined();
      await srv!.idle();
    }
    const replies = await agentReplies(w, w.two);
    expect(replies.filter((m) => m.senderId === "echo" && m.text.includes("round 100")).length).toBeGreaterThan(0);
  });
});

describe("D88a: access without the agent list", () => {
  it("Edit access without `agents` saves and keeps the stored agent grants; unknown keys are still refused", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/people/${w.vic.id}/access`, { role: "member", canSend: true, rooms: [w.two] })).status).toBe(200);
    const vic = ((await json(await call(w.owner, "GET", "/api/people"))).people as any[]).find((p) => p.id === w.vic.id);
    expect(vic).toMatchObject({ role: "member", canSend: true });
    const p = openSqlitePeople(dir, "default", new Date());
    try { expect(p.grants(w.vic.id).agents).toEqual(["echo"]); } finally { p.close(); }
    expect((await call(w.owner, "PUT", `/api/people/${w.vic.id}/access`, { role: "member", canSend: true, rooms: [w.two], extra: 1 })).status).toBe(400);
    expect((await call(w.owner, "PUT", `/api/people/${w.vic.id}/access`, { role: "member", canSend: true })).status).toBe(400);
  });
});

describe("D88a: orcie doctor's member reach line", () => {
  it("counts the rooms and members that now reach agents they weren't given, with no names or ids", async () => {
    const w = await world();
    await srv!.stop(); srv = undefined;
    const r = memberReach(dir, "default")!;
    expect(r).toEqual({ rooms: 2, members: 1 }); // Mia, in Two (Echo, Quiet) and Other (Scout); Vic can't send
    const line = memberReachLine(r);
    expect(line.level).toBe("warn");
    for (const s of [w.mia.id, w.two, w.other, "Echo", "Scout", "mia"]) expect(JSON.stringify(line)).not.toContain(s);
    expect(memberReachLine({ rooms: 0, members: 0 }).level).toBe("ok");
    expect(memberReach(join(dir, "nope"), "default")).toBeUndefined();
  });
});
