// A member sees who is in a room they can read: the people by name only, and the agents by name and id with whether they answer them.
// D88a: every agent in the room answers a member who can send (the per-agent grant no longer limits it); none answers a read-only one.
// The server does the filtering: no emails, roles or grants.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";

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

/** Owner; room "Open" with agents Echo (granted to Mia) and Quiet (not granted); Mia with a grant on the room and Echo; Noa, a second member in the room. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-mp-")); dirs.push(dir);
  // Jane has no usable display name (empty): the only thing that could label her is her email, which other members must never see.
  const seed = openSqlitePeople(dir, "default", new Date(0)); seed.create({ displayName: "", email: "jane.doe.secret@example.com", googleSub: null }, new Date(0)); seed.close();
  const providers = createProviderRegistry(); providers.register(new FakeProvider("fake"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
  const owner = await login({ as: "owner" });
  const quiet = await json(await call(owner, "POST", "/api/agents", { name: "Quiet", providerId: "fake" }));
  expect(quiet.id, JSON.stringify(quiet)).toBeTruthy();
  const room = await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo", quiet.id] }));
  const grant = async (email: string, agents: string[]) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms: [room.id], agents })).status).toBe(200);
    return p;
  };
  const mia = await grant("mia@example.com", ["echo"]);
  const jane = await login({ as: "person", email: "jane.doe.secret@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${jane.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${jane.id}/access`, { role: "member", canSend: false, rooms: [room.id], agents: [] })).status).toBe(200);
  const noa = await grant("noa@example.com", []);
  return { owner, mia, noa, room: room.id as string, quiet: quiet.id as string };
}

describe("member room response: people and agents by name", () => {
  it("lists the people and every agent, and every agent answers a member who can send, granted or not (D88a)", async () => {
    const w = await world();
    const c = await json(await call(w.mia, "GET", `/api/conversations/${w.room}`));
    expect(c.people.filter((p: any) => p.you === true)).toHaveLength(1);
    expect(c.people.map((p: any) => p.name)).toHaveLength(4); // the owner, Mia, Noa, Jane
    const byName = Object.fromEntries(c.agents.map((a: any) => [a.name, a]));
    expect(byName["Quiet"]).toEqual({ name: "Quiet", answersYou: true, id: w.quiet }); // never granted to Mia
    expect(c.agents.every((a: any) => a.answersYou === true)).toBe(true);
    const noa = await json(await call(w.noa, "GET", `/api/conversations/${w.room}`)); // no agent grants at all
    expect(noa.agents.every((a: any) => a.answersYou === true)).toBe(true);
    const jane = await login({ as: "person", email: "jane.doe.secret@example.com" }); // can-send off: no agent answers her
    expect((await json(await call(jane, "GET", `/api/conversations/${w.room}`))).agents.every((a: any) => a.answersYou === false)).toBe(true);
  });

  it("leaks nothing else: no emails, person ids, roles or grants", async () => {
    const w = await world();
    for (const path of [`/api/conversations/${w.room}`, "/api/conversations"]) {
      const text = await (await call(w.mia, "GET", path)).text();
      expect(text, path).not.toContain("example.com");
      expect(text, path).not.toContain(w.mia.id); expect(text, path).not.toContain(w.noa.id);
      expect(text, path).not.toMatch(/"(role|email|canSend|grants|rooms)"/);
    }
    const c = await json(await call(w.mia, "GET", `/api/conversations/${w.room}`));
    expect(c.memberIds).toEqual(["echo", w.quiet]);
  });

  it("a member with no usable display name shows as Member, never any part of their email", async () => {
    const w = await world();
    const text = await (await call(w.mia, "GET", `/api/conversations/${w.room}`)).text();
    expect(text).not.toContain("jane"); expect(text).not.toContain("secret");
    const c = JSON.parse(text);
    expect(c.people.map((p: any) => p.name)).toContain("Member");
  });

  it("a member always gets unread 0, whatever the owner has not read", async () => {
    const w = await world();
    expect((await call(w.mia, "POST", `/api/conversations/${w.room}/messages`, { text: "hello", clientMessageId: "c-unread-1" })).status).toBe(201);
    const ownerView = await json(await call(w.owner, "GET", `/api/conversations/${w.room}`));
    expect(ownerView.unread).toBeGreaterThan(0); // the premise: there is something unread for the owner
    const c = await json(await call(w.mia, "GET", `/api/conversations/${w.room}`));
    expect(c.unread).toBe(0);
    const list = await json(await call(w.mia, "GET", "/api/conversations"));
    expect(list.conversations.every((x: any) => x.unread === 0)).toBe(true);
  });

  it("the owner's view is unchanged: every agent id, and no people or agents lists", async () => {
    const w = await world();
    const c = await json(await call(w.owner, "GET", `/api/conversations/${w.room}`));
    expect(c.memberIds).toEqual(["echo", w.quiet]);
    expect(c.people).toBeUndefined(); expect(c.agents).toBeUndefined();
  });

  it("removing an agent grant changes nothing; turning off can-send shows on the member's next request", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: true, rooms: [w.room], agents: [] })).status).toBe(200);
    expect((await json(await call(w.mia, "GET", `/api/conversations/${w.room}`))).agents.every((a: any) => a.answersYou === true)).toBe(true);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: false, rooms: [w.room] })).status).toBe(200);
    expect((await json(await call(w.mia, "GET", `/api/conversations/${w.room}`))).agents.every((a: any) => a.answersYou === false)).toBe(true);
  });

  it("a room the member isn't granted still gives the same 404", async () => {
    const w = await world();
    expect((await call(w.mia, "GET", `/api/conversations/nope`)).status).toBe(404);
  });
});
