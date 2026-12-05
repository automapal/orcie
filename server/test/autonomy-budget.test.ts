import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { gate, tokensOf, parseBudgetBody, dayKey, resetsAt, effective, DEFAULT_BUDGET } from "../src/budget.ts";
import { agentToken, loadSecret } from "../src/guard.ts";

const dir = mkdtempSync(`${tmpdir()}/orcie-budget-`), UI = await freeBase(), OWNER = "owner@test.invalid", DB = `${dir}/t.db`, O = `http://127.0.0.1:${UI}`;
let srv: ChildProcess, TOKEN = "";
before(async () => {
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: DB, ORCIE_SECRET_FILE: `${dir}/secret`,
    ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_BUDGET_CHECK_MS: "300" }, stdio: "ignore" });
  await waitUp(`${O}/healthz`); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim();
});
after(() => srv?.kill());

type S = { cookie: string; csrf: string };
const call = (path: string, o: { s?: S; method?: string; body?: unknown; token?: boolean; csrf?: string | null; origin?: string | null } = {}) => { const m = o.method ?? "GET";
  return fetch(`${O}${path}`, { method: m, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.s ? { cookie: o.s.cookie } : {}), ...(o.s && m !== "GET" && o.csrf !== null ? { "x-csrf": o.csrf ?? o.s.csrf } : {}), ...(m !== "GET" && !o.token && o.origin !== null ? { origin: o.origin ?? O } : {}), ...(o.token ? { authorization: `Bearer ${TOKEN}` } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }); };
