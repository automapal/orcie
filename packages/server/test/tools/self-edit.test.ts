// Autonomous mode (#576, spec 06.1.1): the agent's self-edit tools, held proposals, versions, revert, the daily cap, and the owner routes.
// [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteSelfEdit } from "../../src/adapters/sqlite-self-edit.js";
import { createSelfEdit } from "../../src/domain/self-edit.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const dirs: string[] = [];
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-se-")); dirs.push(d); return d; };

function rig(level: "off" | "supervised" | "autonomous" = "autonomous") {
  const store = openSqliteSelfEdit(tmp(), "w");
  let t = Date.UTC(2026, 11, 6, 12, 0, 0); const clock = { now: () => new Date(t) };
  const audit: string[] = [], events: any[] = [];
  const fields: Record<string, string> = { instructions: "be kind", skills: "sql" };
  const state = { level };
  const se = createSelfEdit({
    store, clock, audit: { record: (e: any) => audit.push(`${e.kind} ${e.detail ?? ""}`) } as any, autonomy: () => state.level,
    getField: (_a, f) => fields[f], setField: (_a, f, v) => { fields[f] = v; }, publish: (_a, p) => events.push(p),
  });
  const ctx = (o: Record<string, unknown> = {}) => ({ agentId: "ada", conversationId: "dm", tainted: false, ownerOnly: true, turnKey: "k", ...o }) as any;
  return { se, ctx, audit, events, fields, state, tick: (ms: number) => { t += ms; }, close: () => store.close() };
}

describe("self-edit: the agent's tools", () => {
  it("an owner turn at autonomous applies the edit and records a version and an audit entry", () => {
    const r = rig();
    expect(r.se.call(r.ctx(), "self_update", { field: "instructions", value: "be brief" })).toMatch(/^applied/);
    expect(r.fields["instructions"]).toBe("be brief");
    expect(r.se.history("ada")[0]).toMatchObject({ v: 1, by: "agent", field: "instructions", from: "be kind", to: "be brief" });
    expect(r.audit).toContain("agent.self_edit instructions v1");
    r.close();
  });

  it("a member-DM turn and a tainted turn store the edit as a held proposal and change nothing", () => {
    const r = rig();
    for (const [o, reason] of [[{ memberDm: true, tainted: true, ownerOnly: false }, "member_input"], [{ tainted: true }, "tainted"]] as const) {
      expect(r.se.call(r.ctx(o), "self_update", { field: "skills", value: "go" })).toMatch(/^held: p-/);
      expect(r.se.proposals("ada", "held")[0]).toMatchObject({ reason, to: "go" });
    }
    expect(r.fields["skills"]).toBe("sql");
    expect(r.se.history("ada")).toHaveLength(0);
    expect(r.events).toHaveLength(2);
    expect(r.audit.filter((a) => a.startsWith("agent.self_edit_held"))).toHaveLength(2);
    // a held runbook write too
    expect(r.se.call(r.ctx({ tainted: true }), "runbook_write", { name: "deploy", text: "x" })).toMatch(/^held/);
    expect(r.se.runbooks("ada")).toHaveLength(0);
    r.close();
  });

  it("a field other than instructions and skills is refused field_not_allowed", () => {
    const r = rig();
    for (const f of ["name", "model", "autonomy", "sudo"]) expect(() => r.se.call(r.ctx(), "self_update", { field: f, value: "x" }), f).toThrow(/field_not_allowed/);
    expect(r.se.history("ada")).toHaveLength(0);
    r.close();
  });

  it("at supervised or off every write is refused autonomy_required, reads still work, and the level is read at call time", () => {
    const r = rig("supervised");
    expect(() => r.se.call(r.ctx(), "self_update", { field: "skills", value: "x" })).toThrow(/autonomy_required/);
    expect(() => r.se.call(r.ctx(), "runbook_write", { name: "a", text: "x" })).toThrow(/autonomy_required/);
    expect(() => r.se.call(r.ctx(), "runbook_delete", { name: "a" })).toThrow(/autonomy_required/);
    expect(r.se.call(r.ctx(), "runbook_list", {})).toBe("no runbooks");
    r.state.level = "off";
    expect(() => r.se.call(r.ctx(), "self_update", { field: "skills", value: "x" })).toThrow(/autonomy_required/);
    r.state.level = "autonomous";
    expect(r.se.call(r.ctx(), "runbook_write", { name: "a", text: "steps" })).toMatch(/^applied/);
    r.state.level = "supervised";
    expect(r.se.call(r.ctx(), "runbook_read", { name: "a" })).toBe("steps");
    expect(r.audit.filter((a) => a.startsWith("agent.self_edit_refused"))).toHaveLength(4);
    r.close();
  });

  it("the cap is 10 edits per UTC day, counting held ones, and resets at the next UTC midnight", () => {
    const r = rig();
    for (let i = 0; i < 5; i++) r.se.call(r.ctx(), "self_update", { field: "skills", value: `s${i}` });
    for (let i = 0; i < 5; i++) r.se.call(r.ctx({ tainted: true }), "self_update", { field: "skills", value: `h${i}` });
    expect(() => r.se.call(r.ctx(), "self_update", { field: "skills", value: "x" })).toThrow(/daily_cap.*2026-12-07T00:00:00\.000Z/);
    r.tick(12 * 3600_000);
    expect(r.se.call(r.ctx(), "self_update", { field: "skills", value: "next day" })).toMatch(/^applied/);
    r.close();
  });

  it("runbooks: name, size and count limits", () => {
    const r = rig();
    expect(() => r.se.call(r.ctx(), "runbook_write", { name: "Bad Name", text: "x" })).toThrow(/bad_runbook/);
    expect(() => r.se.call(r.ctx(), "runbook_write", { name: "big", text: "x".repeat(9000) })).toThrow(/runbook_too_big/);
    expect(() => r.se.call(r.ctx(), "runbook_delete", { name: "nope" })).toThrow(/runbook_missing/);
    expect(() => r.se.call(r.ctx(), "runbook_read", { name: "nope" })).toThrow(/runbook_missing/);
    for (let i = 0; i < 20; i++) r.se.putRunbook("ada", `r${i}`, "x");
    expect(() => r.se.call(r.ctx(), "runbook_write", { name: "one-more", text: "x" })).toThrow(/runbook_limit/);
    expect(r.se.names("ada")).toHaveLength(20);
    r.close();
  });
});

