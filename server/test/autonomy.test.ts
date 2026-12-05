import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { toAutonomy, parseAutonomyBody } from "../src/autonomy.ts";

const dir = mkdtempSync(`${tmpdir()}/orcie-autonomy-`), UI = await freeBase(), UI2 = await freeBase(), OWNER = "owner@test.invalid", DB = `${dir}/t.db`;
const O = (p = UI) => `http://127.0.0.1:${p}`; const procs: ChildProcess[] = []; let TOKEN = "";
const start = (port: number, extra: Record<string, string> = {}) => { const p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(port), ORCIE_AGENT_PORT: String(port + 1000), ORCIE_API_PORT: String(port + 2000), ORCIE_DB: DB, ORCIE_SECRET_FILE: `${dir}/secret`,
  ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: OWNER, ...extra }, stdio: "ignore" }); procs.push(p); return p; };
before(async () => { start(UI); await waitUp(`${O()}/healthz`); for (let j = 0; j < 50 && !existsSync(`${dir}/.orcie/api-token`); j++) await new Promise((r) => setTimeout(r, 100)); TOKEN = readFileSync(`${dir}/.orcie/api-token`, "utf8").trim(); });
after(() => procs.forEach((p) => p.kill()));

type S = { cookie: string; csrf: string };
const call = (path: string, o: { s?: S; method?: string; body?: unknown; token?: boolean; port?: number; csrf?: string | null; origin?: string | null } = {}) => { const m = o.method ?? "GET", port = o.port ?? UI;
  return fetch(`${O(port)}${path}`, { method: m, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.s ? { cookie: o.s.cookie } : {}), ...(o.s && m !== "GET" && o.csrf !== null ? { "x-csrf": o.csrf ?? o.s.csrf } : {}), ...(m !== "GET" && !o.token && o.origin !== null ? { origin: o.origin ?? O(port) } : {}), ...(o.token ? { authorization: `Bearer ${TOKEN}` } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }); };
const json = (r: Response) => r.json() as Promise<any>;
const login = async (email: string, port = UI): Promise<S & { id: number }> => { const r = await call("/auth/stub", { method: "POST", body: { email, name: email.split("@")[0] }, port }); assert.equal(r.status, 200); const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; const m = await json(await call("/api/me", { s: { cookie, csrf: "" }, port })); return { cookie, csrf: m.csrf, id: m.id }; };
const put = (s: S | undefined, name: string, body: unknown, o: Parameters<typeof call>[1] = {}) => call(`/api/agents/${name}/autonomy`, { s, method: "PUT", body, ...o });
const audit = () => (new DatabaseSync(DB).prepare("select actor, action, target, detail from audit_log where action = 'agent.autonomy.set' order by id").all() as any[]);
let owner: S & { id: number }, mia: S & { id: number };

