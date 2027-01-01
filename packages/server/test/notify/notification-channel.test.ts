// #1444: a channel given to startServer through the NotificationChannel port works end to end with no core change: an agent's
// ask reaches it for the owner and for the member who manages the agent, each person turns it on or off for themselves, the
// built-in "inbox" channel reaches only that person's own stream, and the channel's secret stays in its closure on the server.
// [automapal-orcie-be]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { MemberNotification, NotificationChannel } from "../../src/ports.js";

let srv: RunningServer | undefined; let dir = "";
const streams: AbortController[] = [];
afterEach(async () => { for (const s of streams.splice(0)) s.abort(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S & { id: string }> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
/** Opens the person's event stream and keeps what arrives in `text`. */
async function stream(s: S) {
  const ac = new AbortController(); streams.push(ac);
  const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const out = { text: "" };
  const reader = r.body!.getReader(); const dec = new TextDecoder();
  void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; out.text += dec.decode(value, { stream: true }); } } catch { /* aborted */ } })();
  return out;
}
const notifies = (text: string) => text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as Record<string, unknown>).filter((e) => e["type"] === "notify");
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); };

const SECRET = "chan-secret-7f3a9c1e5b";
/** A channel as an outside package would write one: its address book and secret live in its closure, core never sees them. */
function testChannel() {
  const sent: Array<{ personId: string; n: MemberNotification; auth: string }> = [];
  const ch: NotificationChannel = { id: "test-chat", label: "Test chat", send: async (to, n) => { sent.push({ personId: to.personId, n, auth: `Bearer ${SECRET}` }); } };
  return { ch, sent };
}

async function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-notify-"));
  const t = testChannel();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, notificationChannels: [t.ch] });
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
  const kit = await login({ as: "person", email: "kit@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${kit.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${kit.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
  if (confirmAgents) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  let n = 0;
  const ask = async (title: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title, options: ["Red", "Blue"] } }] }] });
    expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: `ask ${++n}`, clientMessageId: `q${n}` })).status).toBe(201);
    await srv!.idle();
  };
  const audit = async (kind: string) => ((await json(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, mia, kit, ask, audit, sent: t.sent };
}

describe("#1444 a notification channel registered through the port", () => {
  it("lists the built-in and the registered channel for each person, and turns one off for that person only", async () => {
    const { owner, mia, audit } = await setup();
    expect((await json(await call(mia, "GET", "/api/me/notifications"))).channels).toEqual([{ id: "inbox", label: "In Orcie", on: true }, { id: "web-push", label: "Browser notifications", on: false }, { id: "test-chat", label: "Test chat", on: false }]);
    const r = await call(mia, "PUT", "/api/me/notifications/test-chat", { on: true });
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ id: "test-chat", on: true });
    expect((await json(await call(mia, "GET", "/api/me/notifications"))).channels.map((c: { on: boolean }) => c.on)).toEqual([true, false, true]);
    expect((await json(await call(owner, "GET", "/api/me/notifications"))).channels.map((c: { on: boolean }) => c.on)).toEqual([true, false, false]);
    expect(await audit("notify.pref")).toContain(`test-chat ${mia.id} on`);
    for (const body of [{}, { on: "yes" }, { on: true, extra: 1 }, [true], null]) expect((await call(mia, "PUT", "/api/me/notifications/test-chat", body)).status).toBe(400);
    expect((await call(mia, "PUT", "/api/me/notifications/nope", { on: true })).status).toBe(404);
    const pending = await login({ as: "person", email: "new@example.com" });
    expect((await call(pending, "GET", "/api/me/notifications")).status).not.toBe(200);
  });

  it("an agent's ask reaches the channel for the owner and the agent's manager, never another member, and names no request words", async () => {
    const { owner, mia, kit, ask, audit, sent } = await setup();
    for (const s of [owner, mia, kit]) expect((await call(s, "PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
    await ask("Private colour question");
    await until(() => sent.length >= 2);
    expect(sent.map((x) => x.personId).sort()).toEqual([owner.id, mia.id].sort());
    for (const x of sent) {
      expect(x.n.title).toMatch(/needs your decision/);
      expect(x.n.link).toBe("/needs");
      expect(JSON.stringify(x.n)).not.toContain("Private colour");
    }
    const details = await audit("notify.sent");
    expect(details).toEqual(expect.arrayContaining([`test-chat ${owner.id}`, `test-chat ${mia.id}`, `inbox ${owner.id}`, `inbox ${mia.id}`]));
    expect(details.some((d) => d.includes(kit.id))).toBe(false);

    // Mia turns it off: the next ask reaches only the owner on it.
    expect((await call(mia, "PUT", "/api/me/notifications/test-chat", { on: false })).status).toBe(200);
    sent.length = 0;
    await ask("Second question");
    await until(() => sent.length >= 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.map((x) => x.personId)).toEqual([owner.id]);
  });

  it("the built-in channel's notice reaches only its own person's stream", async () => {
    const { owner, mia, kit, ask } = await setup();
    const [so, sm, sk] = [await stream(owner), await stream(mia), await stream(kit)];
    await ask("Stream question");
    await until(() => notifies(so.text).length >= 1 && notifies(sm.text).length >= 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(notifies(so.text).map((e) => e["personId"])).toEqual([owner.id]);
    expect(notifies(sm.text).map((e) => e["personId"])).toEqual([mia.id]);
    expect(notifies(sk.text)).toEqual([]);
    expect(notifies(sm.text)[0]).toMatchObject({ title: expect.stringMatching(/needs your decision/), link: "/needs" });
    expect(sm.text).not.toContain("Stream question"); // the request card stays owner-side; a member's stream gets only the notice
  });

  it("the channel's secret never leaves its closure: not in any reply, the audit log or what the agent was given", async () => {
    const { owner, mia, ask, sent } = await setup();
    expect((await call(owner, "PUT", "/api/me/notifications/test-chat", { on: true })).status).toBe(200);
    const so = await stream(owner);
    await ask("Secret check");
    await until(() => sent.length >= 1);
    expect(sent[0]!.auth).toContain(SECRET); // the channel itself had it
    const seen = [
      so.text,
      JSON.stringify(await json(await call(owner, "GET", "/api/me/notifications"))),
      JSON.stringify(await json(await call(mia, "GET", "/api/me/notifications"))),
      JSON.stringify(await json(await call(owner, "GET", "/api/audit"))),
      JSON.stringify(await json(await call(owner, "GET", "/api/requests?state=all"))),
      JSON.stringify(await json(await ctl("GET", "/api/test/turns"))),
    ].join("\n");
    expect(seen).not.toContain(SECRET);
  });
});
