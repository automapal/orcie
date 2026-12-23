// Owner rule (2026-12-17): an archived room is not visible. Members: not in the list, not readable, not on the stream, not in search.
// The owner's search skips it unless they search inside that room. (Agents' list_rooms is pinned in d106-rooms.test.ts.)
// Author: automapal-backend-dev-2
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(dir: string, as: unknown): Promise<S & { id: string }> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-arch-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login(dir, { as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Old plans", agentIds: ["echo"] }))).id as string;
  const mia = await login(dir, { as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
  expect((await call(owner, "POST", `/api/conversations/${room}/messages`, { text: "zebraquartz plan", clientMessageId: "m1" })).status).toBe(201);
  return { owner, mia, room };
}
const ids = async (s: S) => { const b = await json(await call(s, "GET", "/api/conversations")); return (Array.isArray(b) ? b : b.conversations as any[]).map((c: any) => c.id); };
const found = async (s: S, q: string, only?: string) => ((await json(await call(s, "GET", `/api/search?q=${q}${only ? `&conversationId=${only}` : ""}`))).results as any[]).length;

describe("archived rooms are not visible", () => {
  it("a member's list and direct read drop the room, and unarchiving brings it back", async () => {
    const { owner, mia, room } = await setup();
    expect(await ids(mia)).toContain(room);
    expect((await call(owner, "PATCH", `/api/rooms/${room}`, { archived: true })).status).toBe(200);
    expect(await ids(mia)).not.toContain(room);
    expect((await call(mia, "GET", `/api/conversations/${room}/messages`)).status).toBe(404);
    expect(await ids(owner)).toContain(room); // the owner still lists it
    expect((await call(owner, "PATCH", `/api/rooms/${room}`, { archived: false })).status).toBe(200);
    expect(await ids(mia)).toContain(room);
    expect((await call(mia, "GET", `/api/conversations/${room}/messages`)).status).toBe(200);
  });

  it("the member's stream gets no event for an archived room, and a resync when it is archived", async () => {
    const { owner, mia, room } = await setup();
    await call(owner, "PATCH", `/api/rooms/${room}`, { archived: true });
    const ac = new AbortController(); let seen = "";
    void fetch(`${srv!.url}/api/events`, { headers: { cookie: mia.cookie }, signal: ac.signal }).then(async (r) => { const rd = r.body!.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; seen += Buffer.from(x.value).toString(); } }).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    await call(owner, "POST", `/api/conversations/${room}/messages`, { text: "ghostmarker", clientMessageId: "m2" });
    await call(owner, "PATCH", `/api/rooms/${room}`, { archived: false });
    for (let i = 0; i < 50 && !seen.includes('"resync"'); i++) await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    expect(seen).not.toContain("ghostmarker");
    expect(seen).toContain('"resync"');
  });

  it("search: a member finds nothing in it; the owner skips it unless searching inside that room", async () => {
    const { owner, mia, room } = await setup();
    expect(await found(mia, "zebraquartz")).toBeGreaterThan(0);
    expect(await found(owner, "zebraquartz")).toBeGreaterThan(0);
    await call(owner, "PATCH", `/api/rooms/${room}`, { archived: true });
    expect(await found(mia, "zebraquartz")).toBe(0);
    expect(await found(mia, "zebraquartz", room)).toBe(0);
    expect(await found(owner, "zebraquartz")).toBe(0);
    expect(await found(owner, "zebraquartz", room)).toBeGreaterThan(0);
  });
});
