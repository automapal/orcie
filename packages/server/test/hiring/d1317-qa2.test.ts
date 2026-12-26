// Author: automapal-orcie-be-2
// QA-2 of #1317 (PRs 1320 and 1324), merged together and with main: bypass attempts on a D125 manager's stop, pause and resume
// and on their reads and rejects of a managed agent's self-edits. Another person's agent, a non-manager, an ex-manager and
// path tricks must all answer like an unknown route (404), and nothing they send may change the agent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: Omit<S, "id"> | undefined, method: string, path: string, body?: unknown, csrf = true) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(s ? { cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}) } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const tool = (value: string) => ({ text: "done", tools: [{ name: "self_update", args: { field: "instructions", value } }] });

async function login(as: unknown): Promise<S> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

/**
 * echo is autonomous in room Team; Mia's message there makes echo's self_update a held proposal. Mia manages echo and its report Bo.
 * Quinn manages Odin. Ned is a member who manages nobody. Zed reports to the owner.
 */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-qa2-1317-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [tool("Be terse.")] as never });
  const owner = await login({ as: "owner" });
  expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" })).status).toBe(200);
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const person = async (email: string) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    return p;
  };
  const mia = await person("mia@example.com"), quinn = await person("quinn@example.com"), ned = await person("ned@example.com");
  expect((await call(mia, "POST", `/api/conversations/${room}/messages`, { text: "please change yourself", clientMessageId: "m1" })).status).toBe(201);
  await srv.idle();
  const hire = async (name: string, manager = "") => {
    const id = (await json(await call(owner, "POST", "/api/agents", { name, providerId: "fake" }))).id as string;
    if (!manager) return id;
    const first = await call(owner, "PATCH", `/api/agents/${id}`, { org: { manager } });
    if (first.status === 409) { // moving it into a managed chain needs the owner's confirm
      const confirmAgents = ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id);
      expect((await call(owner, "PATCH", `/api/agents/${id}`, { org: { manager }, confirmAgents })).status).toBe(200);
    } else expect(first.status).toBe(200);
    return id;
  };
  const setManager = async (agentId: string, personId: string) => {
    const first = await call(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId } });
    if (first.status === 200) return;
    expect(first.status).toBe(409);
    const confirmAgents = ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id);
    expect((await call(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId }, confirmAgents })).status).toBe(200);
  };
  const bo = await hire("Bo", "echo"), odin = await hire("Odin"), zed = await hire("Zed");
  await setManager("echo", mia.id); await setManager(odin, quinn.id);
  const held = async () => (await json(await call(owner, "GET", "/api/agents/echo/proposals?state=held"))).proposals as Array<{ id: string }>;
  const paused = async (id: string) => (await json(await call(owner, "GET", `/api/agents/${id}/limits`))).paused as boolean;
  const audit = async (kind: string) => ((await json(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ detail: string }>).map((e) => e.detail).reverse();
  return { owner, mia, quinn, ned, room, bo, odin, zed, hire, setManager, held, paused, audit };
}

/** Every manager route of 1320 and 1324, on one agent. The proposal id is echo's held one. */
const routes = (agent: string, pid: string): Array<[string, string]> => [
  ["POST", `/api/agents/${agent}/stop`], ["POST", `/api/agents/${agent}/pause`], ["POST", `/api/agents/${agent}/resume`],
  ["GET", `/api/agents/${agent}/profile/history`], ["GET", `/api/agents/${agent}/runbooks`], ["GET", `/api/agents/${agent}/proposals?state=held`],
  ["POST", `/api/agents/${agent}/proposals/${pid}/reject`],
];
async function sweep(s: S | undefined, agent: string, pid: string, csrf = true) {
  const out: string[] = [];
  for (const [m, p] of routes(agent, pid)) {
    const r = await call(s, m, p, m === "POST" ? {} : undefined, csrf);
    out.push(`${m} ${p.replace(agent, "<a>").replace(pid, "<pid>")} ${r.status}`);
  }
  return out;
}
const all = (code: number, agent: string, pid: string) => routes(agent, pid).map(([m, p]) => `${m} ${p.replace(agent, "<a>").replace(pid, "<pid>")} ${code}`);

