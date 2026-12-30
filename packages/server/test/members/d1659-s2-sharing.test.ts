// #1659 slice 2 [automapal-orcie-be-4] (docs/design/d1659-agent-sharing.md §5.1, §7, §10, §14): the sharing routes and what a
// share changes. A share is (person|room|workspace, allow, agent.view|talk|execute, agent:A); the sharer writes the whole set.
// On main every request here 404s (members) or 501s (owner): no handler, and a member's DM never wakes an external agent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { evaluate, type PolicyRow, type Subject } from "../../src/domain/policies.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type P = S & { id: string };
const j = (r: Response) => r.json() as Promise<any>;
const g = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1659s2-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1659s2k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  // Enrolled, so the owner passes the second step that adding execute needs (§5).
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
  const x = (agentToken: string, method: string, path: string) =>
    fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` } });
  const r = await call(owner, "POST", "/api/agents/external", { name: "Ada" });
  expect(r.status).toBe(201);
  const b = await j(r);
  const ada = { id: b.agent.id as string, dmId: b.agent.dmId as string, token: b.token as string };
  /** Ada's runner: the inbox item for one conversation, or undefined. */
  const inbox = async (cid: string) => ((await j(await x(ada.token, "GET", "/inbox?wait=2"))).conversations as any[]).find((c) => c.conversationId === cid);
  const put = (s: S, body: unknown) => call(s, "PUT", `/api/agents/${ada.id}/sharing`, body);
  const dmOf = async (s: S) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; title: string }>)
    .find((c) => c.kind === "member-dm" && c.title === "Ada");
  const post = (s: S, cid: string, text: string, n: string) => call(s, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: n });
  const audit = async () => ((await j(await call(owner, "GET", "/api/audit?kind=policy.set"))).entries as Array<{ detail: string }>).map((e) => e.detail);
  return { owner, call, person, ada, inbox, put, dmOf, post, audit };
}

describe("#1659 slice 2: the sharing routes", () => {
  it("a person share writes rows, audits policy.set, and its cells set the DM and the runner's grant", async () => {
    const { owner, call, person, ada, inbox, put, dmOf, post, audit } = await boot();
    const ben = await person("ben@example.com"), kai = await person("kai@example.com");

    // No rows: nothing changes. Ben has no DM; the owner's own post still wakes Ada, with no member grant.
    expect(await dmOf(ben)).toBeUndefined();
    expect((await post(owner, ada.dmId, "owner here", "o1")).status).toBe(201);
    const own = await inbox(ada.dmId);
    expect(own).toMatchObject({ wakes: true });
    expect(own.grant).toBeUndefined();

    expect((await put(owner, { people: [{ id: ben.id, ...g(true, true, false) }], rooms: [], workspace: null })).status).toBe(204);
    expect(await audit()).toEqual(expect.arrayContaining([
      `+allow agent.view agent:${ada.id} person:${ben.id} (by owner)`, `+allow agent.talk agent:${ada.id} person:${ben.id} (by owner)`,
    ]));
    expect(await j(await call(owner, "GET", `/api/agents/${ada.id}/sharing`))).toEqual({
      people: [{ id: ben.id, name: expect.any(String), ...g(true, true, false) }], rooms: [], workspace: null, peers: [], canEdit: true,
    });
    expect(await j(await call(ben, "GET", "/api/agents/shared-with-me"))).toEqual({ agents: [{ id: ada.id, name: "Ada", role: expect.any(String), grants: g(true, true, false), via: "person" }] });

    // talk without execute: grant discuss.
    const dm = (await dmOf(ben))!;
    expect(dm).toBeDefined();
    expect((await post(ben, dm.id, "one", "b1")).status).toBe(201);
    expect(await inbox(dm.id)).toMatchObject({ wakes: true, grant: "discuss" });

    // Adding execute: grant execute. The same PUT again changes nothing and audits nothing.
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null })).status).toBe(204);
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null })).status).toBe(204);
    expect((await audit()).filter((d) => d.includes("agent.execute"))).toEqual([`+allow agent.execute agent:${ada.id} person:${ben.id} (by owner)`]);
    expect((await post(ben, dm.id, "two", "b2")).status).toBe(201);
    expect(await inbox(dm.id)).toMatchObject({ wakes: true, grant: "execute" });

    // Kai, never shared, still has no DM with Ada and cannot name her.
    expect(await dmOf(kai)).toBeUndefined();
    expect((await call(kai, "GET", `/api/agents/${ada.id}/sharing`)).status).toBe(404);

    // See only: Ben's DM stays readable but a post is refused before it is stored. Unsharing audits the removals.
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, false, false) }], rooms: [], workspace: null })).status).toBe(204);
    const refused = await post(ben, dm.id, "three", "b3");
    expect([refused.status, (await j(refused)).code]).toEqual([403, "agent_not_shared"]);
    expect(await audit()).toEqual(expect.arrayContaining([`-allow agent.talk agent:${ada.id} person:${ben.id} (by owner)`, `-allow agent.execute agent:${ada.id} person:${ben.id} (by owner)`]));
    const texts = ((await j(await call(ben, "GET", `/api/conversations/${dm.id}/messages`))).messages as Array<{ text: string }>).map((m) => m.text);
    expect(texts).not.toContain("three");
  });

  it("a room share: the DM says rooms only, an @ in the room wakes Ada; a view-only room share tells the member once a day", async () => {
    const { owner, call, person, ada, inbox, put, dmOf, post } = await boot();
    const room = await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] }));
    const ben = await person("ben@example.com", [room.id]), kai = await person("kai@example.com");

    expect((await put(owner, { people: [], rooms: [{ id: room.id, ...g(true, true, false) }], workspace: null })).status).toBe(204);
    expect(await j(await call(ben, "GET", "/api/agents/shared-with-me"))).toMatchObject({ agents: [{ id: ada.id, via: "room", rooms: [room.id], grants: g(true, true, false) }] });
    // Kai does not read the room: nothing reaches him.
    expect(await j(await call(kai, "GET", "/api/agents/shared-with-me"))).toEqual({ agents: [] });
    expect(await dmOf(kai)).toBeUndefined();

    // Ben's DM is ensured (he can see Ada) but refuses a post: Ada is reached in the room.
    const dm = (await dmOf(ben))!;
    expect(dm).toBeDefined();
    const r = await post(ben, dm.id, "hi", "d1");
    expect([r.status, (await j(r)).code]).toEqual([403, "agent_rooms_only"]);
    const at = await post(ben, room.id, "@Ada status?", "r1");
    expect(at.status).toBe(201);
    expect((await j(at)).notices).toBeUndefined();
    expect(await inbox(room.id)).toMatchObject({ wakes: true, grant: "discuss" });

    // See only on the room: the @ is stored and wakes nothing, and Ben is told once for this agent, room and day.
    expect((await put(owner, { people: [], rooms: [{ id: room.id, ...g(true, false, false) }], workspace: null })).status).toBe(204);
    // #1659 slice 4 [automapal-orcie-be] (§9.4): Ben no longer talks to Ada here, so she left the room; the owner (who skips the
    // §6 reader check) puts her back.
    expect((await call(owner, "POST", `/api/rooms/${room.id}/members`, { agentId: ada.id })).status).toBeLessThan(300);
    const first = await j(await post(ben, room.id, "@Ada again", "r2"));
    expect(first.notices).toEqual([{ key: "sharing.wontAnswer", agent: "Ada", agentId: ada.id }]);
    expect((await j(await post(ben, room.id, "@Ada and again", "r3"))).notices).toBeUndefined();
    expect(await inbox(room.id)).toMatchObject({ wakes: false });
  });

  it("only a sharer writes, execute needs the second step, and every id must be one the sharer can name", async () => {
    const { owner, call, person, ada, put } = await boot();
    const room = await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] }));
    const hidden = await j(await call(owner, "POST", "/api/rooms", { title: "Private", agentIds: [ada.id] }));
    const ann = await person("ann@example.com", [room.id]), ben = await person("ben@example.com"), kai = await person("kai@example.com");
    // Ann becomes Ada's manager (D125 two-step), so a sharer (§2).
    expect((await call(owner, "PATCH", `/api/agents/${ada.id}`, { sharedRooms: true })).status).toBe(200);
    const m = await call(owner, "PATCH", `/api/agents/${ada.id}`, { org: { managerPerson: ann.id } });
    if (m.status === 409) expect((await call(owner, "PATCH", `/api/agents/${ada.id}`, { org: { managerPerson: ann.id }, confirmAgents: ((await j(m)).agents as Array<{ id: string }>).map((v) => v.id) })).status).toBe(200);
    else expect(m.status).toBe(200);

    // Ann has not passed a second step: adding execute is refused and nothing is written.
    const ex = await put(ann, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null });
    expect([ex.status, (await j(ex)).code]).toEqual([403, "2fa_setup_required"]);
    expect((await j(await call(ann, "GET", `/api/agents/${ada.id}/sharing`))).people).toEqual([]);

    // Unknown people, an owner, and a room Ann does not read all look missing.
    for (const body of [
      { people: [{ id: "nobody", ...g(true, false, false) }], rooms: [], workspace: null },
      { people: [{ id: "owner", ...g(true, false, false) }], rooms: [], workspace: null },
      { people: [], rooms: [{ id: hidden.id, ...g(true, false, false) }], workspace: null },
    ]) expect((await put(ann, body)).status).toBe(404);
    // A malformed body is 400 (talk without see; an answer-only key).
    expect((await put(ann, { people: [{ id: ben.id, ...g(false, true, false) }], rooms: [], workspace: null })).status).toBe(400);
    expect((await put(ann, { people: [], rooms: [], workspace: null, canEdit: true })).status).toBe(400);

    // Ann shares see and talk with Ben and Kai, and the room she reads.
    expect((await put(ann, { people: [{ id: ben.id, ...g(true, true, false) }, { id: kai.id, ...g(true, false, false) }], rooms: [{ id: room.id, ...g(true, false, false) }], workspace: null })).status).toBe(204);

    // Kai sees Ada but is not her sharer: 403 forbidden_perm agent.share, for read and write.
    for (const r of [await call(kai, "GET", `/api/agents/${ada.id}/sharing`), await put(kai, { people: [], rooms: [], workspace: null })]) {
      expect(r.status).toBe(403);
      expect(await j(r)).toMatchObject({ code: "forbidden_perm", perm: "agent.share" });
    }
    // The owner replaces the set; Ann's rows go, the owner's workspace row stays.
    expect((await put(owner, { people: [], rooms: [], workspace: g(true, false, false) })).status).toBe(204);
    expect(await j(await call(owner, "GET", `/api/agents/${ada.id}/sharing`))).toMatchObject({ people: [], rooms: [], workspace: g(true, false, false) });
    expect(await j(await call(kai, "GET", "/api/agents/shared-with-me"))).toMatchObject({ agents: [{ id: ada.id, via: "workspace" }] });
  });

  it("shared-with-me combines every grant that names the member, as the DM gate does; via is the kind that gives the most (lead #7846)", async () => {
    const { owner, call, person, ada, inbox, put, dmOf, post } = await boot();
    const room = await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] }));
    const ben = await person("ben@example.com", [room.id]);
    const mine = async () => (await j(await call(ben, "GET", "/api/agents/shared-with-me"))).agents as any[];

    // Person see-only plus workspace see+talk: Ben may talk (the DM wakes Ada), and the list says so, via the workspace.
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, false, false) }], rooms: [], workspace: g(true, true, false) })).status).toBe(204);
    expect(await mine()).toEqual([{ id: ada.id, name: "Ada", role: expect.any(String), grants: g(true, true, false), via: "workspace" }]);
    const dm = (await dmOf(ben))!;
    expect((await post(ben, dm.id, "hi", "c1")).status).toBe(201);
    expect(await inbox(dm.id)).toMatchObject({ wakes: true, grant: "discuss" });

    // Room see+talk+execute beats person see-only and workspace see; rooms is set because via is the room.
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, false, false) }], rooms: [{ id: room.id, ...g(true, true, true) }], workspace: g(true, false, false) })).status).toBe(204);
    expect(await mine()).toEqual([{ id: ada.id, name: "Ada", role: expect.any(String), grants: g(true, true, true), via: "room", rooms: [room.id] }]);

    // A tie goes to the person row, and no rooms list is sent.
    expect((await put(owner, { people: [{ id: ben.id, ...g(true, true, false) }], rooms: [{ id: room.id, ...g(true, true, false) }], workspace: g(true, true, false) })).status).toBe(204);
    expect(await mine()).toEqual([{ id: ada.id, name: "Ada", role: expect.any(String), grants: g(true, true, false), via: "person" }]);
  });
});

describe("#1659 §3 talk needs view, execute needs talk (evaluate)", () => {
  // Review #611: with the GRANT_NEEDS chain made a no-op, the talk-only and execute-without-talk rows below would pass.
  const ben: Subject = { id: "p1", role: "member", approved: true, canPost: true, grantedRooms: [], grantedAgents: [], managedAgents: [] };
  const A = { kind: "agent" as const, id: "a1" };
  const row = (perm: string): PolicyRow => ({ principalKind: "person", principalId: "p1", effect: "allow", perm, resource: "agent:a1" });
  it("an agent.talk row without agent.view gives nothing; with it, talk", () => {
    expect(evaluate([row("agent.talk")], ben, "agent.talk", A)).toMatchObject({ ok: false, reason: "no_allow", reach: true });
    expect(evaluate([row("agent.view"), row("agent.talk")], ben, "agent.talk", A)).toEqual({ ok: true, reach: true });
  });
  it("an agent.execute row without agent.talk gives nothing, even with view; with both, execute", () => {
    expect(evaluate([row("agent.view"), row("agent.execute")], ben, "agent.execute", A)).toMatchObject({ ok: false, reason: "no_allow", reach: true });
    expect(evaluate([row("agent.talk"), row("agent.execute")], ben, "agent.execute", A)).toMatchObject({ ok: false, reason: "no_allow" });
    expect(evaluate([row("agent.view"), row("agent.talk"), row("agent.execute")], ben, "agent.execute", A)).toEqual({ ok: true, reach: true });
  });
});
