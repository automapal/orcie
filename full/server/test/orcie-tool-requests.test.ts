import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { TOOLS } from "../src/host-tools.ts";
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





const AP = UI + 1000, TOOL = `${process.cwd()}/harness/bin/orcie-tool`;
const tool = (who: string, name: string, ...args: string[]) => { const r = spawnSync("bash", [TOOL, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, ORCIE_SERVER: `http://127.0.0.1:${AP}`, ORCIE_AGENT_TOKEN: agentToken(loadSecret(`${dir}/secret`), who), ORCIE_CONVERSATION: "", ORCIE_TOOL: name } }); return { out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim(), code: r.status }; };
const sup = async (n: string) => { assert.equal((await call("/agents/external", { token: true, method: "POST", body: { name: n } })).status, 201); assert.equal((await call(`/api/agents/${n}/autonomy`, { s: owner, method: "PUT", body: { autonomy: "supervised" } })).status, 200); };
const row = (id: number) => new DatabaseSync(DB).prepare("select * from requests where id = ?").get(id) as any;
const answer = (id: number, b: unknown) => call(`/api/requests/${id}/answer`, { s: owner, method: "POST", body: b });
const idOf = (out: string) => Number(/request #(\d+)/.exec(out)![1]);
let owner: S & { id: number };

test("setup", async () => { owner = await login(OWNER); for (const n of ["ann", "bob"]) await sup(n); });
test("the tools are installed for host (tmux) agents too, and the shell script parses", () => { for (const t of ["ask_owner", "check_request", "report_status", "use_approval"]) assert.ok(TOOLS.includes(t), t); assert.equal(spawnSync("bash", ["-n", TOOL]).status, 0); });
test("ask_owner: usage text without arguments; a decision with options returns at once; the same title returns the same request", async () => {
  const u = tool("ann", "ask_owner"); assert.equal(u.code, 1); assert.match(u.err, /usage: ask_owner/); assert.match(u.err, /never put passwords/i);
  const a = tool("ann", "ask_owner", "decision", "Which colour?", "--body", "for the logo", "--option", "red", "--option", "blue", "--urgency", "high"); assert.equal(a.code, 0, a.err); assert.match(a.out, /^request #\d+ sent to the owner\. Keep working/); const id = idOf(a.out);
  const r = row(id); assert.deepEqual([r.agent, r.kind, r.title, r.body, r.urgency, JSON.parse(r.options).map((o: any) => o.label)], ["ann", "decision", "Which colour?", "for the logo", "high", ["red", "blue"]]);
  const again = tool("ann", "ask_owner", "decision", "Which colour?", "--option", "red", "--option", "blue"); assert.match(again.out, new RegExp(`^already open as request #${id}`)); assert.equal((new DatabaseSync(DB).prepare("select count(*) c from requests where title = 'Which colour?'").get() as any).c, 1);
});
test("hostile arguments arrive as data, exactly: quotes, newlines, $(...), backticks and leading dashes never reach the shell or the JSON structure", async () => {
  const title = `x"; $(touch /tmp/pwned-orcie) \`id\` \\ ' ${"{"}"kind":"approval"}`, body = "line one\nline two --option nope";
  const a = tool("bob", "ask_owner", "input", title, "--body", body); assert.equal(a.code, 0, a.err); const r = row(idOf(a.out)); assert.equal(r.title, title); assert.equal(r.body, body); assert.equal(r.kind, "input"); assert.equal(spawnSync("test", ["-e", "/tmp/pwned-orcie"]).status, 1, "no command ran");
  const neg = tool("bob", "ask_owner", "input", "-n starts with a dash"); assert.equal(neg.code, 0, neg.err); assert.equal(row(idOf(neg.out)).title, "-n starts with a dash");
});
test("bad calls give a clear error and exit 1: unknown option, missing value, the server's refusals (too many options, approval without action, off-spec kind)", async () => {
  for (const args of [["input", "t", "--bogus", "x"], ["input", "t", "--body"], ["decision", "t", "--option", "only"], ["decision", "t"], ["approval", "t"], ["fyi", "t"], ["input", "t", "--urgency", "urgent"], ["input", "t", "--ref", "task:99999"]]) { const r = tool("bob", "ask_owner", ...args); assert.equal(r.code, 1, args.join(" ")); assert.match(r.out + r.err, /error: /, args.join(" ")); }
});
test("check_request shows the state and the owner's answer; report_status posts a status item; both refuse another agent's id and bad input", async () => {
  const a = tool("ann", "ask_owner", "decision", "Ship it?", "--option", "ship", "--option", "wait"); const id = idOf(a.out); assert.match(tool("ann", "check_request", String(id)).out, new RegExp(`^request #${id}: open$`));
  assert.equal((await answer(id, { choice: "o1" })).status, 200); const c = tool("ann", "check_request", String(id)); assert.match(c.out, new RegExp(`request #${id}: answered\\nanswer: ship \\(option o1\\)`));
  const free = idOf(tool("ann", "ask_owner", "input", "What name?").out); await answer(free, { text: "Falcon" }); assert.match(tool("ann", "check_request", String(free)).out, /answer: Falcon/);
  assert.equal(tool("bob", "check_request", String(id)).code, 1, "another agent's request is refused"); assert.equal(tool("ann", "check_request").code, 1); assert.equal(tool("ann", "check_request", "abc").code, 1);
  const s = tool("ann", "report_status", "build is green", "all 399 tests pass"); assert.equal(s.code, 0, s.err); assert.match(s.out, /^status posted for the owner \(#\d+\)$/); assert.equal(row(Number(/#(\d+)/.exec(s.out)![1])).state, "fyi"); const again = tool("ann", "report_status", "too soon"); assert.equal(again.code, 0); assert.match(again.out, /^error: one status item per minute/); assert.equal(tool("ann", "report_status").code, 1);
});
test("approvals through the tools: ask, the owner approves, use_approval grants once, a changed byte or a second use is refused", async () => {
  const action = "pay the domain renewal of $12";
  const a = tool("bob", "ask_owner", "approval", "Renew the domain?", "--action", action); const id = idOf(a.out); assert.match(tool("bob", "check_request", String(id)).out, /approval: pending/); assert.equal(tool("bob", "use_approval", String(id), action).code, 1, "not approved yet");
  assert.equal((await answer(id, { choice: "approve" })).status, 200); assert.match(tool("bob", "check_request", String(id)).out, /approval: approved\)\nanswer: Approve \(option approve\)/);
  assert.match(tool("bob", "use_approval", String(id), action + " ").out, /^not granted: /); const ok = tool("bob", "use_approval", String(id), action); assert.equal(ok.code, 0, ok.err); assert.match(ok.out, /^granted: you may do exactly that action now, once$/); assert.match(tool("bob", "use_approval", String(id), action).out, /^not granted: already used/); assert.match(tool("bob", "check_request", String(id)).out, /approval: used/);
  assert.equal(tool("bob", "use_approval", "1").code, 1);
});
test("an over-long held task: the tool prints the plain instruction, and the inbox gets one notice, capped like status items", async () => {
  await sup("cat"); const mk = (n: number) => Number(new DatabaseSync(DB).prepare("insert into tasks (agent, source, state, title, body, held, created, updated) values ('cat', 'agent', 'blocked', ?, ?, 'x', ?, ?)").run(`T${n}`, "long ".repeat(200), new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
  const t = mk(1); const r = tool("cat", "ask_owner", "approval", "approve my task", "--action", "x", "--ref", `task:${t}`); assert.equal(r.code, 1); assert.equal(r.out, "error: task text too long to approve here; ask the owner to approve this task in the Tasks list");
  for (let i = 2; i <= 30; i++) tool("cat", "ask_owner", "approval", `approve task ${i}`, "--action", "x", "--ref", `task:${mk(i)}`);
  const n = (new DatabaseSync(DB).prepare("select count(*) c from requests where agent = 'cat' and kind = 'fyi'").get() as any).c; assert.ok(n <= 20, `notices are capped at 20, got ${n}`);
});
