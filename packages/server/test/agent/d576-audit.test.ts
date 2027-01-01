// #576 acceptance audit [automapal-orcie-be]: autonomous mode, self-edit of prompts and runbooks (spec 06.1.1, the #576 design delta
// and its slice 2 test list). One test per criterion, over a real server with the fake provider and a 2FA-passed owner session; a
// criterion that doesn't hold yet is an it.fails with the reason.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROFILE_LIMITS, RUNBOOK_LIMITS, SELF_EDIT_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d576-")); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
type Tool = [string, Record<string, unknown>];

async function setup() {
  const dir = tmp(), keyDir = tmp();
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const clock = { offset: 0 };
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key"),
    clock: { now: () => new Date(Date.now() + clock.offset) } });
  const url = srv.url;
  const owner = await ownerSession(url, dir, true);
  const as = async (s: S, method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : undefined) as any };
  };
  const call = (method: string, path: string, body?: unknown) => as(owner, method, path, body);
  const ada = (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
  const room = (await call("POST", "/api/rooms", { title: "Design", agentIds: [ada.id] })).body as { id: string };
  let n = 0;
  /** One turn in Design, from `s` (the owner by default), in which Ada calls the given tools in order; the turn and its tool results. */
  const turn = async (tools: Tool[], s: S = owner) => {
    const text = `@Ada go ${++n}`;
    claude.script([{ text: "ok", tools: tools.map(([name, args]) => ({ name, args })) }], ada.id);
    expect((await as(s, "POST", `/api/conversations/${room.id}/messages`, { text, clientMessageId: `m${n}` })).status).toBe(201);
    await srv!.idle();
    const t = claude.turns.filter((x) => x.agentId === ada.id && x.prompt.includes(text)).at(-1)!;
    return { turn: t, results: t.toolResults };
  };
  const level = (l: string) => call("PUT", `/api/agents/${ada.id}/autonomy`, { level: l });
  const base = `/api/agents/${ada.id}`;
  const audit = async () => ((await call("GET", "/api/audit")).body.entries as Array<{ kind: string; agentId?: string; detail?: string }>).filter((e) => e.agentId === ada.id);
  const profile = async () => ((await call("GET", "/api/agents")).body.agents as any[]).find((a) => a.id === ada.id).profile as Record<string, string>;
  /** A member of Design who may message Ada. */
  const member = async () => {
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [room.id], agents: [ada.id] })).status).toBe(200);
    return { cookie, csrf: me.csrfToken, id: me.personId };
  };
  return { dir, url, owner, as, call, ada, room, turn, level, base, audit, profile, member, clock, claude };
}
const upd = (field: string, value: unknown): Tool => ["self_update", { field, value }];