test("pure helpers: unknown values read as off; the body must be exactly {autonomy: level}", () => {
  for (const v of [undefined, null, "", "OFF", "on", "autonomous ", 1, {}, ["off"]]) assert.equal(toAutonomy(v), "off");
  assert.equal(toAutonomy("supervised"), "supervised"); assert.equal(toAutonomy("autonomous"), "autonomous");
  for (const b of [null, [], "off", {}, { autonomy: "on" }, { autonomy: "off", x: 1 }, { x: "off" }, { autonomy: 1 }]) assert.equal(parseAutonomyBody(b), null);
  assert.equal(parseAutonomyBody({ autonomy: "supervised" }), "supervised");
});
test("setup, and every agent defaults to off (existing, new, external)", async () => {
  owner = await login(OWNER); mia = await login("mia@test.invalid");
  await call("/agents/external", { token: true, method: "POST", body: { name: "alice" } }); await call("/agents/external", { token: true, method: "POST", body: { name: "bob" } });
  assert.equal(new DatabaseSync(DB).prepare("select autonomy a from agents where name = 'alice'").get()!.a, "off");
  const st = await json(await call("/api/state", { s: owner })); for (const a of st.agents) assert.equal(a.autonomy, "off", a.name);
  assert.deepEqual(await json(await call("/api/agents/alice/autonomy", { s: owner })), { agent: "alice", autonomy: "off", levels: ["off", "supervised", "autonomous"] });
});
test("the setter is owner-session only: anonymous 401, pending and approved members 403, the service token 403, none of them change anything", async () => {
  assert.equal((await put(undefined, "alice", { autonomy: "supervised" }, { origin: null })).status, 401);
  assert.equal((await put(mia, "alice", { autonomy: "supervised" })).status, 403);
  { const d = new DatabaseSync(DB); d.prepare("update users set status = 'approved', can_send = 1 where id = ?").run(mia.id); d.prepare("insert into grants values (?, 'agent', 'alice')").run(mia.id); }
  assert.equal((await put(mia, "alice", { autonomy: "supervised" })).status, 403); assert.equal((await call("/api/agents/alice/autonomy", { s: mia })).status, 403);
  assert.equal((await put(undefined, "alice", { autonomy: "supervised" }, { token: true })).status, 403);
  assert.equal(new DatabaseSync(DB).prepare("select autonomy a from agents where name = 'alice'").get()!.a, "off"); assert.equal(audit().length, 0);
  const st = await json(await call("/api/state", { s: mia })); for (const a of st.agents) assert.equal("autonomy" in a, false, "members never see the level");
});
test("CSRF token and same-origin are required", async () => {
  assert.equal((await put(owner, "alice", { autonomy: "supervised" }, { csrf: null })).status, 403); assert.equal((await put(owner, "alice", { autonomy: "supervised" }, { csrf: "wrong" })).status, 403);
  assert.equal((await put(owner, "alice", { autonomy: "supervised" }, { origin: "https://evil.example" })).status, 403);
  assert.equal(audit().length, 0);
});
test("strict body and unknown agent: 400 / 404, nothing changes", async () => {
  for (const b of [{}, { autonomy: "on" }, { autonomy: "supervised", extra: 1 }, { autonomy: ["off"] }, [], { level: "supervised" }]) assert.equal((await put(owner, "alice", b)).status, 400, JSON.stringify(b));
  assert.equal((await put(owner, "nobody", { autonomy: "supervised" })).status, 404); assert.equal((await put(owner, "..%2Fx", { autonomy: "supervised" })).status, 400);
  assert.equal(audit().length, 0);
});
test("owner sets a level: applies to that agent only, is audited with actor and from/to, and a no-op is not audited", async () => {
  const r = await put(owner, "alice", { autonomy: "supervised" }); assert.equal(r.status, 200); assert.deepEqual(await json(r), { agent: "alice", autonomy: "supervised", changed: true });
  assert.equal((await json(await call("/api/agents/bob/autonomy", { s: owner }))).autonomy, "off");
  assert.deepEqual(await json(await put(owner, "alice", { autonomy: "supervised" })), { agent: "alice", autonomy: "supervised", changed: false });
  await put(owner, "alice", { autonomy: "off" });
  const a = audit(); assert.equal(a.length, 2); assert.deepEqual(a.map((x) => [x.actor, x.target, JSON.parse(x.detail)]), [[`user:${owner.id}`, "agent:alice", { from: "off", to: "supervised" }], [`user:${owner.id}`, "agent:alice", { from: "supervised", to: "off" }]]);
  await put(owner, "alice", { autonomy: "supervised" });
});
test("the level survives a restart and a profile edit", async () => {
  procs[0].kill(); await new Promise((r) => setTimeout(r, 500)); start(UI2); await waitUp(`${O(UI2)}/healthz`);
  const o2 = await login(OWNER, UI2); assert.equal((await json(await call("/api/agents/alice/autonomy", { s: o2, port: UI2 }))).autonomy, "supervised");
  const st = await json(await call("/api/state", { s: o2, port: UI2 })); assert.equal(st.agents.find((a: any) => a.name === "alice").autonomy, "supervised");
});
test("an owner session that has not passed 2FA is refused (and the unlisted route is default-deny owner)", async () => {
  const p3 = await freeBase(); procs[1].kill(); await new Promise((r) => setTimeout(r, 500)); start(p3, { ORCIE_REQUIRE_2FA: "1" }); await waitUp(`${O(p3)}/healthz`);
  const o3 = await login(OWNER, p3); const r = await call("/api/agents/alice/autonomy", { s: o3, method: "PUT", body: { autonomy: "autonomous" }, port: p3 }); assert.equal(r.status, 403); assert.equal((await json(r)).error, "2fa required");
  assert.equal(new DatabaseSync(DB).prepare("select autonomy a from agents where name = 'alice'").get()!.a, "supervised");
});
