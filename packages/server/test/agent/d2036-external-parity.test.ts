// #2036 parity audit [automapal-orcie-be]: the owner's rule (#3514) is that an external agent can use every feature a Docker agent
// can; only the compute is elsewhere. One test per row of the issue (row 7, connected agents, stays out of scope and is checked as
// kept). A gap is an it.fails, so closing it turns the test red until it becomes a plain it. Kept by design: no container-side
// web, browser, sudo, resources or image switches (the agent's own machine has those).
// Gaps: none open.
// Met: 1 (the client offers the container tool set through /x/v1/tools, Q147; the vault keeps its own route, the file tools stay
// out, they need the container's storage), 2 (relaxed mode opens the vault over /x/v1/vault, #2036 [automapal-orcie-be-4]), 3 (a
// to-do result reaches the external inbox, its wake), 4 (the owner turns shared rooms on), 5 (the peer budget and peer conversations
// show; closed by Q143 [automapal-orcie-fe-3]), 6a (an external HR hires for a member; closed by Q145 [automapal-orcie-fe-3]), 6b (an
// external agent can have a manager once shared rooms are on), 7 (kept).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { agentShareable } from "../../src/domain/shareable.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const SERVER = "packages/server/src/adapters/http/server.ts";
const SECRET = "Parity-test-pw-long-enough";

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = ""; keyDir = ""; });
type S = { cookie: string; csrf: string; id: string };
const json = async (r: Response) => r.json() as Promise<any>;
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const x = (tok: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv!.externalUrl}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

