// QA-1 of PR 1452 (#1444 NotificationChannel port) [automapal-orcie-be-4]. Who gets a notice for each kind of request.
// The tests marked FAILS show what is wrong at 473228ec:
//   1. A member who manages the agent is told "needs your approval" or "needs your login", but the answer route refuses them
//      with 403 owner_only_request, so they get a notice for something they cannot answer.
//   2. A read-only manager (canSend false) is told "needs your decision", but answering gives 403 cannot_send.
//   3. A room invite from a paired Orcie asks the owner to accept or decline, but it is published with publishRequest, not
//      newRequest, so the owner gets no notice.
// The other tests pass: they cover what was checked and found right. Author: [automapal-orcie-be-4].
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { MemberNotification, NotificationChannel } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = []; const servers: RunningServer[] = []; const streams: AbortController[] = [];
afterEach(async () => {
  for (const s of streams.splice(0)) s.abort();
  for (const s of servers.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-1452qa-")); dirs.push(d); return d; };
const json = async (r: Response) => r.json() as Promise<any>;
const until = async (ok: () => boolean | Promise<boolean>, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return; await new Promise((r) => setTimeout(r, 25)); } };
type S = { cookie: string; csrf: string };

function channel() {
  const sent: Array<{ personId: string; n: MemberNotification }> = [];
  const ch: NotificationChannel = { id: "test-chat", label: "Test chat", send: async (to, n) => { sent.push({ personId: to.personId, n }); } };
  return { ch, sent };
}

/** One Orcie with an owner, Mia (a member who manages echo) and Kit (a member who does not), all with test-chat on. */
async function setup(opts: { miaCanSend?: boolean } = {}) {
  const dir = tmp(); const t = channel();
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, notificationChannels: [t.ch] }); servers.push(srv);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const login = async (as: unknown): Promise<S & { id: string }> => {
    const r = await ctl("POST", "/api/test/login", as);
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await json(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const member = async (email: string, canSend: boolean) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend, rooms: [room] })).status).toBe(200);
    return p;
  };
  const mia = await member("mia@example.com", opts.miaCanSend ?? true);
  const kit = await member("kit@example.com", true);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
  if (confirmAgents) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  for (const s of [owner, mia, kit]) expect((await call(s, "PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
  let n = 0;
  /** echo calls `tool` with `args` in its owner DM; returns the request it made. */
  const agentAsks = async (tool: string, args: Record<string, unknown>) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: tool, args }] }] });
    expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: `ask ${++n}`, clientMessageId: `q${n}` })).status).toBe(201);
    await srv.idle();
    const all = (await json(await call(owner, "GET", "/api/requests?state=all"))).requests as Array<{ id: number; kind: string }>;
    return all.reduce((a, b) => (b.id > a.id ? b : a));
  };
  const stream = async (s: S) => {
    const ac = new AbortController(); streams.push(ac);
    const r = await fetch(`${srv.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
    const out = { text: "" }; const reader = r.body!.getReader(); const dec = new TextDecoder();
    void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; out.text += dec.decode(value, { stream: true }); } } catch { /* aborted */ } })();
    return out;
  };
  const settle = () => new Promise((r) => setTimeout(r, 60));
  return { srv, call, owner, mia, kit, agentAsks, stream, settle, sent: t.sent };
}
type Q = Awaited<ReturnType<typeof setup>>;
const to = (q: Q, who: { id: string }) => q.sent.filter((x) => x.personId === who.id).map((x) => x.n.title);

describe("QA-1 of 1452: who is told about each kind of request", () => {
  it("FAILS (finding 1): an approval ask is the owner's; the managing member is not told about it, as they cannot answer it", async () => {
    const q = await setup();
    const r = await q.agentAsks("ask_owner", { kind: "approval", title: "Deploy", action: "deploy build 42" });
    expect(r.kind).toBe("approval");
    await until(() => q.sent.length >= 1); await q.settle();
    expect(to(q, q.owner)).toEqual([expect.stringMatching(/needs your approval/)]);
    // Mia cannot act on it ...
    expect((await q.call(q.mia, "POST", `/api/requests/${r.id}/answer`, { option: 0 })).status).toBe(403);
    // ... so she must not be told it needs her approval.
    expect(to(q, q.mia)).toEqual([]);
  });

  it("FAILS (finding 1): a login ask (vault_request) is the owner's; the managing member is not told about it", async () => {
    const q = await setup();
    const r = await q.agentAsks("vault_request", { site: "https://login.example/", reason: "to read the report" });
    expect(r.kind).toBe("password");
    await until(() => q.sent.length >= 1); await q.settle();
    expect(to(q, q.owner)).toEqual([expect.stringMatching(/needs your login/)]);
    expect(to(q, q.mia)).toEqual([]);
  });

  it("FAILS (finding 2): a read-only manager is not told a decision needs them, as answering is refused", async () => {
    const q = await setup({ miaCanSend: false });
    const r = await q.agentAsks("ask_owner", { kind: "decision", title: "Colour", options: ["Red", "Blue"] });
    await until(() => q.sent.length >= 1); await q.settle();
    expect(to(q, q.owner)).toEqual([expect.stringMatching(/needs your decision/)]);
    expect((await q.call(q.mia, "POST", `/api/requests/${r.id}/answer`, { option: 0 })).status).toBe(403);
    expect(to(q, q.mia)).toEqual([]);
  });

  it("passes: a decision and a fyi reach the owner and the managing member who can answer, never the other member", async () => {
    const q = await setup();
    const d = await q.agentAsks("ask_owner", { kind: "decision", title: "Colour", options: ["Red", "Blue"] });
    await q.agentAsks("ask_owner", { kind: "fyi", title: "Done with the report" });
    await until(() => q.sent.length >= 4); await q.settle();
    expect(to(q, q.owner)).toEqual([expect.stringMatching(/needs your decision/), expect.stringMatching(/has a notice for you/)]);
    expect(to(q, q.mia)).toEqual([expect.stringMatching(/needs your decision/), expect.stringMatching(/has a notice for you/)]);
    expect(to(q, q.kit)).toEqual([]);
    expect((await q.call(q.mia, "POST", `/api/requests/${d.id}/answer`, { option: 0 })).status).toBe(200);
  });

  it("passes: another person's notify never reaches a stream, even the owner's", async () => {
    const q = await setup();
    const [so, sm, sk] = [await q.stream(q.owner), await q.stream(q.mia), await q.stream(q.kit)];
    await q.settle();
    await q.agentAsks("ask_owner", { kind: "decision", title: "Colour", options: ["Red", "Blue"] });
    await until(() => so.text.includes('"notify"') && sm.text.includes('"notify"')); await q.settle();
    const ids = (t: string) => t.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).filter((e) => e.type === "notify").map((e) => e.personId);
    expect([ids(so.text), ids(sm.text), ids(sk.text)]).toEqual([[q.owner.id], [q.mia.id], []]);
  });

  it("passes: PUT /api/me/notifications/:id takes only {on: boolean} for a known channel", async () => {
    const q = await setup();
    for (const body of [{ on: 1 }, { on: null }, { On: true }, { on: true, on2: false }, "on", 1]) expect([body, (await q.call(q.mia, "PUT", "/api/me/notifications/test-chat", body)).status]).toEqual([body, 400]);
    for (const id of ["TEST-CHAT", "test-chat%2F..", "inbox2", "x".repeat(200)]) expect([id, (await q.call(q.mia, "PUT", `/api/me/notifications/${id}`, { on: false })).status]).toEqual([id, 404]);
    expect((await q.call(q.mia, "PUT", "/api/me/notifications/inbox", { on: false })).status).toBe(200);
  });
});

describe("QA-1 of 1452: the platform's own asks", () => {
  it("FAILS (finding 3): a room invite from a paired Orcie asks the owner to accept, so the owner is told", async () => {
    const t = channel();
    const freePort = async () => { const net = await import("node:net"); return new Promise<number>((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); }); };
    const boot = async (name: string, channels: NotificationChannel[] = []) => {
      const dir = tmp();
      const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: await freePort() }, notificationChannels: channels }); servers.push(srv);
      const { cookie, csrf } = await ownerSession(srv.url, dir, true);
      const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const get = async (path: string) => json(await call("GET", path));
      return { call, get };
    };
    const a = await boot("Alpha"), b = await boot("Beta", [t.ch]);
    expect((await b.call("PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
    const code = await json(await a.call("POST", "/api/peers/codes", {}));
    expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
    const peers = async (x: typeof a) => (await x.get("/api/peers")).peers as any[];
    await until(async () => (await peers(a)).some((p) => p.connected === true));
    const pa = (await peers(a))[0], pb = (await peers(b))[0];
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peers(a))[0].state === "active" && (await peers(b))[0].state === "active");
    const agent = ((await a.get("/api/agents")).agents as any[])[0].id as string;
    const rid = (await json(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [agent] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: pa.id })).status).toBe(200);
    await until(async () => ((await b.get("/api/requests?state=all")).requests as any[]).some((r) => r.detail?.kind === "room_invite"));
    expect(((await b.get("/api/requests?state=all")).requests as any[]).map((r) => r.detail?.kind)).toContain("room_invite");
    await until(() => t.sent.length >= 1, 2000);
    expect(t.sent.map((x) => x.n.title)).toEqual([expect.stringMatching(/^Orcie /)]);
  });
});
