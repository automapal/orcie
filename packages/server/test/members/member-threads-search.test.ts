// #157 (spec 04 section 5b): member thread replies and member search reach. [automapal-orcie-be-3]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";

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

/** The owner, member mia granted "Open" (agent echo) and not "Secret" (also echo), with the given role. */
async function world(role: "member" | "viewer" = "member") {
  dir = mkdtempSync(join(tmpdir(), "orcie-mts-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const open = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
  const secret = (await json(await call(owner, "POST", "/api/rooms", { title: "Secret", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role, canSend: true, rooms: [open], agents: ["echo"] })).status).toBe(200);
  return { owner, mia, open, secret };
}
type W = Awaited<ReturnType<typeof world>>;
const ownerSays = async (w: W, cid: string, text: string, extra: Record<string, unknown> = {}) => {
  const r = await json(await call(w.owner, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: `o-${text.replace(/\W/g, "").slice(0, 24)}`, ...extra }));
  await srv!.idle();
  return r.message.seq as number;
};
const miaPosts = (w: W, cid: string, body: Record<string, unknown>) => call(w.mia, "POST", `/api/conversations/${cid}/messages`, body);
const miaLines = async (w: W, cid: string) => {
  const top = (await json(await call(w.owner, "GET", `/api/conversations/${cid}/messages`))).messages as any[];
  const replies: any[] = [];
  for (const m of top) replies.push(...((await json(await call(w.owner, "GET", `/api/conversations/${cid}/threads/${m.seq}`))).replies ?? []));
  return [...top, ...replies].filter((m) => m.senderId === w.mia.id);
};

describe("#157 a member replies in a thread", () => {
  it("the reply is stored under the parent, tainted, and the agent whose thread it is answers in the thread", async () => {
    const w = await world();
    await ownerSays(w, w.open, "what do you think");
    // Thread replies in a room wake the people involved (01.6): reply under echo's answer, so echo started the thread.
    const top = (await json(await call(w.owner, "GET", `/api/conversations/${w.open}/messages`))).messages as any[];
    const parent = top.find((m) => m.senderRole === "agent" && m.senderId === "echo").seq as number;
    const r = await miaPosts(w, w.open, { text: "i think yes", clientMessageId: "t1", parentSeq: parent });
    expect(r.status).toBe(201);
    const body = await json(r);
    expect(body.message).toMatchObject({ senderRole: "member", senderId: w.mia.id, parentSeq: parent });
    expect(body.message.tainted).toBeUndefined();
    await srv!.idle();
    const t = await json(await call(w.owner, "GET", `/api/conversations/${w.open}/threads/${parent}`));
    const mine = t.replies.find((m: any) => m.senderId === w.mia.id), answer = t.replies.find((m: any) => m.senderRole === "agent" && m.senderId === "echo");
    expect(mine).toMatchObject({ text: "i think yes", tainted: true });
    expect(answer).toBeDefined(); expect(answer.tainted).toBe(true); expect(answer.parentSeq).toBe(parent);
    // A reply to a reply goes under the top-level message.
    const deeper = await json(await miaPosts(w, w.open, { text: "and another", clientMessageId: "t2", parentSeq: mine.seq }));
    expect(deeper.message.parentSeq).toBe(parent);
    await srv!.idle();
  });

  it("replies count in the same 20 a minute as top-level posts", async () => {
    const w = await world();
    const parent = await ownerSays(w, w.open, "count me");
    for (let i = 0; i < 19; i++) expect((await miaPosts(w, w.open, { text: `top ${i}`, clientMessageId: `r${i}` })).status).toBe(201);
    expect((await miaPosts(w, w.open, { text: "reply 20", clientMessageId: "r19", parentSeq: parent })).status).toBe(201);
    const over = await miaPosts(w, w.open, { text: "reply 21", clientMessageId: "r20", parentSeq: parent });
    expect(over.status).toBe(429);
    expect((await json(over)).code).toBe("rate_limited");
    await srv!.idle();
  });

  it("a viewer's reply is 403 and an attachment on a reply is 400; nothing is stored", async () => {
    const v = await world("viewer");
    const p = await ownerSays(v, v.open, "viewer parent");
    expect((await miaPosts(v, v.open, { text: "x", clientMessageId: "v1", parentSeq: p })).status).toBe(403);
    expect(await miaLines(v, v.open)).toEqual([]);
    await srv!.stop(); srv = undefined;
    const w = await world();
    const q = await ownerSays(w, w.open, "member parent");
    expect((await miaPosts(w, w.open, { text: "x", clientMessageId: "a1", parentSeq: q, attachmentIds: ["f_" + "A".repeat(22)] })).status).toBe(400);
    expect(await miaLines(w, w.open)).toEqual([]);
  });

  it("an unknown parent, another room's parent, and a pending or failed parent all get the same 400 bad_parent, nothing stored, nothing counted", async () => {
    const w = await world();
    const other = await ownerSays(w, w.secret, "secret parent");
    const pending = srv!.store.append({ conversationId: w.open, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "not yet delivered", delivery: "pending" } as any);
    const failed = srv!.store.append({ conversationId: w.open, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "will fail", delivery: "pending" } as any);
    if (pending.status !== "created" || failed.status !== "created") throw new Error("setup");
    expect(srv!.store.setDelivery!(w.open, failed.message.seq, { delivery: "failed", failure: "host_unreachable" })).toBeDefined();
    const top = (await json(await call(w.owner, "GET", `/api/conversations/${w.open}/messages`))).messages as any[];
    const unknown = Math.max(other, ...top.map((m) => m.seq)) + 50;
    const bodies = new Set<string>();
    for (const [i, seq] of [unknown, other, pending.message.seq, failed.message.seq].entries()) {
      const r = await miaPosts(w, w.open, { text: "reply", clientMessageId: `bp${i}`, parentSeq: seq });
      expect(r.status).toBe(400);
      bodies.add(await r.text());
    }
    expect([...bodies].map((b) => JSON.parse(b).code)).toEqual(["bad_parent"]);
    expect(bodies.size).toBe(1);
    expect(await miaLines(w, w.open)).toEqual([]);
    // Nothing was counted: 20 posts still go through this minute.
    for (let i = 0; i < 20; i++) expect((await miaPosts(w, w.open, { text: `ok ${i}`, clientMessageId: `ok${i}` })).status).toBe(201);
    await srv!.idle();
  });
});

describe("#157 member search", () => {
  it("finds a granted thread reply with its parentSeq, never the ungranted room; revoking empties it at once", async () => {
    const w = await world();
    const parent = await ownerSays(w, w.open, "thread starter");
    await ownerSays(w, w.open, "quokka in the open thread", { parentSeq: parent });
    await ownerSays(w, w.secret, "quokka in the secret room");
    const r = await json(await call(w.mia, "GET", "/api/search?q=quokka"));
    expect(r.results.map((h: any) => [h.conversationId, h.parentSeq])).toEqual([[w.open, parent]]);
    expect(r.results[0].tainted).toBeUndefined();
    await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] });
    expect((await json(await call(w.mia, "GET", "/api/search?q=quokka"))).results).toEqual([]);
  });
});