describe("self-edit: the owner's side", () => {
  it("revert restores the earlier text as a new version by the owner", () => {
    const r = rig();
    r.se.call(r.ctx(), "self_update", { field: "instructions", value: "v-one" });
    r.se.call(r.ctx(), "self_update", { field: "instructions", value: "v-two" });
    const out = r.se.revert("ada", 2);
    expect(out.ok && out.value).toMatchObject({ v: 3, by: "owner", revertOf: 2, to: "v-one" });
    expect(r.fields["instructions"]).toBe("v-one");
    expect(r.audit.some((a) => a.startsWith("agent.profile_revert"))).toBe(true);
    expect(r.se.revert("ada", 99)).toMatchObject({ ok: false, status: 404 });
    expect(r.se.revert("ada", "1")).toMatchObject({ ok: false, status: 400 });
    // reverting the creation of a runbook deletes it
    r.se.call(r.ctx(), "runbook_write", { name: "a", text: "x" });
    r.se.revert("ada", 4);
    expect(r.se.runbook("ada", "a")).toBeUndefined();
    r.close();
  });

  it("approve applies a held proposal; reject discards it; a stale or decided proposal is 409", () => {
    const r = rig();
    const id = (s: string) => /p-\w+/.exec(s)![0];
    const p1 = id(r.se.call(r.ctx({ tainted: true }), "self_update", { field: "skills", value: "A" }));
    const p2 = id(r.se.call(r.ctx({ tainted: true }), "self_update", { field: "skills", value: "B" }));
    const p3 = id(r.se.call(r.ctx({ tainted: true }), "self_update", { field: "instructions", value: "C" }));
    const ok1 = r.se.approve("ada", p1);
    expect(ok1.ok && ok1.value.version).toMatchObject({ by: "owner", to: "A" });
    expect(r.fields["skills"]).toBe("A");
    expect(r.se.approve("ada", p2)).toMatchObject({ ok: false, status: 409, code: "proposal_stale" }); // skills changed since
    expect(r.se.approve("ada", p1)).toMatchObject({ ok: false, status: 409, code: "proposal_decided" });
    expect(r.se.reject("ada", p3)).toMatchObject({ ok: true });
    expect(r.se.reject("ada", p3)).toMatchObject({ ok: false, status: 409 });
    expect(r.fields["instructions"]).toBe("be kind");
    expect(r.se.proposals("ada", "held").map((p) => p.id)).toEqual([p2]);
    expect(r.se.approve("ada", "p-nope")).toMatchObject({ ok: false, status: 404 });
    expect(r.audit.some((a) => a.startsWith("agent.proposal_approve"))).toBe(true);
    expect(r.audit.some((a) => a.startsWith("agent.proposal_reject"))).toBe(true);
    expect(r.events.map((e) => e.state)).toEqual(["held", "held", "held", "approved", "rejected"]);
    r.close();
  });
});

