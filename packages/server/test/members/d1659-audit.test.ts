// #1659 acceptance audit [automapal-orcie-be] (lead #628; docs/design/d1659-agent-sharing.md §14). One test per open criterion
// in issue 1659. A plain `it` is a criterion main meets; `it.fails` marks a gap, with its reason in the title. Gap on this base:
// - the web shows a DM refused with agent_rooms_only / agent_not_shared as just "Not sent." (unsent.ts has no case for them).
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type P = S & { id: string };
type A = { id: string; dmId: string; token: string; name: string };
const j = (r: Response) => r.json() as Promise<any>;
const g = (see: boolean, talk: boolean, execute: boolean) => ({ see, talk, execute });
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1659a-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d1659ak-"));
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
  const agent = async (name: string): Promise<A> => {
    const r = await call(owner, "POST", "/api/agents/external", { name });
    expect(r.status).toBe(201);
    const b = await j(r);
    return { id: b.agent.id, dmId: b.agent.dmId, token: b.token, name };
  };
  /** The owner makes `p` the agent's manager, so its sharer (D125 two-step, as in d1659-s1). */
  const manage = async (a: A, p: P) => {
    expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { sharedRooms: true })).status).toBe(200);
    const m = await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { managerPerson: p.id } });
    if (m.status === 409) expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { managerPerson: p.id }, confirmAgents: ((await j(m)).agents as Array<{ id: string }>).map((v) => v.id) })).status).toBe(200);
    else expect(m.status).toBe(200);
  };
  const x = (a: A, method: string, path: string, body?: unknown) =>
    fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${a.token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  /** The agent's runner: the inbox item for one conversation, or undefined. */
  const inbox = async (a: A, cid: string, wait = 2) => ((await j(await x(a, "GET", `/inbox?wait=${wait}`))).conversations as any[]).find((c) => c.conversationId === cid);
  const put = (s: S, a: A, body: unknown) => call(s, "PUT", `/api/agents/${a.id}/sharing`, body);
  const dmOf = async (s: S, a: A) => ((await j(await call(s, "GET", "/api/conversations"))).conversations as Array<{ id: string; kind: string; title: string }>)
    .find((c) => c.kind === "member-dm" && c.title === a.name);
  const post = (s: S, cid: string, text: string, n: string) => call(s, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: n });
  const messages = async (s: S, cid: string) => (await j(await call(s, "GET", `/api/conversations/${cid}/messages`))).messages as Array<{ senderId: string; text: string; noticeReason?: string }>;
  const audit = async (kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail);
  /** The runner answers what it was handed; the asker then reads the answer. */
  const answers = async (a: A, s: S, cid: string, text: string) => {
    const item = await inbox(a, cid);
    expect(item).toMatchObject({ wakes: true, grant: "discuss" });
    expect((await x(a, "POST", "/reply", { conversationId: cid, text, upto: item.messages.at(-1).seq })).status).toBe(200);
    expect((await messages(s, cid)).map((m) => [m.senderId, m.text])).toContainEqual([a.id, text]);
  };
  return { owner, call, person, agent, manage, x, inbox, put, dmOf, post, messages, audit, answers };
}