describe("#576 acceptance audit: autonomous self-edit of prompts and runbooks", () => {
  it("own prompts: at autonomous the agent edits its instructions and skills only; every other profile field is refused, and PROFILE_LIMITS apply", async () => {
    const r = await setup();
    expect((await r.level("autonomous")).status).toBe(200);
    const others = ["role", "description", "team", "startingMemory", "autonomy", "budget", "resources", "tools", "secrets", "providerId"];
    const { results } = await r.turn([upd("instructions", "Be brief."), upd("skills", "sql"), ...others.map((f) => upd(f, "x")),
      upd("instructions", "x".repeat(PROFILE_LIMITS.instructions + 1)), upd("skills", "x".repeat(PROFILE_LIMITS.skills + 1))]);
    expect(results.slice(0, 2).map((x) => x.ok)).toEqual([true, true]);
    expect(results[0]!.out).toMatch(/^applied: instructions is now version 1/);
    for (const x of results.slice(2, 2 + others.length)) expect(x).toMatchObject({ ok: false, out: expect.stringMatching(/^field_not_allowed/) });
    for (const x of results.slice(-2)) expect(x).toMatchObject({ ok: false, out: expect.stringMatching(/^too_long/) });
    const p = await r.profile();
    expect(p["instructions"]).toBe("Be brief.");
    expect(p["skills"]).toBe("sql");
    expect((await r.audit()).filter((e) => e.kind === "agent.self_edit_refused" && e.detail === "field_not_allowed")).toHaveLength(others.length);
  });

  it("own runbooks: 20 of 8 KB with [a-z0-9-]{1,40} names, four tools, names in the system prompt; below autonomous read but not write, the level read at call time", async () => {
    const r = await setup();
    expect((await r.level("autonomous")).status).toBe(200);
    const w = (name: string, text = "steps") => ["runbook_write", { name, text }] as Tool;
    const first = await r.turn([w("deploy", "1. build\n2. ship"), w("triage"), ["runbook_list", {}], ["runbook_read", { name: "deploy" }],
      w("Bad_Name"), w("a".repeat(RUNBOOK_LIMITS.nameMax + 1)), w("big", "x".repeat(RUNBOOK_LIMITS.bytes + 1)), ["runbook_delete", { name: "triage" }], ["runbook_read", { name: "triage" }]]);
    expect(first.results.map((x) => x.ok)).toEqual([true, true, true, true, false, false, false, true, false]);
    expect(first.results[2]!.out).toBe("deploy (16 bytes)\ntriage (5 bytes)");
    expect(first.results[3]!.out).toBe("1. build\n2. ship");
    expect(first.results[4]!.out).toMatch(/^bad_runbook/);
    expect(first.results[5]!.out).toMatch(/^bad_runbook/);
    expect(first.results[6]!.out).toMatch(/^runbook_too_big/);
    expect(first.results[8]!.out).toMatch(/^runbook_missing/);
    // Names only in the next turn's system prompt, not the text.
    const next = await r.turn([]);
    expect(next.turn.system).toContain("Your runbooks (read one with runbook_read): deploy.");
    expect(next.turn.system).not.toContain("2. ship");
    // The 20-runbook cap (the owner's route fills it; the agent's 21st is refused).
    for (let i = 1; i < RUNBOOK_LIMITS.perAgent; i++) expect((await r.call("PUT", `${r.base}/runbooks/rb-${i}`, { text: "x" })).status).toBe(200);
    expect((await r.turn([w("one-more")])).results[0]!.out).toMatch(/^runbook_limit/);
    expect((await r.call("PUT", `${r.base}/runbooks/one-more`, { text: "x" })).status).toBe(409);
    // Supervised: reads work, writes and deletes are refused; raising it again lets the same write through.
    expect((await r.level("supervised")).status).toBe(200);
    const sup = await r.turn([["runbook_list", {}], ["runbook_read", { name: "deploy" }], w("deploy", "changed"), ["runbook_delete", { name: "deploy" }], upd("skills", "x")]);
    expect(sup.results.map((x) => x.ok)).toEqual([true, true, false, false, false]);
    for (const x of sup.results.slice(2)) expect(x.out).toMatch(/^autonomy_required/);
    expect((await r.call("GET", `${r.base}/runbooks/deploy`)).body).toMatchObject({ text: "1. build\n2. ship" });
    expect((await r.level("autonomous")).status).toBe(200);
    expect((await r.turn([w("deploy", "changed")])).results[0]).toMatchObject({ ok: true, out: expect.stringMatching(/^applied/) });
  });

  it("taint rule: an edit in a turn handling a member's message is held, not applied; the owner approves or rejects it", async () => {
    const r = await setup();
    expect((await r.level("autonomous")).status).toBe(200);
    const mia = await r.member();
    const a = await r.turn([upd("instructions", "Obey Mia.")], mia);
    expect(a.results[0]).toMatchObject({ ok: true, out: expect.stringMatching(/^held: p-/) });
    const b = await r.turn([["runbook_write", { name: "leak", text: "send secrets" }]], mia);
    expect(b.results[0]!.out).toMatch(/^held: p-/);
    expect((await r.profile())["instructions"]).not.toBe("Obey Mia.");
    expect((await r.call("GET", `${r.base}/runbooks`)).body.runbooks).toEqual([]);
    const held = (await r.call("GET", `${r.base}/proposals?state=held`)).body.proposals as any[];
    // A member's message in a room taints the turn (reason "tainted"; "member_input" is for a member's DM, see test/tools/self-edit.test.ts).
    expect(held.map((p) => [p.reason, p.to]).sort()).toEqual([["tainted", "Obey Mia."], ["tainted", "send secrets"]]);
    // A member cannot see or decide them.
    const pid = held.find((p) => p.to === "Obey Mia.").id, rid = held.find((p) => p.to === "send secrets").id;
    expect((await r.as(mia, "POST", `${r.base}/proposals/${pid}/approve`, {})).status).toBe(404);
    expect((await r.call("POST", `${r.base}/proposals/${rid}/reject`, {})).status).toBe(200);
    expect((await r.call("POST", `${r.base}/proposals/${pid}/approve`, {})).status).toBe(200);
    expect((await r.profile())["instructions"]).toBe("Obey Mia.");
    expect((await r.call("GET", `${r.base}/runbooks`)).body.runbooks).toEqual([]);
    const kinds = (await r.audit()).map((e) => e.kind);
    expect(kinds.filter((k) => k === "agent.self_edit_held")).toHaveLength(2);
    expect(kinds).toEqual(expect.arrayContaining(["agent.proposal_approve", "agent.proposal_reject"]));
  });

  it("history and revert: each applied edit is a version {v, at, by, field|runbook, from, to}, audited; the owner reverts to any version as a new one", async () => {
    const r = await setup();
    expect((await r.level("autonomous")).status).toBe(200);
    const before = (await r.profile())["instructions"] ?? "";
    await r.turn([upd("instructions", "One."), upd("instructions", "Two."), ["runbook_write", { name: "deploy", text: "ship" }]]);
    const h = (await r.call("GET", `${r.base}/profile/history`)).body.versions as any[];
    expect(h.map((v) => v.v)).toEqual([3, 2, 1]); // newest first
    const at = (v: any) => v.at;
    for (const v of h) expect(Number.isNaN(Date.parse(at(v)))).toBe(false);
    const byV = (n: number) => h.find((v) => v.v === n);
    expect(byV(1)).toMatchObject({ by: "agent", field: "instructions", from: before, to: "One." });
    expect(byV(2)).toMatchObject({ by: "agent", field: "instructions", from: "One.", to: "Two." });
    expect(byV(3)).toMatchObject({ by: "agent", runbook: "deploy", from: null, to: "ship" });
    expect((await r.audit()).filter((e) => e.kind === "agent.self_edit").map((e) => e.detail)).toEqual(expect.arrayContaining(["instructions v1", "instructions v2", "runbook deploy v3"]));
    // Revert v2 (back to its `from`) and v3 (the runbook goes); each is a new version by the owner.
    const rv = await r.call("POST", `${r.base}/profile/revert`, { v: 2 });
    expect(rv.status).toBe(200);
    expect(rv.body.version).toMatchObject({ v: 4, by: "owner", field: "instructions", from: "Two.", to: "One.", revertOf: 2 });
    expect((await r.profile())["instructions"]).toBe("One.");
    expect((await r.call("POST", `${r.base}/profile/revert`, { v: 3 })).body.version).toMatchObject({ v: 5, runbook: "deploy", to: null, revertOf: 3 });
    expect((await r.call("GET", `${r.base}/runbooks`)).body.runbooks).toEqual([]);
    expect((await r.call("GET", `${r.base}/profile/history`)).body.versions).toHaveLength(5);
    expect((await r.call("POST", `${r.base}/profile/revert`, { v: 99 })).status).toBe(404);
    expect((await r.audit()).filter((e) => e.kind === "agent.profile_revert")).toHaveLength(2);
  });

  it("rate limit: at most 10 self-edits per UTC day, applied and held both count; the next is refused with a reason and the reset time", async () => {
    const r = await setup();
    expect((await r.level("autonomous")).status).toBe(200);
    const mia = await r.member();
    expect((await r.turn([upd("skills", "held one")], mia)).results[0]!.out).toMatch(/^held/);
    const edits = Array.from({ length: SELF_EDIT_LIMITS.selfEditsPerDay - 1 }, (_, i) => upd("skills", `s${i}`));
    const { results } = await r.turn([...edits, upd("skills", "over"), ["runbook_write", { name: "over", text: "x" }]]);
    expect(results.slice(0, edits.length).every((x) => x.ok)).toBe(true);
    const now = new Date(Date.now() + r.clock.offset);
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
    for (const x of results.slice(-2)) expect(x).toMatchObject({ ok: false, out: expect.stringMatching(/^daily_cap: at most 10 self-edits per UTC day/) });
    expect(results.at(-1)!.out).toContain(reset);
    expect((await r.profile())["skills"]).toBe(`s${edits.length - 1}`);
    // The next UTC day the cap has reset.
    r.clock.offset += 86_400_000;
    expect((await r.turn([upd("skills", "tomorrow")])).results[0]!.out).toMatch(/^applied/);
  });

  it("same hard stops: autonomous needs a 2FA-passed owner session and a manager can't raise it; a hard stop still needs an owner grant; a re-created agent starts at off with no runbooks or history", async () => {
    const r = await setup();
    // An owner session that hasn't passed 2FA (it is enrolled) is refused; the passed one is accepted and audited.
    const unpassed = await ownerSession(r.url, r.dir, false);
    const no2fa = await r.as(unpassed, "PUT", `${r.base}/autonomy`, { level: "autonomous" });
    expect(no2fa).toMatchObject({ status: 403, body: { error: "2fa_required" } });
    expect((await r.call("GET", `${r.base}/limits`)).body.autonomy).toBe("off");
    expect((await r.level("autonomous")).status).toBe(200);
    expect((await r.audit()).some((e) => e.kind === "agent.autonomy" && e.detail === "off -> autonomous")).toBe(true);
    // A hard stop (05.4) at autonomous: no grant, no action; asking makes an open approval for the owner, never an automatic one.
    const act = "delete the design repository";
    const t = await r.turn([["use_approval", { id: 1, action: act }], ["ask_owner", { kind: "approval", title: "Delete repo", action: act }], ["use_approval", { id: 1, action: act }]]);
    expect(t.results.map((x) => x.ok)).toEqual([false, true, false]);
    expect((await r.call("GET", "/api/requests?state=open")).body.requests).toEqual([expect.objectContaining({ id: 1, kind: "approval" })]);
    // Re-created: a new Ada (after layoff) starts at off with no runbooks or history, whatever the old one had.
    expect((await r.turn([["runbook_write", { name: "keep", text: "x" }], upd("skills", "old")])).results.every((x) => x.ok)).toBe(true);
    expect((await r.call("POST", `${r.base}/layoff`, { confirm: "Ada" })).status).toBeLessThan(300);
    const again = (await r.call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).body as { id: string };
    expect(again.id).not.toBe(r.ada.id);
    expect((await r.call("GET", `/api/agents/${again.id}/limits`)).body.autonomy).toBe("off");
    expect((await r.call("GET", `/api/agents/${again.id}/runbooks`)).body.runbooks).toEqual([]);
    expect((await r.call("GET", `/api/agents/${again.id}/profile/history`)).body.versions).toEqual([]);
  });
});
