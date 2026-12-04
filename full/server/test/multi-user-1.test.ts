import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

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





const sup = async (n: string) => assert.equal((await call("/agents/external", { token: true, method: "POST", body: { name: n } })).status, 201);
const dbq = () => new DatabaseSync(DB);
let owner: S & { id: number }, mia: S & { id: number }, ben: S & { id: number }, room = "";
const admin = (id: number, b: unknown, s: S | undefined = owner) => call(`/api/access/users/${id}`, { s, method: "POST", body: b });

test("setup: an owner, two members, a pending user, an agent and a shared room", async () => {
  owner = await login(OWNER); mia = await login("mia@test.invalid"); ben = await login("ben@test.invalid"); const pend = await login("pend@test.invalid"); void pend; await sup("ann");
  room = (await json(await call("/api/rooms", { s: owner, method: "POST", body: { title: "proj", members: ["ann"] } }))).id;
  assert.equal((await admin(mia.id, { status: "approved", agents: ["ann"], rooms: [room] })).status, 200); assert.equal((await admin(ben.id, { status: "approved", agents: ["ann"], rooms: [room], readOnly: true })).status, 200);
});
test("the owner's DM with an agent is private: a member granted that agent gets the same 404 as for a missing conversation on the conversation route, the state list, search, the event stream and sending", async () => {
  assert.equal((await call("/api/conversations/dm:ann/messages", { s: owner, method: "POST", body: { text: "PRIVATE-OWNER-TEXT here" } })).status, 202);
  const hidden = await call("/api/conversations/dm:ann", { s: mia }), missing = await call("/api/conversations/dm:nobody", { s: mia }); assert.equal(hidden.status, 404); assert.deepEqual(await hidden.json(), await missing.json());
  const st = await json(await call("/api/state", { s: mia })); assert.equal(st.conversations.some((c: any) => c.id === "dm:ann"), false); assert.ok(st.conversations.some((c: any) => c.id === room), "the shared room is still there");
  const sm = await json(await call("/api/search?q=PRIVATE-OWNER-TEXT", { s: mia })); assert.equal(sm.results.length, 0); const so = await json(await call("/api/search?q=PRIVATE-OWNER-TEXT", { s: owner })); assert.ok(so.results.length >= 1, "the owner still finds it");
  assert.equal((await call("/api/conversations/dm:ann/messages", { s: mia, method: "POST", body: { text: "hi" } })).status, 404);
  const ctl = new AbortController(), res = await fetch(`${O}/api/events`, { headers: { cookie: mia.cookie }, signal: ctl.signal }); let buf = ""; (async () => { try { for await (const c of res.body as any) buf += Buffer.from(c).toString(); } catch {  } })();
  await new Promise((r) => setTimeout(r, 200)); await call("/api/conversations/dm:ann/messages", { s: owner, method: "POST", body: { text: "PRIVATE-STREAM-TEXT" } }); await new Promise((r) => setTimeout(r, 500)); ctl.abort(); assert.doesNotMatch(buf, /PRIVATE-STREAM-TEXT|PRIVATE-OWNER-TEXT/, "nothing from the owner's DM reaches a member's stream");
  assert.equal((await call("/api/files/" + "0".repeat(24), { s: mia })).status, 403, "files are owner-only");
});
test("the agent-to-agent DM is the owner's too: a member granted both agents gets 404 on every route", async () => {
  await sup("bob"); assert.equal((await admin(mia.id, { agents: ["ann", "bob"] })).status, 200);
  const send = await fetch(`http://127.0.0.1:${UI + 1000}/send_message`, { method: "POST", headers: { authorization: `Bearer ${agentToken(loadSecret(`${dir}/secret`), "ann")}`, "content-type": "application/json" }, body: JSON.stringify({ to: "bob", text: "PRIVATE-PAIR-TEXT plan" }) }); assert.ok(send.status < 300, `agent-to-agent message ${send.status}`);
  const owner404 = await call("/api/conversations/dm:ann+bob", { s: owner }); const hidden = await call("/api/conversations/dm:ann+bob", { s: mia }), missing = await call("/api/conversations/dm:nobody", { s: mia }); assert.equal(hidden.status, 404); assert.deepEqual(await hidden.json(), await missing.json()); assert.equal(owner404.status, 200, "the pair DM exists and the owner can read it");
  const st = await json(await call("/api/state", { s: mia })); assert.equal(st.conversations.some((c: any) => c.id.startsWith("dm:")), false, "no DM of any kind in a member's list");
  assert.equal((await json(await call("/api/search?q=PRIVATE-PAIR-TEXT", { s: mia }))).results.length, 0); assert.equal((await call("/api/conversations/dm:ann+bob/messages", { s: mia, method: "POST", body: { text: "x" } })).status, 404);
  assert.equal((await admin(mia.id, { agents: ["ann"] })).status, 200);
});
test("roster: the owner and approved people who can see the conversation, as {id, name, role} only; viewer for read-only; pending and disabled people are not listed", async () => {
  const keys = (o: any) => Object.keys(o).sort().join(",");
  const forMember = (await json(await call(`/api/state`, { s: mia }))).conversations.find((c: any) => c.id === room).roster, forOwner = (await json(await call(`/api/state`, { s: owner }))).conversations.find((c: any) => c.id === room).roster;
  assert.deepEqual(forMember, forOwner, "everyone in the room sees the same roster"); assert.deepEqual(forOwner.map((p: any) => [p.id, p.role]), [[owner.id, "owner"], [mia.id, "contributor"], [ben.id, "viewer"]]);
  for (const p of forMember) assert.equal(keys(p), "id,name,role", "no email, subject, grants or status"); assert.doesNotMatch(JSON.stringify(forMember), /@test\.invalid|stub:|google/i);
  const dm = (await json(await call(`/api/state`, { s: owner }))).conversations.find((c: any) => c.id === "dm:ann").roster; assert.deepEqual(dm.map((p: any) => p.role), ["owner"], "the owner's DM lists only the owner");
  assert.equal((await admin(ben.id, { status: "disabled" })).status, 200); const after = (await json(await call(`/api/state`, { s: owner }))).conversations.find((c: any) => c.id === room).roster;
  const after2 = (await json(await call(`/api/state`, { s: owner }))).conversations.find((c: any) => c.id === room).roster; assert.equal(after2.some((p: any) => p.id === ben.id), false, "a disabled person is dropped"); void after;
  assert.equal((await admin(ben.id, { status: "approved" })).status, 200); ben = await login("ben@test.invalid"); 
});
test("send grant: off by default even with the server switch on; only an owner session sets it; it is audited; read-only still wins; a member cannot grant themselves", async () => {
  const say = (s: S, text = "hello from a contributor") => call(`/api/conversations/${encodeURIComponent(room)}/messages`, { s, method: "POST", body: { text } });
  assert.equal((await json(await call("/api/me", { s: mia }))).canSend, false); const r0 = await say(mia); assert.equal(r0.status, 403); assert.deepEqual(await json(r0), { error: "sending is not enabled for you" });
  assert.equal((await admin(mia.id, { canSend: "yes" })).status, 400); assert.equal((await admin(mia.id, { canSend: true, role: "owner" })).status, 400, "no other keys");
  { const r = await call(`/api/access/users/${mia.id}`, { s: mia, method: "POST", body: { canSend: true } }); assert.equal(r.status, 403, "a member cannot grant themselves"); const a = await call(`/api/access/users/${mia.id}`, { method: "POST", body: { canSend: true }, origin: null }); assert.equal(a.status, 401); }
  assert.equal((await admin(mia.id, { canSend: true }, owner)).status, 200); assert.equal((await json(await call("/api/me", { s: mia }))).canSend, true); const ok = await say(mia); assert.equal(ok.status, 202); const m = await json(ok); assert.deepEqual([m.from, m.sender.role, m.tainted], [`member:${mia.id}`, "member", true]);
  const rows = dbq().prepare("select actor, detail from audit_log where action = 'access.sendgrant' and target = ?").all(`user:${mia.id}`) as any[]; assert.equal(rows.length, 1); assert.match(rows[0].actor, /^user:/); assert.deepEqual(JSON.parse(rows[0].detail), { from: false, to: true });
  assert.equal((await admin(mia.id, { canSend: true })).status, 200); assert.equal((dbq().prepare("select count(*) c from audit_log where action = 'access.sendgrant' and target = ?").get(`user:${mia.id}`) as any).c, 1, "an unchanged value is not audited again");
  assert.equal((await admin(ben.id, { canSend: true })).status, 200); const ro = await say(ben); assert.equal(ro.status, 403); assert.equal((await json(ro)).error, "read-only", "a viewer cannot send even with the grant");
  const list = (await json(await call("/api/access/users", { s: owner }))).users; assert.equal(list.find((u: any) => u.id === mia.id).canSend, true); assert.equal(list.find((u: any) => u.id === ben.id).readOnly, true);
  assert.equal((await admin(mia.id, { canSend: false })).status, 200); assert.equal((await say(mia)).status, 403); assert.equal((await json(await call("/api/me", { s: mia }))).canSend, false);
  assert.equal(JSON.stringify(await json(await call("/api/me", { s: owner }))).includes('"canSend":true'), true, "the owner can always send");
});