const json = (r: Response) => r.json() as Promise<any>;
const login = async (email: string): Promise<S & { id: number }> => { const r = await call("/auth/stub", { method: "POST", body: { email, name: email.split("@")[0] } }); assert.equal(r.status, 200); const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const m = await json(await call("/api/me", { s: { cookie, csrf: "" } })); return { cookie, csrf: m.csrf, id: m.id }; };
const auditRows = (like: string) => new DatabaseSync(DB).prepare("select actor, action, target, detail from audit_log where action like ? order by id").all(like) as any[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waiting = async (name: string) => (await json(await call("/api/state", { s: owner }))).agents.find((a: any) => a.name === name).waiting as number;
const say = async (name: string, text: string) => { const r = await call(`/api/conversations/dm:${name}/messages`, { s: owner, method: "POST", body: { text } }); assert.ok(r.status < 300, `send ${r.status}`); return r; };
const sysNotes = async (name: string) => ((await json(await call(`/api/conversations/dm:${name}`, { s: owner }))).messages as any[]).filter((m) => m.from === "system").map((m) => m.text as string);
const fresh = async (n: string) => { assert.equal((await call("/agents/external", { token: true, method: "POST", body: { name: n } })).status, 201); await call(`/api/agents/${n}/autonomy`, { s: owner, method: "PUT", body: { autonomy: "supervised" } }); }; 
let owner: S & { id: number }, mia: S & { id: number };

test("pure gate: off is never gated; pause, global pause and each budget stop supervised/autonomous; defaults apply when unset", () => {
  const base = { paused: false, globalPaused: false, budget: { dailyTokens: null, dailyActions: null }, usage: { tokens: 0, actions: 0 } };
  for (const a of ["supervised", "autonomous"] as const) {
    assert.deepEqual(gate({ ...base, autonomy: a }), { ok: true });
    assert.deepEqual(gate({ ...base, autonomy: a, paused: true }), { ok: false, reason: "paused" });
    assert.deepEqual(gate({ ...base, autonomy: a, globalPaused: true, paused: true }), { ok: false, reason: "global-pause" });
    assert.deepEqual(gate({ ...base, autonomy: a, budget: { dailyTokens: 100, dailyActions: null }, usage: { tokens: 100, actions: 0 } }), { ok: false, reason: "budget-tokens" });
    assert.deepEqual(gate({ ...base, autonomy: a, budget: { dailyTokens: null, dailyActions: 3 }, usage: { tokens: 0, actions: 3 } }), { ok: false, reason: "budget-actions" });
    assert.deepEqual(gate({ ...base, autonomy: a, budget: { dailyTokens: 100, dailyActions: 3 }, usage: { tokens: 99, actions: 2 } }), { ok: true });
    assert.deepEqual(gate({ ...base, autonomy: a, usage: { tokens: DEFAULT_BUDGET.dailyTokens, actions: 0 } }), { ok: false, reason: "budget-tokens" });
  }
  assert.deepEqual(gate({ ...base, autonomy: "off", paused: true, globalPaused: true, usage: { tokens: 1e12, actions: 1e9 } }), { ok: true });
  assert.deepEqual(effective({ dailyTokens: 7, dailyActions: null }), { dailyTokens: 7, dailyActions: DEFAULT_BUDGET.dailyActions });
});
test("pure helpers: tokens count input+output+cache writes, estimate when unreported; budget body is strict; the day resets at 00:00 UTC", () => {
  assert.equal(tokensOf({ input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 99999 }, 1000), 18);
  for (const u of [null, undefined, {}, { input_tokens: -5 }, { input_tokens: "9" }, { input_tokens: NaN }]) assert.equal(tokensOf(u, 41), 11);
  for (const b of [null, [], {}, { x: 1 }, { dailyTokens: 0 }, { dailyTokens: 1.5 }, { dailyTokens: "5" }, { dailyActions: -1 }, { dailyTokens: 1e12 }, { dailyTokens: 5, extra: 1 }]) assert.equal(parseBudgetBody(b), null, JSON.stringify(b));
  assert.deepEqual(parseBudgetBody({ dailyTokens: 5 }), { dailyTokens: 5 }); assert.deepEqual(parseBudgetBody({ dailyActions: null, dailyTokens: 9 }), { dailyActions: null, dailyTokens: 9 });
  assert.equal(dayKey(Date.parse("2026-11-24T23:59:59Z")), "2026-11-24"); assert.equal(resetsAt(Date.parse("2026-11-24T23:59:59Z")), "2026-11-25T00:00:00.000Z");
});
test("setup", async () => {
  owner = await login(OWNER); mia = await login("mia@test.invalid");
  for (const n of ["alice", "bob"]) assert.equal((await call("/agents/external", { token: true, method: "POST", body: { name: n } })).status, 201);
  const v = await json(await call("/api/agents/alice/budget", { s: owner }));
  assert.deepEqual([v.autonomy, v.paused, v.dailyTokens, v.effectiveDailyTokens, v.usedTokens, v.stopped, v.globalPaused], ["off", false, null, DEFAULT_BUDGET.dailyTokens, 0, false, false]);
});
test("all setters are owner-session only: anonymous 401, members 403, the service token 403, CSRF and Origin enforced, and nothing changes", async () => {
  const d = new DatabaseSync(DB); d.prepare("update users set status = 'approved', can_send = 1 where id = ?").run(mia.id); d.prepare("insert into grants values (?, 'agent', 'alice')").run(mia.id);
  const routes: [string, string, unknown?][] = [["PUT", "/api/agents/alice/budget", { dailyTokens: 10 }], ["POST", "/api/agents/alice/pause", {}], ["POST", "/api/agents/alice/resume", {}], ["POST", "/api/autonomy/global/pause", {}], ["POST", "/api/autonomy/global/resume", {}]];
  for (const [m, p, b] of routes) { assert.equal((await call(p, { method: m, body: b, origin: null })).status, 401, `anon ${p}`); assert.equal((await call(p, { s: mia, method: m, body: b })).status, 403, `member ${p}`); assert.equal((await call(p, { token: true, method: m, body: b })).status, 403, `service ${p}`);
    assert.equal((await call(p, { s: owner, method: m, body: b, csrf: null })).status, 403, `csrf ${p}`); assert.equal((await call(p, { s: owner, method: m, body: b, origin: "https://evil.example" })).status, 403, `origin ${p}`); }
  for (const p of ["/api/agents/alice/budget", "/api/autonomy/global"]) { assert.equal((await call(p, { s: mia })).status, 403, `member GET ${p}`); assert.equal((await call(p)).status, 401); }
  const v = await json(await call("/api/agents/alice/budget", { s: owner })); assert.deepEqual([v.paused, v.dailyTokens, v.globalPaused], [false, null, false]); assert.equal(auditRows("agent.%").length + auditRows("autonomy.%").length, 0);
});
test("budget setter: strict body, partial update keeps the other value, null restores the default, 404 for an unknown agent, audited with from/to", async () => {
  for (const b of [{}, { dailyTokens: 0 }, { dailyTokens: "9" }, { dailyActions: 1.5 }, { other: 1 }, [], { dailyTokens: 5, other: 1 }]) assert.equal((await call("/api/agents/alice/budget", { s: owner, method: "PUT", body: b })).status, 400, JSON.stringify(b));
  assert.equal((await call("/api/agents/nobody/budget", { s: owner, method: "PUT", body: { dailyTokens: 5 } })).status, 404);
  let v = await json(await call("/api/agents/alice/budget", { s: owner, method: "PUT", body: { dailyTokens: 1000, dailyActions: 20 } })); assert.deepEqual([v.dailyTokens, v.dailyActions, v.effectiveDailyTokens], [1000, 20, 1000]);
  v = await json(await call("/api/agents/alice/budget", { s: owner, method: "PUT", body: { dailyTokens: 2000 } })); assert.deepEqual([v.dailyTokens, v.dailyActions], [2000, 20]);
  await call("/api/agents/alice/budget", { s: owner, method: "PUT", body: { dailyTokens: 2000 } }); 
  v = await json(await call("/api/agents/alice/budget", { s: owner, method: "PUT", body: { dailyTokens: null, dailyActions: null } })); assert.deepEqual([v.dailyTokens, v.dailyActions, v.effectiveDailyActions], [null, null, DEFAULT_BUDGET.dailyActions]);
  const a = auditRows("agent.budget.set"); assert.equal(a.length, 3); assert.equal(a[0].actor, `user:${owner.id}`); assert.equal(a[0].target, "agent:alice"); assert.deepEqual(JSON.parse(a[0].detail), { from: { dailyTokens: null, dailyActions: null }, to: { dailyTokens: 1000, dailyActions: 20 } });
});
test("autonomy off: pause, global pause and an exhausted budget change nothing: messages are delivered as before", async () => {
  new DatabaseSync(DB).prepare("insert into agent_usage (agent, day, tokens, actions) values ('alice', ?, 1000000000, 1000000)").run(dayKey(Date.now()));
  await call("/api/agents/alice/pause", { s: owner, method: "POST", body: {} }); await call("/api/autonomy/global/pause", { s: owner, method: "POST", body: {} });
  await say("alice", "hello while everything is stopped"); await sleep(300);
  assert.equal(await waiting("alice"), 1); assert.deepEqual((await sysNotes("alice")).filter((t) => /paused|budget|stopped/.test(t)), []);
  const v = await json(await call("/api/agents/alice/budget", { s: owner })); assert.equal(v.stopped, false); assert.equal(v.autonomy, "off");
  await call("/api/autonomy/global/resume", { s: owner, method: "POST", body: {} }); await call("/api/agents/alice/resume", { s: owner, method: "POST", body: {} }); new DatabaseSync(DB).prepare("delete from agent_usage").run();
});
test("supervised + paused: messages are not delivered, one notice, then resume delivers them; pause by a member or the service is refused", async () => {
  await call("/api/agents/bob/autonomy", { s: owner, method: "PUT", body: { autonomy: "supervised" } });
  const w0 = await waiting("bob"); let r = await json(await call("/api/agents/bob/pause", { s: owner, method: "POST", body: {} })); assert.deepEqual([r.paused, r.pausedBy, r.stopped, r.reason], [true, `user:${owner.id}`, true, "paused"]);
  await say("bob", "first"); await say("bob", "second"); await sleep(300);
  assert.equal(await waiting("bob"), w0); const notes = (await sysNotes("bob")).filter((t) => /paused by the owner/.test(t)); assert.equal(notes.length, 1, "one notice, not one per message");
  await call("/api/agents/bob/resume", { s: owner, method: "POST", body: {} }); await sleep(900); assert.ok((await waiting("bob")) >= 1, "unread messages are delivered after resume");
  assert.deepEqual(auditRows("agent.paused").map((x) => x.target), ["agent:alice", "agent:bob"]); 
  assert.deepEqual(auditRows("agent.resumed").map((x) => x.target), ["agent:alice", "agent:bob"]);
});
test("global pause stops every supervised agent at once and resume releases them; both are audited", async () => {
  await fresh("carol"); await fresh("dave"); await call("/api/autonomy/global/pause", { s: owner, method: "POST", body: {} });
  assert.equal((await json(await call("/api/autonomy/global", { s: owner }))).paused, true); assert.equal((await json(await call("/api/agents/carol/budget", { s: owner }))).reason, "global-pause");
  await say("carol", "g1"); await say("dave", "g2"); await sleep(300); assert.deepEqual([await waiting("carol"), await waiting("dave")], [0, 0]);
  await call("/api/autonomy/global/resume", { s: owner, method: "POST", body: {} }); await sleep(900); assert.deepEqual([await waiting("carol"), await waiting("dave")], [1, 1]);
  assert.deepEqual(auditRows("autonomy.global.%").map((x) => x.action), ["autonomy.global.paused", "autonomy.global.resumed", "autonomy.global.paused", "autonomy.global.resumed"]); 
});
test("budget hard stop: used >= budget stops the agent with the right reason; raising the budget releases it; a new day starts at zero", async () => {
  await fresh('erin'); const d = new DatabaseSync(DB); await call("/api/agents/erin/budget", { s: owner, method: "PUT", body: { dailyTokens: 500, dailyActions: 50 } });
  d.prepare("insert into agent_usage (agent, day, tokens, actions) values ('erin', ?, 500, 3)").run(dayKey(Date.now()));
  let v = await json(await call("/api/agents/erin/budget", { s: owner })); assert.deepEqual([v.stopped, v.reason, v.usedTokens, v.usedActions], [true, "budget-tokens", 500, 3]);
  const w = await waiting('erin'); assert.equal(w, 0); await say('erin', "over budget"); await sleep(300); assert.equal(await waiting('erin'), w); assert.ok((await sysNotes('erin')).some((t) => /daily token budget/.test(t)));
  await call("/api/agents/erin/budget", { s: owner, method: "PUT", body: { dailyTokens: 5000 } }); await sleep(900); assert.ok((await waiting('erin')) > w, "raising the budget releases the held message");
  d.prepare("update agent_usage set actions = 50 where agent = 'erin'").run(); v = await json(await call("/api/agents/erin/budget", { s: owner })); assert.deepEqual([v.stopped, v.reason], [true, "budget-actions"]);
  d.prepare("update agent_usage set day = '2000-01-01' where agent = 'erin'").run(); v = await json(await call("/api/agents/erin/budget", { s: owner })); assert.deepEqual([v.stopped, v.usedTokens, v.usedActions], [false, 0, 0]);
});
test("an agent token cannot reach any autonomy, budget, pause, delete, restart, resources or access route, at any level", async () => {
  const agentPort = UI + 1000, tok = agentToken(loadSecret(`${dir}/secret`), "bob");
  for (const [m, p] of [["PUT", "/api/agents/bob/autonomy"], ["PUT", "/api/agents/bob/budget"], ["POST", "/api/agents/bob/pause"], ["POST", "/api/agents/bob/resume"], ["POST", "/api/autonomy/global/resume"], ["DELETE", "/agents/bob"], ["POST", "/agents/bob/restart"], ["POST", "/api/agents/bob/resources"], ["GET", "/api/access/users"], ["GET", "/api/vault"]]) {
    const r = await fetch(`http://127.0.0.1:${agentPort}${p}`, { method: m, headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: m === "GET" || m === "DELETE" ? undefined : JSON.stringify({ autonomy: "autonomous", paused: false }) });
    assert.equal(r.status, 404, `${m} ${p}`);
  }
  assert.equal((await json(await call("/api/agents/bob/budget", { s: owner }))).autonomy, "supervised");
});