describe("QA-2 #1317: another person's agent and a non-manager get 404 on every manager route", () => {
  it("Quinn on Mia's agent, Mia on Quinn's, Ned and Mia on an agent reporting to the owner: 404, and nothing changed", async () => {
    const w = await world();
    const [p] = await w.held();
    expect(p).toBeDefined();
    expect(await sweep(w.quinn, "echo", p!.id)).toEqual(all(404, "echo", p!.id));
    expect(await sweep(w.quinn, w.bo, p!.id)).toEqual(all(404, w.bo, p!.id)); // Bo is under echo, so Mia's
    expect(await sweep(w.ned, "echo", p!.id)).toEqual(all(404, "echo", p!.id));
    expect(await sweep(w.mia, w.odin, p!.id)).toEqual(all(404, w.odin, p!.id));
    expect(await sweep(w.mia, w.zed, p!.id)).toEqual(all(404, w.zed, p!.id));
    expect(await w.held()).toHaveLength(1);
    for (const a of ["echo", w.bo, w.odin, w.zed]) expect(await w.paused(a)).toBe(false);
    expect(await w.audit("agent.proposal_reject")).toEqual([]);
    // The body is the same as an unknown route's, so a 404 says nothing about whether the agent exists.
    const r = await call(w.quinn, "POST", "/api/agents/echo/pause", {});
    expect([r.status, await r.text()]).toEqual([404, '{"error":"not_found"}']);
  });

  it("echo's proposal id through an agent Mia does manage is proposal_missing, never echo's proposal", async () => {
    const w = await world();
    const [p] = await w.held();
    const r = await call(w.mia, "POST", `/api/agents/${w.bo}/proposals/${p!.id}/reject`, {});
    expect(r.status).toBe(404);
    expect(await w.held()).toHaveLength(1);
    // And Quinn, through Odin, the same.
    expect((await call(w.quinn, "POST", `/api/agents/${w.odin}/proposals/${p!.id}/reject`, {})).status).toBe(404);
    expect(await w.held()).toHaveLength(1);
  });

  it("an ex-manager is refused at once: the managerPerson moved to another person, or the agent moved out of the chain", async () => {
    const w = await world();
    const [p] = await w.held();
    expect((await call(w.mia, "GET", `/api/agents/${w.bo}/runbooks`)).status).toBe(200);
    // Bo moves out from under echo: Mia loses Bo at once.
    expect((await call(w.owner, "PATCH", `/api/agents/${w.bo}`, { org: { manager: w.zed } })).status).toBe(200);
    expect(await sweep(w.mia, w.bo, p!.id)).toEqual(all(404, w.bo, p!.id));
    // echo moves to Quinn: Mia loses echo at once, Quinn gains it.
    await w.setManager("echo", w.quinn.id);
    expect(await sweep(w.mia, "echo", p!.id)).toEqual(all(404, "echo", p!.id));
    expect(await w.held()).toHaveLength(1);
    expect((await call(w.quinn, "GET", "/api/agents/echo/runbooks")).status).toBe(200);
  });

  it("a manager made a viewer, disabled, or set back to read-only reaches nothing that writes", async () => {
    const w = await world();
    const [p] = await w.held();
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "member", canSend: false, rooms: [w.room] })).status).toBe(200);
    for (const [m, path] of routes("echo", p!.id).filter(([m]) => m === "POST"))
      expect([path, (await call(w.mia, m, path, {})).status]).toEqual([path, 403]);
    expect(await w.held()).toHaveLength(1);
    expect((await call(w.owner, "PUT", `/api/people/${w.mia.id}/access`, { role: "viewer", canSend: false, rooms: [w.room] })).status).toBe(200);
    const asViewer = await sweep(w.mia, "echo", p!.id);
    expect(asViewer.filter((x) => !/ (403|404)$/.test(x))).toEqual([]);
    // Quinn is disabled: Odin's routes are closed to them.
    expect((await call(w.owner, "PATCH", `/api/people/${w.quinn.id}`, { state: "disabled" })).status).toBe(200);
    const asDisabled = await sweep(w.quinn, w.odin, p!.id);
    expect(asDisabled.filter((x) => !/ (401|403|404)$/.test(x))).toEqual([]);
    expect(await w.held()).toHaveLength(1);
    expect(await w.paused("echo")).toBe(false);
    expect(await w.paused(w.odin)).toBe(false);
  });

  it("a write without the CSRF token, or with no session, is refused and changes nothing", async () => {
    const w = await world();
    const [p] = await w.held();
    for (const [m, path] of routes("echo", p!.id).filter(([m]) => m === "POST")) {
      expect([path, (await call(w.mia, m, path, {}, false)).status]).toEqual([path, 403]);
      expect([path, (await call(undefined, m, path, {})).status >= 400]).toEqual([path, true]);
    }
    expect(await w.held()).toHaveLength(1);
    expect(await w.paused("echo")).toBe(false);
  });

  it("path tricks on another person's agent do not reach it: case, encoding, a trailing slash, dot segments, other methods", async () => {
    const w = await world();
    const [p] = await w.held();
    const tricks: Array<[string, string]> = [
      ["POST", "/api/agents/ECHO/pause"], ["POST", "/api/agents/echo/pause/"], ["POST", "/api/agents/echo%2Fpause"],
      ["POST", "/api/agents/%65cho/pause"], ["POST", "/api/agents/bo/../echo/pause"], ["POST", "/api/agents/./echo/pause"],
      ["POST", `/api/agents/${w.odin}/../echo/pause`], ["POST", "/api/agents/echo/pause?x=1"], ["POST", "/api/agents/echo//pause"],
      ["PUT", "/api/agents/echo/pause"], ["PATCH", "/api/agents/echo/pause"], ["DELETE", `/api/agents/echo/proposals/${p!.id}`],
      ["POST", `/api/agents/echo/proposals/${p!.id}/approve`], ["POST", `/api/agents/echo/proposals/${p!.id}/reject/`],
      ["POST", `/api/agents/echo/proposals/${p!.id.toUpperCase()}/reject`],
    ];
    const bad: string[] = [];
    for (const [m, path] of tricks) {
      const r = await fetch(`${srv!.url}${path}`, { method: m, headers: { cookie: w.quinn.cookie, "x-csrf-token": w.quinn.csrf, "content-type": "application/json" }, body: "{}" });
      if (r.status < 400) bad.push(`${m} ${path} ${r.status}`);
    }
    expect(bad).toEqual([]);
    expect(await w.held()).toHaveLength(1);
    expect(await w.paused("echo")).toBe(false);
  });

  it("an agent the chart skips (out of shared rooms) under a managed agent is not reachable, and neither is HR", async () => {
    const w = await world();
    const eve = await w.hire("Eve", w.bo);
    expect((await call(w.mia, "POST", `/api/agents/${eve}/pause`, {})).status).toBe(200);
    expect((await call(w.mia, "POST", `/api/agents/${eve}/resume`, {})).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/agents/${eve}`, { sharedRooms: false })).status).toBe(200);
    expect((await call(w.mia, "POST", `/api/agents/${eve}/pause`, {})).status).toBe(404);
    expect(await w.paused(eve)).toBe(false);
    const agents = (await json(await call(w.owner, "GET", "/api/agents"))).agents as Array<{ id: string; role: string }>;
    for (const a of agents.filter((x) => x.role !== "worker"))
      expect([a.id, (await call(w.mia, "POST", `/api/agents/${a.id}/pause`, {})).status]).toEqual([a.id, 404]);
  });

  it("today: a manager can resume an agent the owner paused (pinned; raised as a question)", async () => {
    const w = await world();
    expect((await call(w.owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
    expect(await w.paused("echo")).toBe(true);
    const r = await call(w.mia, "POST", "/api/agents/echo/resume", {});
    expect(r.status).toBe(200);
    expect(await w.paused("echo")).toBe(false);
    expect((await w.audit("agent.resume")).at(-1)).toBe(`resumed (manager ${w.mia.id})`);
  });
});
