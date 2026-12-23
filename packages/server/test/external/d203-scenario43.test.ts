// #203, spec scenario 43 (GAPS 43, the consent-to-add check): adding a connected (external) agent to a room needs the owner's
// own action: a member, a manager or the agent itself can't add it, nor can the owner's session without its CSRF token. Once the
// owner adds it, it is audited, it reaches the room, its replies there are tainted, and only messages posted after it joined
// are sent to it. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-s43-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: "owner" | "person", email?: string): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as === "owner" ? { as } : { as, email }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
const send = (s: S, method: string, path: string, body?: unknown, csrf = true) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const x = (tok: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;
const say = async (s: S, conv: string, text: string) => { expect((await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` })).status).toBeLessThan(300); await srv.idle(); };
const audit = async (s: S, kind: string) => ((await j(await fetch(`${srv.url}/api/audit?kind=${kind}`, { headers: { cookie: s.cookie } }))).entries as Array<{ agentId?: string; detail: string }>);

async function setting() {
  const owner = await login("owner");
  const hired = await j(await send(owner, "POST", "/api/agents/external", { name: "far" }));
  const ext = hired.agent.id as string, tok = hired.token as string;
  const room = (await j(await send(owner, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] }))).id as string;
  // A member who can send in that room
  const member = await login("person", "mia@example.test");
  const pid = (await j(await send(owner, "GET", "/api/people"))).people.find((p: { email: string }) => p.email === "mia@example.test").id;
  expect((await send(owner, "POST", `/api/people/${pid}/approve`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
  const inRoom = async () => ((await j(await send(owner, "GET", `/api/conversations/${room}`))).memberIds as string[]).includes(ext);
  return { owner, ext, tok, room, member, inRoom };
}

describe("spec scenario 43: adding a connected agent to a room needs the owner", () => {
  it("a member, a manager's route, the agent itself and an owner request without CSRF all fail, and nothing is added or audited", async () => {
    const { owner, ext, tok, room, member, inRoom } = await setting();
    expect((await send(member, "POST", `/api/rooms/${room}/members`, { agentId: ext })).status).toBe(404); // owner route
    expect((await send(member, "POST", `/api/rooms/${room}/agents`, { agentId: ext })).status).toBe(404); // D125: it manages nothing
    expect((await send(owner, "POST", `/api/rooms/${room}/members`, { agentId: ext }, false)).status).toBe(403); // no CSRF
    // The agent can't reach the room, or add itself, from its own listener
    expect((await x(tok, "GET", `/conversations/${room}/messages`)).status).toBe(404);
    expect((await x(tok, "POST", `/conversations/${room}/messages`, { text: "let me in" })).status).toBe(404);
    expect((await x(tok, "POST", `/rooms/${room}/members`, { agentId: ext })).status).toBe(404);
    expect((await j(await x(tok, "GET", "/conversations"))).conversations.map((c: { conversationId: string }) => c.conversationId)).not.toContain(room);
    expect(await inRoom()).toBe(false);
    expect((await audit(owner, "room.member_added")).filter((e) => e.agentId === ext)).toEqual([]);
  });

  it("the owner's add is audited and joins it; it gets only messages posted after it joined, and its reply there is tainted", async () => {
    const { owner, ext, tok, room, inRoom } = await setting();
    await say(owner, room, "before it joined");
    const r = await send(owner, "POST", `/api/rooms/${room}/members`, { agentId: ext });
    expect(r.status).toBe(200);
    expect(await inRoom()).toBe(true);
    expect((await audit(owner, "room.member_added")).filter((e) => e.agentId === ext).map((e) => e.detail)).toEqual([room]);
    await say(owner, room, "after it joined");
    const inbox = await j(await x(tok, "GET", "/inbox"));
    const item = inbox.conversations.find((c: { conversationId: string }) => c.conversationId === room);
    expect(item.messages.map((m: { text: string }) => m.text)).toEqual(["after it joined", "echo: after it joined"]); // nothing from before the join
    const reply = await j(await x(tok, "POST", "/reply", { conversationId: room, text: "hello room", upto: item.messages.at(-1).seq }));
    expect(reply.posted).toMatchObject({ senderId: ext, tainted: true });
  });
});