describe("#1659 acceptance audit", () => {
  it("1. A and B share their external agents with each other; each agent answers the other person in a DM and on @ in a room", async () => {
    const { owner, call, person, agent, manage, put, dmOf, post, answers } = await boot();
    const ann = await person("ann@example.com"), ben = await person("ben@example.com");
    const ada = await agent("Ada"), bo = await agent("Bo");
    await manage(ada, ann); await manage(bo, ben);
    expect((await put(ann, ada, { people: [{ id: ben.id, ...g(true, true, false) }], rooms: [], workspace: null })).status).toBe(204);
    expect((await put(ben, bo, { people: [{ id: ann.id, ...g(true, true, false) }], rooms: [], workspace: null })).status).toBe(204);

    // DMs, both ways.
    const benAda = (await dmOf(ben, ada))!, annBo = (await dmOf(ann, bo))!;
    expect([benAda, annBo].every(Boolean)).toBe(true);
    expect((await post(ben, benAda.id, "hello Ada", "b1")).status).toBe(201);
    await answers(ada, ben, benAda.id, "hi Ben");
    expect((await post(ann, annBo.id, "hello Bo", "a1")).status).toBe(201);
    await answers(bo, ann, annBo.id, "hi Ann");

    // A room with both agents and both people: each @ wakes the other's agent.
    const ops = (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id, bo.id] }))).id as string;
    for (const p of [ann, ben]) expect((await call(owner, "POST", `/api/rooms/${ops}/members`, { personId: p.id })).status).toBe(200);
    expect((await post(ben, ops, "@Ada status?", "b2")).status).toBe(201);
    await answers(ada, ben, ops, "all green, Ben");
    expect((await post(ann, ops, "@Bo status?", "a2")).status).toBe(201);
    await answers(bo, ann, ops, "all green, Ann");
  });

  it.fails("2. shared with named rooms only: answers there, refuses a DM with a clear message — gap: the web says only 'Not sent.' (unsent.ts has no agent_rooms_only case)", async () => {
    const { owner, call, person, agent, inbox, put, dmOf, post, messages } = await boot();
    const ada = await agent("Ada");
    const ops = (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [ada.id] }))).id as string;
    const ben = await person("ben@example.com", [ops]);
    expect((await put(owner, ada, { people: [], rooms: [{ id: ops, ...g(true, true, false) }], workspace: null })).status).toBe(204);

    // API: the DM post is refused before it is stored, with a code the client can name; the room @ wakes Ada.
    const dm = (await dmOf(ben, ada))!;
    const r = await post(ben, dm.id, "hi", "d1");
    expect([r.status, (await j(r)).code]).toEqual([403, "agent_rooms_only"]);
    expect((await messages(ben, dm.id)).map((m) => m.text)).not.toContain("hi");
    expect((await post(ben, ops, "@Ada status?", "r1")).status).toBe(201);
    expect(await inbox(ada, ops)).toMatchObject({ wakes: true, grant: "discuss" });

    // The message: the §11 string exists in both languages ...
    for (const l of ["en", "zh-CN"]) expect(JSON.parse(src(`apps/web/src/i18n/${l}.json`))["sharing.roomsOnly"]).toMatch(/\{agent\}/);
    // ... but a refused send's code reaches the composer through unsentReason, which has no case for it (default "").
    const unsent = src("apps/web/src/unsent.ts");
    expect(unsent).toMatch(/case "agent_rooms_only":[^\n]*sharing\.roomsOnly/);
    expect(unsent).toMatch(/case "agent_not_shared":/);
  });

  it("3. revoke stops new work within 5 s and cancels queued items", async () => {
    const { owner, person, agent, x, inbox, put, dmOf, post, messages, audit } = await boot();
    const ada = await agent("Ada");
    const ben = await person("ben@example.com");
    const share = (talk: boolean) => put(owner, ada, { people: [{ id: ben.id, ...g(true, talk, false) }], rooms: [], workspace: null });
    expect((await share(true)).status).toBe(204);
    // Work in progress: Ben's first DM post, claimed. Queued behind it: two more posts, not yet handed out.
    const dm = (await dmOf(ben, ada))!;
    expect((await post(ben, dm.id, "please look", "b0")).status).toBe(201);
    const cl = await j(await x(ada, "POST", "/claim", { conversationId: dm.id }));
    expect(cl.claimId).toEqual(expect.any(String));
    expect((await x(ada, "POST", "/working", { conversationId: dm.id, on: true, claimId: cl.claimId })).status).toBe(200);
    expect((await post(ben, dm.id, "one", "b1")).status).toBe(201);
    expect((await post(ben, dm.id, "two", "b2")).status).toBe(201);

    const t0 = Date.now();
    expect((await share(false)).status).toBe(204);
    // Queued items are withdrawn at once (audited, Ben told once), and nothing of his is handed out.
    // All three of Ben's items are withdrawn: the claimed one and the two queued behind it.
    expect(await audit("sharing.withdrawn")).toEqual([`${ada.id} 3 item(s) (person:${ben.id})`]);
    expect((await messages(ben, dm.id)).filter((m) => m.noticeReason === "sharing.revoked")).toHaveLength(1);
    expect(await inbox(ada, dm.id, 0)).toBeUndefined();
    // The open claim is told to stop on its next renewal, and its reply is kept back.
    const renew = await x(ada, "POST", "/working", { conversationId: dm.id, on: true, claimId: cl.claimId });
    expect([renew.status, (await j(renew)).code]).toEqual([409, "revoked"]);
    const reply = await x(ada, "POST", "/reply", { conversationId: dm.id, text: "done", claimId: cl.claimId });
    expect([reply.status, (await j(reply)).code]).toEqual([409, "revoked"]);
    expect((await messages(ben, dm.id)).map((m) => m.text)).not.toContain("done");
    // New work is refused.
    const refused = await post(ben, dm.id, "three", "b3");
    expect([refused.status, (await j(refused)).code]).toEqual([403, "agent_not_shared"]);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("4. a room admin can't add an unshared agent or give it execute: API 403, and the web hides or greys the controls", async () => {
    const { owner, call, person, agent, put } = await boot();
    const ada = await agent("Ada");
    const ops = (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [] }))).id as string;
    const rae = await person("rae@example.com", [ops]), ben = await person("ben@example.com", [ops]);
    expect((await call(owner, "PUT", `/api/rooms/${ops}/admins/${rae.id}`)).status).toBe(204);
    // Rae may talk to Ada; Ben, who reads #ops, may not.
    expect((await put(owner, ada, { people: [{ id: rae.id, ...g(true, true, false) }], rooms: [], workspace: null })).status).toBe(204);

    const add = await call(rae, "POST", `/api/rooms/${ops}/members`, { agentId: ada.id });
    expect([add.status, (await j(add)).code]).toEqual([403, "agent_not_shared"]);
    for (const r of [
      await put(rae, ada, { people: [{ id: ben.id, ...g(true, true, true) }], rooms: [], workspace: null }),
      await put(rae, ada, { people: [], rooms: [{ id: ops, ...g(true, true, true) }], workspace: null }),
    ]) expect([r.status, (await j(r))]).toEqual([403, expect.objectContaining({ code: "forbidden_perm", perm: "agent.share", resource: `agent:${ada.id}` })]);
    expect((await j(await call(owner, "GET", `/api/agents/${ada.id}/sharing`))).people).toEqual([expect.objectContaining({ id: rae.id, execute: false })]);

    // UI: the sharing panel is read-only without canEdit (no save, the notSharer line), and the room-admins agent picker
    // greys an agent not shared with every reader, naming why.
    const panel = src("apps/web/src/SharingPanel.tsx");
    expect(panel).toMatch(/const ro = !saved\.canEdit/);
    expect(panel).toMatch(/<fieldset [^>]*disabled=\{ro\}/);
    expect(panel).toContain(`tr("sharing.notSharer")`);
    const admins = src("apps/web/src/RoomAdmins.tsx");
    expect(admins).toContain("aria-disabled");
    expect(admins).toContain("roomAdmins.agentNotShared");
  });

  it("5. web and API go through the same #1633/#1672 permission check", async () => {
    // Each route the web calls is declared once in the contract with its #1672 verb and resource; the server registers that table.
    const route = (method: string, pattern: string) => M1_ROUTES.find((r) => r.method === method && r.pattern === pattern);
    expect(route("PUT", "/api/agents/:id/sharing")).toMatchObject({ verb: "agent.share", resource: "agent:id" });
    expect(route("GET", "/api/agents/:id/sharing")).toMatchObject({ resource: "agent:id" });
    for (const m of ["PUT", "DELETE"]) expect(route(m, "/api/rooms/:id/admins/:personId")).toMatchObject({ verb: "room.manage", resource: "room:id" });
    expect(route("POST", "/api/rooms/:id/members")).toMatchObject({ verb: "room.manage", resource: "room:id" });
    expect(src("packages/server/src/adapters/http/server.ts")).toMatch(/for \(const p of M1_ROUTES\) registry\.register\(p\)/);
    // The web calls those same routes and takes what it may do from the server's answer, not its own rule.
    const api = src("apps/web/src/api.ts");
    expect(api).toMatch(/"PUT", `\/api\/agents\/\$\{Api\.id\(agentId\)\}\/sharing`/);
    expect(api).toMatch(/"PUT", `\/api\/rooms\/\$\{Api\.id\(roomId\)\}\/admins\/\$\{Api\.id\(personId\)\}`/);
    expect(src("apps/web/src/RoomAdmins.tsx")).toMatch(/canManage === true/);

    // And the server answers a refused member with the evaluator's own perm and resource, as the web reads it.
    const { owner, call, person, agent } = await boot();
    const ada = await agent("Ada");
    const ops = (await j(await call(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [] }))).id as string;
    const kai = await person("kai@example.com", [ops]), pat = await person("pat@example.com");
    expect((await call(owner, "PUT", `/api/agents/${ada.id}/sharing`, { people: [{ id: kai.id, ...g(true, false, false) }], rooms: [], workspace: null })).status).toBe(204);
    const share = await call(kai, "GET", `/api/agents/${ada.id}/sharing`);
    expect([share.status, await j(share)]).toEqual([403, expect.objectContaining({ code: "forbidden_perm", perm: "agent.share" })]);
    const appoint = await call(kai, "PUT", `/api/rooms/${ops}/admins/${pat.id}`);
    expect([appoint.status, await j(appoint)]).toEqual([403, expect.objectContaining({ code: "forbidden_perm", perm: "room.manage", resource: `room:${ops}` })]);
  });

  it("6. en and zh-CN strings for every §11 key, and the sharing guide in both languages", () => {
    const en = JSON.parse(src("apps/web/src/i18n/en.json")) as Record<string, string>;
    const zh = JSON.parse(src("apps/web/src/i18n/zh-CN.json")) as Record<string, string>;
    // The design's §11 table; sharing.removed_from_room ships as the notice-reason key the server's noticeReason names.
    const keys = ["sharing.title", "sharing.onlyMe", "sharing.people", "sharing.rooms", "sharing.workspace", "sharing.see", "sharing.talk",
      "sharing.execute", "sharing.executeWarn", "sharing.notSharer", "sharing.roomsOnly", "sharing.wontAnswer", "sharing.revoked",
      "notice.reason.sharing.removed_from_room", "sharing.notSharedRoom", "sharing.peerNoExecute", "sharing.sharedWithMe",
      "roomAdmins.title", "roomAdmins.creator", "perm.agent.talk", "perm.agent.execute", "perm.agent.share"];
    for (const k of keys) {
      expect(en[k], `en ${k}`).toEqual(expect.stringMatching(/\S/));
      expect(zh[k], `zh-CN ${k}`).toEqual(expect.stringMatching(/\S/));
      expect(zh[k], `zh-CN ${k} is translated`).not.toBe(en[k]);
    }
    const guide = (f: string) => { expect(existsSync(join(ROOT, f)), f).toBe(true); return src(f); };
    const enDoc = guide("docs/guide/sharing.md"), zhDoc = guide("docs/guide/sharing.zh-CN.md");
    for (const d of [enDoc, zhDoc]) expect(d.match(/^## [1-5]\. /gm)).toHaveLength(5);
    for (const h of ["Share an agent", "What each grant does", "Room admins", "Shared with me", "Stop sharing"]) expect(enDoc).toContain(h);
    for (const h of ["共享智能体", "房间管理员", "共享给我的", "停止共享"]) expect(zhDoc).toContain(h);
  });
});
