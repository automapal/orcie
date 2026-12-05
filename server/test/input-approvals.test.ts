import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { actionHash, approvalState, taskAction, showAction, GRANT_TTL_MS } from "../src/requests.ts";
import { agentToken, loadSecret } from "../src/guard.ts";

const dir = mkdtempSync(`${tmpdir()}/orcie-budget-`), UI = await freeBase(), OWNER = "owner@test.invalid", DB = `${dir}/t.db`, O = `http://127.0.0.1:${UI}`;
let srv: ChildProcess, TOKEN = "";
before(async () => {
  srv = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: DB, ORCIE_SECRET_FILE: `${dir}/secret`,
    ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ORCIE_BUDGET_CHECK_MS: "300", ORCIE_MEMBER_SEND: "1", ORCIE_REQUEST_EXPIRY_MS: "250" }, stdio: "ignore" });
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
const sysNotes = async (name: string) => ((await json(await call(`/api/conversations/dm:${name}`, { s: owner }))).messages as any[]).filter((m) => m.from === "system").map((m) => m.text as string);




const AP = UI + 1000, agentCall = (who: string, path: string, body: unknown = {}, origin?: string) => fetch(`http://127.0.0.1:${AP}${path}`, { method: "POST", headers: { authorization: `Bearer ${agentToken(loadSecret(`${dir}/secret`), who)}`, "content-type": "application/json", ...(origin ? { "x-orcie-conversation": origin } : {}) }, body: JSON.stringify(body) });
const sup = async (n: string) => { assert.equal((await call("/agents/external", { token: true, method: "POST", body: { name: n } })).status, 201); assert.equal((await call(`/api/agents/${n}/autonomy`, { s: owner, method: "PUT", body: { autonomy: "supervised" } })).status, 200); };
const row = (id: number) => new DatabaseSync(DB).prepare("select * from requests where id = ?").get(id) as any;
const ask = async (who: string, b: unknown) => json(await agentCall(who, "/requests/ask", b));
const answer = (id: number, b: unknown) => call(`/api/requests/${id}/answer`, { s: owner, method: "POST", body: b });
const use = (who: string, id: number, action: string) => agentCall(who, "/requests/use", { id, action });
const check = async (who: string, id: number) => json(await agentCall(who, "/requests/check", { id }));
const taint = async (agent: string) => { const room = await json(await call("/api/rooms", { s: owner, method: "POST", body: { title: `t-${agent}`, members: [agent] } })); new DatabaseSync(DB).prepare("insert into grants values (?, 'room', ?)").run(mia.id, room.id); await call(`/api/conversations/${encodeURIComponent(room.id)}/messages`, { s: mia, method: "POST", body: { text: `${agent}, please do something` } }); };
let owner: S & { id: number }, mia: S & { id: number };
const ACTION = "wire $5 to the domain registrar";

test("setup", async () => { owner = await login(OWNER); mia = await login("mia@test.invalid"); for (const n of ["ann", "bob", "cat", "dan", "eve", "fay", "gus"]) await sup(n);
  const d = new DatabaseSync(DB); d.prepare("update users set status = 'approved', can_send = 1 where id = ?").run(mia.id); d.prepare("insert into grants values (?, 'agent', 'ann')").run(mia.id); for (const n of ["cat", "dan", "eve"]) d.prepare("insert into grants values (?, 'agent', ?)").run(mia.id, n); });