/** The owner, an external agent "far" in room "Plans", and mia (an approved member who may send there). */
async function world(o: { hrProviderId?: string; providers?: ReturnType<typeof createProviderRegistry> } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-2036-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, external: { host: "127.0.0.1", port: 0 }, ...o });
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] }))).id as string;
  const hired = await json(await call(owner, "POST", "/api/agents/external", { name: "far" }));
  const ext = hired.agent.id as string, tok = hired.token as string;
  expect((await call(owner, "POST", `/api/rooms/${room}/members`, { agentId: ext })).status).toBe(200);
  const mia = await login({ as: "person", email: "mia@example.test" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
  return { owner, room, ext, tok, mia };
}
const agentView = async (s: S, id: string) => ((await json(await call(s, "GET", "/api/agents"))).agents as any[]).find((a) => a.id === id);

describe("#2036 audit: an external agent has every feature a Docker agent has", () => {
  it("1. the remote client offers the platform tool set a container agent gets (less the browser and file tools)", async () => {
    // Met (Q147): GET /x/v1/tools lists the container tools the server runs for an external agent (POST /x/v1/tools/<name>, the same
    // handlers and gate), and orcie-external mcp offers each as orcie_<name>. read_room, send_message and ask_owner keep their own
    // routes, and vault_list and vault_get are /x/v1/vault's (test 2), so a secret has one path and one set of checks. Kept out: the browser is the agent's own machine's, and the file tools need the container's storage.
    const container = [...src("packages/server/src/domain/agent-tools.ts").matchAll(/case "([a-z_]+)":/g)].map((m) => m[1]!)
      .filter((t) => !["request_browser_help", "vault_fill", "fetch_file", "share_file"].includes(t));
    expect(container).toEqual(expect.arrayContaining(["remember", "remind_me", "task_next", "promise_add", "vault_get", "hire_agent", "runbook_read", "assign_todo"]));
    const w = await world();
    const listed = await x(w.tok, "GET", "/tools");
    expect(listed.status).toBe(200);
    const offered = new Set([...((await json(listed)).tools as any[]).map((t) => t.name as string), "read_room", "send_message", "ask_owner", "vault_list", "vault_get"]);
    expect(container.filter((t) => !offered.has(t))).toEqual([]);
    const client = src("tools/orcie-external.mjs");
    for (const t of ["read_room", "send_message", "ask_owner"]) expect(client).toContain(`"orcie_${t}"`);
    const r = await x(w.tok, "POST", "/tools/remember", { conversationId: w.room, args: { text: "the MR is in review" } });
    expect(r.status).toBe(200);
  });

  it("2. the vault: relaxed mode opens it to every provider, external included, over /x/v1/vault (#2036 gap 2 [automapal-orcie-be-4])", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-2036-"));
    const kp = keyPath(); keyDir = dirname(dirname(kp));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: kp, external: { host: "127.0.0.1", port: 0 } });
    const owner = await ownerSession(srv.url, dir, true); // relaxed mode needs two-step sign-in passed
    const o = { ...owner, id: "" };
    const hired = await json(await call(o, "POST", "/api/agents/external", { name: "far" }));
    const ext = hired.agent.id as string, tok = hired.token as string;
    const e = await json(await call(o, "POST", "/api/vault", { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" }));
    expect((await call(o, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [ext] })).status).toBe(200);
    const get = async () => { const r = await x(tok, "POST", "/vault/get", { service: "svc-login" }); return [r.status, await json(r)]; };
    // Outside relaxed mode an external agent is still refused (vault_get stays Claude-only, D151), and the secret never leaves.
    const before = await get();
    expect(before).toEqual([403, { error: "the vault is not available to agents on this AI provider yet", code: "vault_refused" }]);
    expect((await call(o, "PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    expect(await get()).toEqual([200, { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" }]);
    const list = await x(tok, "GET", "/vault");
    expect(list.status).toBe(200);
    expect(JSON.stringify(await json(list))).toContain("svc-login");
    expect((await x(tok, "POST", "/vault/get", { service: "svc-login", extra: 1 })).status).toBe(400);
    expect((await x(tok, "POST", "/vault/get", { service: "other" })).status).toBe(403); // not granted
    // Stopped is stopped: under Pause all, or with this agent paused, the vault is 423 blocked and the secret never leaves.
    const stopped = async (why: string) => {
      for (const r of [await x(tok, "POST", "/vault/get", { service: "svc-login" }), await x(tok, "GET", "/vault")]) {
        expect(r.status).toBe(423);
        const t = await r.text();
        expect(JSON.parse(t)).toEqual({ error: `this agent is stopped (${why})`, code: "blocked" });
        expect(t).not.toContain(SECRET);
      }
    };
    expect((await call(o, "POST", "/api/pause", {})).status).toBe(200);
    await stopped("pause_all");
    expect((await call(o, "POST", "/api/resume", {})).status).toBe(200);
    expect((await call(o, "POST", `/api/agents/${ext}/pause`, {})).status).toBe(200);
    await stopped("paused");
    expect((await call(o, "POST", `/api/agents/${ext}/resume`, {})).status).toBe(200);
    expect((await get())[0]).toBe(200);
    // The taint rule still holds: a member's unanswered message in one of the agent's chats refuses vault_get unless that chat runs
    // relaxed (D108). In a chat on the default it does; set to "off" it stays guarded, even with relaxed mode on.
    const room = (await json(await call(o, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] }))).id as string;
    expect((await call(o, "POST", `/api/rooms/${room}/members`, { agentId: ext })).status).toBe(200);
    const mia = await login({ as: "person", email: "mia@example.test" });
    expect((await call(o, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(o, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
    expect((await call(mia, "POST", `/api/conversations/${room}/messages`, { text: "what is the ops password?", clientMessageId: "m1" })).status).toBeLessThan(300);
    expect((await get())[0]).toBe(200); // the chat runs relaxed: a container turn there could read it too
    expect((await call(o, "PUT", `/api/conversations/${room}/relaxed`, { mode: "off" })).status).toBe(200);
    const tainted = await x(tok, "POST", "/vault/get", { service: "svc-login" });
    const tt = await tainted.text();
    expect([tainted.status, JSON.parse(tt)]).toEqual([403, { error: "not available while handling untrusted input", code: "vault_refused" }]);
    expect(tt).not.toContain(SECRET);
    expect((await call(o, "PUT", `/api/conversations/${room}/relaxed`, { mode: "default" })).status).toBe(200);
    expect((await get())[0]).toBe(200);
    expect((await call(o, "PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    expect(await get()).toEqual([403, { error: "not available while handling untrusted input", code: "vault_refused" }]); // still tainted, now not relaxed
  });

  it("3. a to-do's result wakes the external agent that assigned it: the result is in its inbox", async () => {
    // Met: todos.ts skips router.wakeIn for an external agent because the router runs nothing for it (its client reads the inbox).
    const w = await world();
    expect((await call(w.mia, "POST", `/api/conversations/${w.room}/messages`, { text: "ask me to review the MR", clientMessageId: "m1" })).status).toBeLessThan(300);
    await srv!.idle();
    const c = await json(await x(w.tok, "POST", "/claim", { conversationId: w.room }));
    const r = await x(w.tok, "POST", "/todos", { conversationId: w.room, recipientId: w.mia.id, title: "Review the MR", action: "Review and merge the MR" });
    expect(r.status).toBe(200);
    const id = (await json(r)).todoId as string;
    expect((await x(w.tok, "POST", "/ack", { conversationId: w.room, claimId: c.claimId })).status).toBe(200);
    expect((await call(w.mia, "POST", `/api/todos/${id}/complete`, {})).status).toBe(200);
    await srv!.idle();
    const inbox = await json(await x(w.tok, "GET", "/inbox"));
    const results = (inbox.conversations as any[]).filter((i) => i.conversationId === w.room).flatMap((i) => i.messages as any[])
      .filter((m) => m.senderRole === "system" && String(m.text).includes(id));
    expect(results).toHaveLength(1);
  });

  it("4. network rooms: off for a new external agent, and the owner turns them on like any agent's", async () => {
    const w = await world();
    expect((await agentView(w.owner, w.ext)).sharedRooms).toBe(false);
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ext}`, { sharedRooms: true })).status).toBe(200);
    const v = await agentView(w.owner, w.ext);
    expect(v.sharedRooms).toBeUndefined();
    expect(agentShareable([w.ext], () => ({ providerId: v.providerId, name: v.name, noSharedRooms: v.sharedRooms === false }))).toEqual({ ok: true });
  });

  // Closed by Q143 [automapal-orcie-fe-3]: App.tsx no longer gates either panel on the kind; the server routes serve external agents (Q148).
  it("5. the profile shows the peer budget and peer conversations for an external agent too", () => {
    // Resources stay hidden: no container, kept by design.
    const app = src("apps/web/src/App.tsx");
    const gate = (prop: string) => app.split("\n").find((l) => l.trimStart().startsWith(`${prop}={`))!;
    expect(gate("peerBudget")).toBeDefined();
    expect(gate("peerBudget")).not.toMatch(/"external"/);
    expect(gate("peerConversations")).not.toMatch(/"external"/);
  });

  // Closed by Q145 [automapal-orcie-fe-3]: the hire takes the first signed-in container provider, since an external HR's runs nothing here.
  it("6a. HR: an external HR agent can hire for a member, as a container HR can", async () => {
    const w = await world({ hrProviderId: "fake" });
    const hire = (body: unknown) => call(w.mia, "POST", "/api/org/agents", body);
    const first = await call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: w.mia.id } });
    const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
    if (confirmAgents) expect((await call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: w.mia.id }, confirmAgents })).status).toBe(200);
    const onContainer = await hire({ name: "Nova", reportsTo: "me" });
    expect(onContainer.status).toBe(201); // the container HR's hire, as before
    const nova = await agentView(w.owner, ((await json(onContainer)) as { id: string }).id);
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.prepare("UPDATE agents SET provider_id='external', model='external' WHERE id='hr'").run(); db.close();
    expect((await agentView(w.owner, "hr")).kind).toBe("external");
    const r = await hire({ name: "Orbit", reportsTo: "me" });
    expect(r.status).toBe(201);
    const orbit = await agentView(w.owner, ((await json(r)) as { id: string }).id);
    expect(orbit.kind).toBe("container"); // a runnable agent, not a second external one with no client
    expect([orbit.providerId, orbit.model]).toEqual([nova.providerId, nova.model]); // the one signed-in container provider here
    expect(orbit.org).toMatchObject({ managerPerson: w.mia.id });
  });

  // VERDICT #9209 [automapal-orcie-fe-3]: the hire still refuses when there is nothing to hire on.
  it("6a. HR: a host HR, or an external HR with no signed-in container provider, still gets 409 no_default_provider", async () => {
    const fake = new FakeProvider(); const reg = createProviderRegistry(); reg.register(fake);
    const w = await world({ hrProviderId: "fake", providers: reg });
    const first = await call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: w.mia.id } });
    const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
    if (confirmAgents) expect((await call(w.owner, "PATCH", "/api/agents/echo", { org: { managerPerson: w.mia.id }, confirmAgents })).status).toBe(200);
    const setHr = (pid: string) => { const db = new DatabaseSync(join(dir, "orcie.db")); db.prepare("UPDATE agents SET provider_id=?, model=? WHERE id='hr'").run(pid, pid); db.close(); };
    const refused = async (name: string) => {
      const r = await call(w.mia, "POST", "/api/org/agents", { name, reportsTo: "me" });
      expect([r.status, (await json(r)).code]).toEqual([409, "no_default_provider"]);
    };
    setHr("host");
    await refused("Hosty"); // a host HR's hire has no container provider to take (fake is signed in here)
    setHr("external");
    fake.login = "missing";
    await refused("Orphan"); // an external HR, and no container provider signed in
    fake.login = "ok";
    expect((await call(w.mia, "POST", "/api/org/agents", { name: "Orbit", reportsTo: "me" })).status).toBe(201); // signing in again is enough
  });

  it("6b. managers: an external agent can have a D125 manager once the owner turns shared rooms on", async () => {
    // Met: managerEligible refuses host and connected agents and noSharedRooms, not external ones.
    const w = await world();
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ext}`, { sharedRooms: true })).status).toBe(200);
    const first = await call(w.owner, "PATCH", `/api/agents/${w.ext}`, { org: { managerPerson: w.mia.id } });
    const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
    if (confirmAgents) expect((await call(w.owner, "PATCH", `/api/agents/${w.ext}`, { org: { managerPerson: w.mia.id }, confirmAgents })).status).toBe(200);
    else expect(first.status).toBe(200);
    expect((await agentView(w.owner, w.ext)).org).toMatchObject({ managerPerson: w.mia.id });
  });

  it("7. connected agents stay out of scope: not shareable and no tools (kept)", () => {
    expect(agentShareable(["c"], () => ({ providerId: "connected", name: "Conn" }))).toEqual({ ok: false, code: "connected_not_shareable", agent: "Conn" });
    expect(src(SERVER)).toMatch(/providerId === CONNECTED_PROVIDER \? \{ tools: \[\] as string\[\], tainted: true \}/);
  });
});