describe("#157 search reach: the visibility filter is in the query", () => {
  it("a match behind more than 5000 newer matches in an unreadable conversation is still found, with paging", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-reach-")); dirs.push(d);
    const store = openSqliteStore(d, { now: () => new Date(Date.UTC(2026, 11, 23, 12, 0, 0)) }, "w");
    try {
      const put = (conversationId: string, text: string) => expect(store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text }).status).toBe("created");
      for (let i = 0; i < 3; i++) put("general", `wombat open ${i}`);
      for (let i = 0; i < 5100; i++) put("dm-echo", `wombat secret ${i}`);
      const canSee = (c: string) => c === "general";
      // Filtering after the scan alone runs out of the 5000-row budget on hidden rows: no hit, no cursor.
      expect(store.search("wombat", { limit: 2, showTaint: false, canSee })).toEqual({ results: [] });
      const p1 = store.search("wombat", { limit: 2, showTaint: false, canSee, within: ["general"] });
      expect(p1.results.map((h) => h.snippet)).toEqual(["wombat open 2", "wombat open 1"]);
      expect(p1.nextBefore).toBeDefined();
      const p2 = store.search("wombat", { limit: 2, showTaint: false, canSee, within: ["general"], before: Number(p1.nextBefore) });
      expect(p2.results.map((h) => h.snippet)).toEqual(["wombat open 0"]);
      expect(p2.nextBefore).toBeUndefined();
      // canSee still applies on every row, and an empty scope finds nothing.
      expect(store.search("wombat", { limit: 2, showTaint: false, canSee: () => false, within: ["general"] })).toEqual({ results: [] });
      expect(store.search("wombat", { limit: 2, showTaint: false, canSee: () => true, within: [] })).toEqual({ results: [] });
    } finally { store.close(); }
  }, 60_000);
});