describe("self-edit: owner routes", () => {
  type S = { cookie: string; csrf: string };
  const json = async (r: Response) => r.json() as Promise<any>;
  const call = (s: S, m: string, p: string, body?: unknown, csrf = true) => fetch(`${srv!.url}${p}`, { method: m, headers: { cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  async function login(dir: string, as: unknown): Promise<S & { id: string }> {
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
    return { cookie, csrf: me.csrfToken, id: me.personId };
  }

  it("the autonomy route accepts autonomous (no not_available), still refuses other levels, and audits the change", async () => {
    const dir = tmp(); srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await login(dir, { as: "owner" });
    const r = await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" });
    expect(r.status).toBe(200);
    expect(JSON.stringify(await json(r))).not.toContain("not_available");
    expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "reckless" })).status).toBe(400);
    expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "supervised" })).status).toBe(200);
    expect(JSON.stringify(await json(await call(owner, "GET", "/api/audit")))).toContain("agent.autonomy");
  });

  it("the owner writes and deletes runbooks, reads history and reverts; bad input and a missing agent are refused; a member gets 404; CSRF is required", async () => {
    const dir = tmp(); srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await login(dir, { as: "owner" });
    const base = "/api/agents/echo";
    expect((await call(owner, "PUT", `${base}/runbooks/deploy`, { text: "1. build" })).status).toBe(200);
    expect((await json(await call(owner, "GET", `${base}/runbooks`))).runbooks).toMatchObject([{ name: "deploy" }]);
    expect((await json(await call(owner, "GET", `${base}/runbooks/deploy`))).text).toBe("1. build");
    expect((await call(owner, "PUT", `${base}/runbooks/deploy`, { text: "x", extra: 1 })).status).toBe(400);
    expect((await call(owner, "PUT", `${base}/runbooks/Bad_Name`, { text: "x" })).status).toBe(400);
    expect((await call(owner, "PUT", `${base}/runbooks/big`, { text: "x".repeat(9000) })).status).toBe(413);
    expect((await call(owner, "PUT", `${base}/runbooks/deploy`, { text: "x" }, true)).status).toBe(200);
    expect((await call(owner, "PUT", `${base}/runbooks/deploy`, { text: "x" }, false)).status).toBe(403);
    const hist = (await json(await call(owner, "GET", `${base}/profile/history`))).versions;
    expect(hist.map((v: any) => v.v)).toEqual([2, 1]);
    const rev = await call(owner, "POST", `${base}/profile/revert`, { v: 1 });
    expect(rev.status).toBe(200);
    expect((await call(owner, "GET", `${base}/runbooks/deploy`)).status).toBe(404);
    expect((await call(owner, "POST", `${base}/profile/revert`, { v: "1" })).status).toBe(400);
    expect((await call(owner, "POST", `${base}/profile/revert`, { v: 99 })).status).toBe(404);
    expect((await call(owner, "DELETE", `${base}/runbooks/deploy`)).status).toBe(404);
    expect((await json(await call(owner, "GET", `${base}/proposals`))).proposals).toEqual([]);
    expect((await call(owner, "GET", `${base}/proposals?state=weird`)).status).toBe(400);
    expect((await call(owner, "POST", `${base}/proposals/p-nope/approve`, {})).status).toBe(404);
    expect((await call(owner, "POST", `${base}/proposals/p-nope/reject`, {})).status).toBe(404);
    expect((await call(owner, "GET", "/api/agents/nobody/runbooks")).status).toBe(404);
    const audit = JSON.stringify(await json(await call(owner, "GET", "/api/audit")));
    for (const k of ["agent.runbook_write", "agent.profile_revert"]) expect(audit, k).toContain(k);

    const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] }))).id as string;
    const mia = await login(dir, { as: "person", email: "mia@example.com" });
    await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" });
    await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] });
    for (const [m, p, b] of [["GET", `${base}/profile/history`], ["POST", `${base}/profile/revert`, { v: 1 }], ["GET", `${base}/runbooks`], ["GET", `${base}/runbooks/deploy`], ["PUT", `${base}/runbooks/deploy`, { text: "x" }], ["DELETE", `${base}/runbooks/deploy`], ["GET", `${base}/proposals`], ["POST", `${base}/proposals/p-1/approve`], ["POST", `${base}/proposals/p-1/reject`]] as const) {
      expect((await call(mia, m, p, b)).status, `${m} ${p}`).toBe(404);
    }
  });

  it("a re-created agent starts at off with no runbooks and no history", async () => {
    const dir = tmp(); srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await login(dir, { as: "owner" });
    const hire = async () => { const r = await call(owner, "POST", "/api/agents", { name: "Cy", providerId: "fake" }); expect(r.status).toBe(201); return (await json(r)).id as string; };
    const old = await hire();
    expect((await call(owner, "PUT", `/api/agents/${old}/autonomy`, { level: "autonomous" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/agents/${old}/runbooks/keep`, { text: "x" })).status).toBe(200);
    expect((await call(owner, "POST", `/api/agents/${old}/layoff`, { confirm: "Cy" })).status).toBeLessThan(300);
    const id = await hire();
    expect(id).not.toBe(old);
    expect((await json(await call(owner, "GET", `/api/agents/${id}/runbooks`))).runbooks).toEqual([]);
    expect((await json(await call(owner, "GET", `/api/agents/${id}/profile/history`))).versions).toEqual([]);
    expect((await json(await call(owner, "GET", `/api/agents/${id}/limits`))).autonomy).toBe("off");
  });
});

import { runbookNote } from "../../src/domain/conversation-router.js";
describe("runbook names in the system prompt (#576)", () => {
  it("lists names only, and nothing when there are none", () => {
    expect(runbookNote([])).toBe("");
    expect(runbookNote(["deploy", "triage"])).toContain("deploy, triage");
  });
});
