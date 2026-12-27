// #1317 item (members, self-edit): a D125 manager reads a managed agent's profile history, runbooks and held proposals, and rejects
// a held proposal. Revert, runbook writes and approve stay owner only. Another agent answers 404, a read-only manager's reject 403,
// both audited owner.refused. [automapal-orcie-be-3]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S & { id: string }> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const tool = (value: string) => ({ text: "done", tools: [{ name: "self_update", args: { field: "instructions", value } }] });

/** echo is autonomous, in a room Mia can post to; Mia's message makes its self_update a held proposal; Mia then manages echo. */
async function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d125-se-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [tool("Be terse.")] as never });
  const owner = await login({ as: "owner" });
  expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" })).status).toBe(200);
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const people = async (email: string, canSend: boolean) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend, rooms: [room] })).status).toBe(200);
    return p;
  };
  const mia = await people("mia@example.com", true), ned = await people("ned@example.com", true);
  expect((await call(mia, "POST", `/api/conversations/${room}/messages`, { text: "please change yourself", clientMessageId: "m1" })).status).toBe(201);
  await srv.idle();
  expect((await call(owner, "PUT", "/api/agents/echo/runbooks/deploy", { text: "Step one." })).status).toBe(200);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  expect(first.status).toBe(409);
  const confirmAgents = ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id);
  expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  const other = (await json(await call(owner, "POST", "/api/agents", { name: "Zed", providerId: "fake" }))).id as string;
  const audit = async (kind: string) => ((await json(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ agentId?: string; detail: string }>).reverse();
  const held = async (s: S) => (await json(await call(s, "GET", "/api/agents/echo/proposals?state=held"))).proposals as Array<{ id: string; to: string }>;
  return { owner, mia, ned, room, other, audit, held };
}

describe("#1317: a manager and a managed agent's self-edits", () => {
  it("reads history, runbooks and held proposals, and rejects a held proposal, audited with the manager", async () => {
    const { mia, audit, held } = await setup();
    const h = await call(mia, "GET", "/api/agents/echo/profile/history");
    expect(h.status).toBe(200);
    expect(((await json(h)).versions as Array<{ runbook?: string }>).some((v) => v.runbook === "deploy")).toBe(true);
    const list = await call(mia, "GET", "/api/agents/echo/runbooks");
    expect(list.status).toBe(200);
    expect(((await json(list)).runbooks as Array<{ name: string }>).map((r) => r.name)).toEqual(["deploy"]);
    const one = await call(mia, "GET", "/api/agents/echo/runbooks/deploy");
    expect(one.status).toBe(200);
    expect((await json(one)).text).toBe("Step one.");
    const props = await held(mia);
    expect(props.map((p) => p.to)).toEqual(["Be terse."]);
    const r = await call(mia, "POST", `/api/agents/echo/proposals/${props[0]!.id}/reject`, {});
    expect(r.status).toBe(200);
    expect((await json(r)).proposal.state).toBe("rejected");
    expect(await held(mia)).toEqual([]);
    expect((await audit("agent.proposal_reject")).at(-1)!.detail).toBe(`${props[0]!.id} instructions (manager ${mia.id})`);
  });

  it("another agent, an unknown one or another member answers 404; a read-only manager's reject 403; each audited owner.refused", async () => {
    const { owner, mia, ned, room, other, audit, held } = await setup();
    const pid = (await held(owner))[0]!.id;
    for (const [s, path] of [[mia, `/api/agents/${other}/runbooks`], [mia, "/api/agents/nobody/proposals"], [ned, "/api/agents/echo/profile/history"]] as const) {
      const r = await call(s, "GET", path);
      expect(`${r.status} ${await r.text()}`).toBe('404 {"error":"not_found"}');
    }
    const nedReject = await call(ned, "POST", `/api/agents/echo/proposals/${pid}/reject`, {});
    expect(nedReject.status).toBe(404);
    const refused = (await audit("owner.refused")).map((e) => e.detail);
    expect(refused).toEqual(expect.arrayContaining(["GET /api/agents/:id/runbooks (not managed)", "GET /api/agents/:id/proposals (not managed)", "GET /api/agents/:id/profile/history (not managed)", "POST /api/agents/:id/proposals/:pid/reject (not managed)"]));
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    expect((await call(mia, "GET", "/api/agents/echo/proposals")).status).toBe(200); // reading needs no can-send
    const ro = await call(mia, "POST", `/api/agents/echo/proposals/${pid}/reject`, {});
    expect(ro.status).toBe(403);
    expect((await json(ro)).code).toBe("cannot_send");
    expect((await audit("owner.refused")).at(-1)).toMatchObject({ agentId: "echo", detail: "POST /api/agents/:id/proposals/:pid/reject (cannot send)" });
    expect((await held(owner)).map((p) => p.id)).toEqual([pid]);
  });

  it("revert, runbook writes and approve still answer 404 to the manager, and nothing changes", async () => {
    const { owner, mia, held } = await setup();
    const pid = (await held(owner))[0]!.id;
    for (const [m, path, body] of [["POST", "/api/agents/echo/profile/revert", { v: 1 }], ["PUT", "/api/agents/echo/runbooks/deploy", { text: "Mine." }],
      ["DELETE", "/api/agents/echo/runbooks/deploy", undefined], ["POST", `/api/agents/echo/proposals/${pid}/approve`, {}]] as const) {
      const r = await call(mia, m, path, body);
      expect(`${m} ${path} ${r.status} ${await r.text()}`).toBe(`${m} ${path} 404 {"error":"not_found"}`);
    }
    expect((await json(await call(owner, "GET", "/api/agents/echo/runbooks/deploy"))).text).toBe("Step one.");
    expect((await held(owner)).map((p) => p.id)).toEqual([pid]);
  });
});
