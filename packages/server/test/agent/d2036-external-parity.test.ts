// #2036 parity audit [automapal-orcie-be]: the owner's rule (#3514) is that an external agent can use every feature a Docker agent
// can; only the compute is elsewhere. One test per row of the issue (row 7, connected agents, stays out of scope and is checked as
// kept). A gap is an it.fails, so closing it turns the test red until it becomes a plain it. Kept by design: no container-side
// web, browser, sudo, resources or image switches (the agent's own machine has those).
// Gaps: 1 (the remote client lists 6 tools, not the platform set), 2 (vault refused even in relaxed mode). Met: 3 (a to-do result reaches the external inbox, its wake),
// 4 (the owner turns shared rooms on), 6a (an external HR hires for a member; closed by Q145 [automapal-orcie-fe-3]), 6b (an external agent can have a manager once shared rooms are on), 5 (the peer budget and peer conversations show; closed by Q143 [automapal-orcie-fe-3]), 7 (kept).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { agentShareable } from "../../src/domain/shareable.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const SERVER = "packages/server/src/adapters/http/server.ts";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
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
  it.fails("1. the remote client lists the platform tool set a container agent gets (less the browser-only tools)", () => {
    // Gap: orcie-external.mjs offers orcie_inbox, _working, _progress, _ask_owner, _read_room and _send_message only.
    const container = [...src("packages/server/src/domain/agent-tools.ts").matchAll(/case "([a-z_]+)":/g)].map((m) => m[1]!)
      .filter((t) => !["request_browser_help", "vault_fill"].includes(t)); // the browser is the agent's own machine's (kept by design)
    expect(container).toEqual(expect.arrayContaining(["remember", "remind_me", "task_next", "promise_add", "fetch_file", "vault_get", "hire_agent", "runbook_read", "assign_todo"]));
    const client = src("tools/orcie-external.mjs");
    expect(container.filter((t) => !client.includes(`"orcie_${t}"`))).toEqual([]);
  });

  it.fails("2. the vault: relaxed mode opens it to every provider, external included", () => {
    // Gap: vaultProviderOk ends `p !== EXTERNAL_PROVIDER`, so an external agent never gets vault_get, even relaxed.
    const line = src(SERVER).split("\n").find((l) => l.includes("const vaultProviderOk ="))!;
    expect(line).toBeDefined();
    expect(line).not.toMatch(/EXTERNAL_PROVIDER/);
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
