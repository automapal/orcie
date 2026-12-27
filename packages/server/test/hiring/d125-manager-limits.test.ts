// #1317 (lead's call): a D125 manager reads a managed agent's limits and may only lower its limits and autonomy. A raise answers
// 403 only_lower, another agent 404, a read-only manager's write 403 cannot_send; each is audited owner.refused. [automapal-orcie-be-3]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_LIMIT_DEFAULTS } from "@orcie/contract";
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

/** Mia (can send) manages echo; Zed is another agent; the owner sets echo autonomous with 5000 tokens a day. */
async function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d125-lim-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
  const first = await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id } });
  const confirmAgents = first.status === 409 ? ((await json(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
  if (confirmAgents) expect((await call(owner, "PATCH", "/api/agents/echo", { org: { managerPerson: mia.id }, confirmAgents })).status).toBe(200);
  const other = (await json(await call(owner, "POST", "/api/agents", { name: "Zed", providerId: "fake" }))).id as string;
  expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" })).status).toBe(200);
  expect((await call(owner, "PUT", "/api/agents/echo/limits", { dailyTokens: 5000 })).status).toBe(200);
  const audit = async (kind: string) => ((await json(await call(owner, "GET", `/api/audit?kind=${kind}`))).entries as Array<{ agentId?: string; detail: string }>).reverse();
  const limits = async () => json(await call(owner, "GET", "/api/agents/echo/limits"));
  return { owner, mia, room, other, audit, limits };
}

describe("#1317: a manager and a managed agent's limits and autonomy", () => {
  it("reads limits and lowers them and autonomy; the change is audited as usual", async () => {
    const { mia, audit, limits } = await setup();
    const r = await call(mia, "GET", "/api/agents/echo/limits");
    expect(r.status).toBe(200);
    expect(await json(r)).toMatchObject({ agentId: "echo", autonomy: "autonomous", dailyTokens: 5000 });
    expect((await call(mia, "PUT", "/api/agents/echo/limits", { dailyTokens: 4000, dailyActions: 10 })).status).toBe(200);
    expect(await limits()).toMatchObject({ dailyTokens: 4000, dailyActions: 10 });
    expect((await call(mia, "PUT", "/api/agents/echo/limits", { dailyTokens: 4000 })).status).toBe(200); // same value: not a raise
    expect((await call(mia, "PUT", "/api/agents/echo/autonomy", { level: "supervised" })).status).toBe(200);
    expect((await call(mia, "PUT", "/api/agents/echo/autonomy", { level: "supervised" })).status).toBe(200);
    expect((await call(mia, "PUT", "/api/agents/echo/autonomy", { level: "off" })).status).toBe(200);
    expect((await limits()).autonomy).toBe("off");
    expect((await audit("agent.autonomy")).map((e) => e.detail).slice(-2)).toEqual(["autonomous -> supervised", "supervised -> off"]);
  });

  it("a raise, including null back to a higher default, answers 403 only_lower, audited owner.refused, and changes nothing", async () => {
    const { owner, mia, audit, limits } = await setup();
    expect((await call(owner, "PUT", "/api/agents/echo/limits", { dailyActions: 50 })).status).toBe(200);
    expect(5000).toBeLessThan(AGENT_LIMIT_DEFAULTS.dailyTokens);
    for (const body of [{ dailyTokens: 6000 }, { dailyTokens: null }, { dailyTokens: 2000, dailyActions: 60 }]) {
      const r = await call(mia, "PUT", "/api/agents/echo/limits", body);
      expect(`${JSON.stringify(body)} ${r.status} ${(await json(r)).code}`).toBe(`${JSON.stringify(body)} 403 only_lower`);
    }
    expect(await limits()).toMatchObject({ dailyTokens: 5000, dailyActions: 50 });
    expect((await audit("owner.refused")).at(-1)).toMatchObject({ agentId: "echo", detail: expect.stringMatching(/^PUT \/api\/agents\/:id\/limits \(raise /) });
    expect((await call(mia, "PUT", "/api/agents/echo/autonomy", { level: "off" })).status).toBe(200);
    const up = await call(mia, "PUT", "/api/agents/echo/autonomy", { level: "supervised" });
    expect(up.status).toBe(403);
    expect((await json(up)).code).toBe("only_lower");
    expect((await audit("owner.refused")).at(-1)).toMatchObject({ agentId: "echo", detail: "PUT /api/agents/:id/autonomy (raise off -> supervised)" });
    expect((await limits()).autonomy).toBe("off");
  });

  it("another agent answers 404 and a read-only manager's write 403 cannot_send, both audited owner.refused; the owner may still raise", async () => {
    const { owner, mia, room, other, audit, limits } = await setup();
    for (const [m, path, body] of [["GET", `/api/agents/${other}/limits`, undefined], ["PUT", `/api/agents/${other}/limits`, { dailyTokens: 2000 }], ["PUT", "/api/agents/nobody/autonomy", { level: "off" }]] as const) {
      const r = await call(mia, m, path, body);
      expect(`${m} ${path} ${r.status} ${await r.text()}`).toBe(`${m} ${path} 404 {"error":"not_found"}`);
    }
    expect((await audit("owner.refused")).map((e) => e.detail)).toEqual(expect.arrayContaining(["GET /api/agents/:id/limits (not managed)", "PUT /api/agents/:id/limits (not managed)", "PUT /api/agents/:id/autonomy (not managed)"]));
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    expect((await call(mia, "GET", "/api/agents/echo/limits")).status).toBe(200);
    const ro = await call(mia, "PUT", "/api/agents/echo/limits", { dailyTokens: 2000 });
    expect(ro.status).toBe(403);
    expect((await json(ro)).code).toBe("cannot_send");
    expect((await audit("owner.refused")).at(-1)).toMatchObject({ agentId: "echo", detail: "PUT /api/agents/:id/limits (cannot send)" });
    expect((await call(owner, "PUT", "/api/agents/echo/limits", { dailyTokens: 9000 })).status).toBe(200);
    expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" })).status).toBe(200);
    expect(await limits()).toMatchObject({ dailyTokens: 9000, autonomy: "autonomous" });
  });
});