test("pure: the action hash is byte-exact, the approval state follows the grant (approved, used, expired, denied)", () => {
  assert.notEqual(actionHash("a"), actionHash("a ")); assert.notEqual(actionHash("a"), actionHash("A")); assert.equal(actionHash("a"), actionHash("a")); assert.equal(showAction("x".repeat(600)).length, 500); assert.match(taskAction({ id: 7, title: "T", body: "B" }), /^Start task #7: T\nB$/);
  const now = Date.now(), g = new Date(now - 1000).toISOString(); assert.equal(approvalState({ kind: "approval", state: "answered", choice: "approve", granted_at: g }, now), "approved"); assert.equal(approvalState({ kind: "approval", state: "answered", choice: "approve", granted_at: g, used_at: g }, now), "used");
  assert.equal(approvalState({ kind: "approval", state: "answered", choice: "approve", granted_at: new Date(now - GRANT_TTL_MS - 1000).toISOString() }, now), "expired"); assert.equal(approvalState({ kind: "approval", state: "answered", choice: "deny" }, now), "denied"); assert.equal(approvalState({ kind: "approval", state: "open", choice: null }, now), "pending"); assert.equal(approvalState({ kind: "input", state: "open", choice: null }), null);
});
test("approve then use: the exact action text works once; a changed byte, a second use and another agent's id are refused; the grant is single use and audited", async () => {
  const a = await ask("ann", { kind: "approval", title: "Spend $5?", action: ACTION }); assert.equal((await check("ann", a.id)).approval, "pending"); assert.equal((await use("ann", a.id, ACTION)).status, 403, "not approved yet");
  assert.equal((await answer(a.id, { choice: "approve" })).status, 200); assert.equal((await check("ann", a.id)).approval, "approved");
  for (const wrong of [ACTION + " ", ACTION.toUpperCase(), ACTION.replace("$5", "$500"), "", "wire money"]) assert.equal((await use("ann", a.id, wrong)).status, 403, JSON.stringify(wrong));
  assert.equal((await check("ann", a.id)).approval, "approved", "wrong attempts do not consume the grant");
  assert.equal((await use("bob", a.id, ACTION)).status, 404, "another agent cannot see or use it"); for (const b of [{ id: a.id }, { action: ACTION }, { id: a.id, action: ACTION, extra: 1 }, { id: "1", action: ACTION }]) assert.equal((await agentCall("ann", "/requests/use", b)).status, 400, JSON.stringify(b));
  const ok = await use("ann", a.id, ACTION); assert.equal(ok.status, 200); assert.deepEqual(await json(ok), { ok: true }); assert.equal((await use("ann", a.id, ACTION)).status, 403, "single use"); assert.equal((await check("ann", a.id)).approval, "used");
  assert.equal(new DatabaseSync(DB).prepare("select count(*) c from audit_log where action = 'request.approval.used'").get()!.c, 1); assert.doesNotMatch(JSON.stringify(new DatabaseSync(DB).prepare("select * from audit_log where action like '%request%'").all()), /registrar/, "no action text in the audit log");
});
test("two concurrent uses: exactly one wins", async () => {
  const a = await ask("bob", { kind: "approval", title: "Delete the old bucket?", action: "delete bucket old-logs" }); await answer(a.id, { choice: "approve" });
  const rs = await Promise.all(Array.from({ length: 8 }, () => use("bob", a.id, "delete bucket old-logs"))); assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.equal(rs.filter((r) => r.status === 403).length, 7);
});
test("deny, dismiss, pending, an ordinary request and an expired grant grant nothing; a paused agent cannot use", async () => {
  const d = await ask("dan", { kind: "approval", title: "deny me", action: "act one" }); await answer(d.id, { choice: "deny" }); assert.equal((await use("dan", d.id, "act one")).status, 403); assert.equal((await check("dan", d.id)).approval, "denied");
  const x = await ask("dan", { kind: "approval", title: "dismiss me", action: "act two" }); await call(`/api/requests/${x.id}/dismiss`, { s: owner, method: "POST", body: {} }); assert.equal((await use("dan", x.id, "act two")).status, 403);
  const i = await ask("dan", { kind: "input", title: "just a question" }); await answer(i.id, { text: "yes" }); assert.equal((await use("dan", i.id, "")).status, 403, "an ordinary request is never an approval");
  const e = await ask("dan", { kind: "approval", title: "old grant", action: "act three" }); await answer(e.id, { choice: "approve" }); new DatabaseSync(DB).prepare("update requests set granted_at = ? where id = ?").run(new Date(Date.now() - GRANT_TTL_MS - 5000).toISOString(), e.id);
  assert.equal((await use("dan", e.id, "act three")).status, 403, "24 h after the grant"); assert.equal((await check("dan", e.id)).approval, "expired");
  const p = await ask("dan", { kind: "approval", title: "paused agent", action: "act four" }); await answer(p.id, { choice: "approve" }); await call("/api/agents/dan/pause", { s: owner, method: "POST", body: {} }); assert.equal((await use("dan", p.id, "act four")).status, 403, "pause stops redemption"); await call("/api/agents/dan/resume", { s: owner, method: "POST", body: {} }); assert.equal((await use("dan", p.id, "act four")).status, 200);
  const o = await ask("dan", { kind: "approval", title: "open too long", action: "act five" }); new DatabaseSync(DB).prepare("update requests set expires = ? where id = ?").run(new Date(Date.now() - 1000).toISOString(), o.id); assert.equal((await answer(o.id, { choice: "approve" })).status, 409, "an approval nobody answered within 24 h cannot be approved late"); assert.equal((await use("dan", o.id, "act five")).status, 403);
});
test("a tainted request never produces a usable approval, and an agent that is tainted when it redeems is refused", async () => {
  await taint("cat"); const t = await ask("cat", { kind: "approval", title: "member says spend", action: "spend $100" }); assert.equal(row(t.id).tainted, 1); assert.equal((await answer(t.id, { choice: "approve" })).status, 200, "the owner may still tap it (the card warns)");
  assert.equal((await use("cat", t.id, "spend $100")).status, 403, "approved but tainted: nothing is granted"); assert.match(JSON.stringify(auditRows("denied.request.use")), /member/);
  const clean = await ask("eve", { kind: "approval", title: "clean ask", action: "act six" }); await answer(clean.id, { choice: "approve" }); await taint("eve"); assert.equal((await use("eve", clean.id, "act six")).status, 403, "the agent became tainted after asking: refused now"); assert.equal(row(clean.id).used_at, null);
});
test("check_request withholds the owner's free text from an agent that is tainted now, even if its request was clean", async () => {
  const r = await ask("fay", { kind: "input", title: "what name?" }); await answer(r.id, { text: "FALCON-PRIVATE" }); assert.equal((await check("fay", r.id)).answer.text, "FALCON-PRIVATE"); await taint("fay");
  const c = await check("fay", r.id); assert.deepEqual(c.answer, { choice: null }); assert.doesNotMatch(JSON.stringify(c), /FALCON-PRIVATE/);
});
test("held-task approval: the server shows the task's own text (not the agent's wording); approving clears the hold once, only while the text still matches; deny and tainted requests do not", async () => {
  const held = (agent: string, title: string, body: string) => Number(new DatabaseSync(DB).prepare("insert into tasks (agent, source, state, title, body, held, created, updated) values (?, 'agent', 'blocked', ?, ?, 'made while working on a member', ?, ?)").run(agent, title, body, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
  const trow = (id: number) => new DatabaseSync(DB).prepare("select state, held from tasks where id = ?").get(id) as any;
  const t1 = held("gus", "Rotate logs", "run logrotate on the build box"); const a = await ask("gus", { kind: "approval", title: "approve my task", action: "routine maintenance", ref: `task:${t1}` });
  const view = (await json(await call("/api/requests?state=open&agent=gus", { s: owner }))).requests.find((r: any) => r.id === a.id); assert.equal(view.action, `Start task #${t1}: Rotate logs\nrun logrotate on the build box`, "the card shows what the task says"); assert.doesNotMatch(JSON.stringify(view), /routine maintenance/);
  assert.equal((await answer(a.id, { choice: "approve" })).status, 200); assert.deepEqual([trow(t1).state, trow(t1).held], ["queued", null], "the hold is cleared"); assert.equal(auditRows("task.approve").some((r) => /via request/.test(r.detail ?? "")), true);
  const t2 = held("gus", "Prune data", "delete old rows"); const b = await ask("gus", { kind: "approval", title: "approve task two", action: "x", ref: `task:${t2}` }); new DatabaseSync(DB).prepare("update tasks set body = 'delete ALL rows' where id = ?").run(t2);
  await answer(b.id, { choice: "approve" }); assert.ok(trow(t2).held, "the task text changed after the card was shown: the hold stays"); 
  const t3 = held("gus", "Mail out", "email the list"); const c = await ask("gus", { kind: "approval", title: "approve task three", action: "x", ref: `task:${t3}` }); await answer(c.id, { choice: "deny" }); assert.ok(trow(t3).held, "deny never releases");
  const t4 = held("ann", "Other agent task", "something"); assert.equal((await agentCall("gus", "/requests/ask", { kind: "approval", title: "someone else's task", action: "x", ref: `task:${t4}` })).status, 400);
  await taint("gus"); const t5 = held("gus", "Tainted ask", "from a member"); const d = await ask("gus", { kind: "approval", title: "approve task five", action: "x", ref: `task:${t5}` }); assert.equal(row(d.id).tainted, 1); await answer(d.id, { choice: "approve" }); assert.ok(trow(t5).held, "a tainted request never clears a hold; the owner uses the task approve route");
});
test("a held task whose text is longer than the card can show cannot be approved from a request (the owner sees all of what the hash covers)", async () => {
  const mk = (title: string, body: string) => Number(new DatabaseSync(DB).prepare("insert into tasks (agent, source, state, title, body, held, created, updated) values ('gus', 'agent', 'blocked', ?, ?, 'from a member', ?, ?)").run(title, body, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
  const long = mk("Housekeeping", `${"routine cleanup. ".repeat(40)}\nLAST LINE: delete the repo`); const r = await agentCall("gus", "/requests/ask", { kind: "approval", title: "approve long task", action: "x", ref: `task:${long}` }); assert.equal(r.status, 400); assert.equal((await json(r)).error, "task text too long to approve here; ask the owner to approve this task in the Tasks list");
  const fy = (await json(await call("/api/requests?state=fyi&agent=gus", { s: owner }))).requests.filter((q: any) => q.title.startsWith(`Task #${long} is held`)); assert.equal(fy.length, 1, "the owner is told once in the inbox"); assert.equal(fy[0].title, `Task #${long} is held and too long to approve from a card; open the Tasks list`); assert.doesNotMatch(JSON.stringify(fy), /delete the repo|Housekeeping/, "no agent text in it");
  await agentCall("gus", "/requests/ask", { kind: "approval", title: "approve long task again", action: "x", ref: `task:${long}` }); assert.equal((await json(await call("/api/requests?state=fyi&agent=gus", { s: owner }))).requests.filter((q: any) => q.title.startsWith(`Task #${long} is held`)).length, 1, "a retry does not add a second notice");
  const ok = mk("Short", "do the small thing"); assert.equal((await agentCall("gus", "/requests/ask", { kind: "approval", title: "approve short task", action: "x", ref: `task:${ok}` })).status, 200);
  const view = (await json(await call("/api/requests?state=open&agent=gus", { s: owner }))).requests.filter((q: any) => q.kind === "approval").every((q: any) => !q.action || !q.action.endsWith("\u2026")); assert.equal(view, true, "no card text is cut off");
});
test("a looping agent cannot flood the audit log with refused redemptions", async () => {
  const a = await ask("cat", { kind: "approval", title: "flood probe", action: "act flood" }); const before = (new DatabaseSync(DB).prepare("select count(*) c from audit_log where action like 'denied.request.use%'").get() as any).c;
  for (let i = 0; i < 40; i++) await use("cat", a.id, "act flood");
  const after = (new DatabaseSync(DB).prepare("select count(*) c from audit_log where action like 'denied.request.use%'").get() as any).c; assert.ok(after - before <= 6, `at most 5 rows plus one summary, got ${after - before}`);
});
test("owner view shows the approval state, and members never see requests or grants", async () => {
  const l = (await json(await call("/api/requests?state=all", { s: owner }))).requests as any[]; assert.ok(l.some((r) => r.approval === "used")); assert.ok(l.some((r) => r.approval === "denied")); assert.equal(l.filter((r) => r.kind !== "approval").every((r) => r.approval === null), true);
  assert.equal((await call("/api/requests?state=all", { s: mia })).status, 403);
});
