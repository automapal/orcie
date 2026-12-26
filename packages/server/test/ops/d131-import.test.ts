// D131 slice 3: import of an agents bundle into an Orcie that already has an agent with the same id and name (design § Tests
// "Import"). The bundle comes from a real export of a second server. Author: automapal-backend-dev.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { exportAgents } from "../../src/adapters/bundle-export.js";
import { applyImport, ImportRefused, planImport } from "../../src/adapters/bundle-import.js";
import { createImports, IMPORT_KEEP_MS } from "../../src/adapters/bundle-imports.js";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { readBundle } from "../../src/domain/bundle-format.js";
import { unpack } from "../../src/domain/bundle-archive.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const PASS = "a long export passphrase 42";
const dirs: string[] = [];
const servers: RunningServer[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await s.stop(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

type S = { cookie: string; csrf: string };
async function orcie(enroll = false) {
  const dir = tmp("orcie-d131i-"), keyDir = tmp("orcie-d131ik-");
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  servers.push(srv);
  const owner = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) } : {}) });
  const agent = async (name: string) => { const r = await call("POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201); return (await r.json()) as { id: string; dmId: string }; };
  const sql = (q: string, ...a: Array<string | number | null>) => { const db = new DatabaseSync(join(dir, "orcie.db")); try { return db.prepare(q).all(...a) as Array<Record<string, unknown>>; } finally { db.close(); } };
  return { dir, srv, owner: owner as S, call, agent, sql };
}
const WS = (o: { sql: (q: string) => Array<Record<string, unknown>> }) => String(o.sql("SELECT workspace_id AS w FROM agents LIMIT 1")[0]!["w"]);
async function* once(b: Buffer) { yield b; }

/** A source Orcie with Ada (a DM message, a file, a reminder, a queued task, autonomy on, a /data file) and Bo (sudo on), exported and unpacked. */
async function bundle(enroll = false) {
  const s = await orcie(enroll);
  const ada = await s.agent("Ada"), bo = await s.agent("Bo");
  expect((await s.call("POST", `/api/conversations/${ada.dmId}/messages`, { text: "remember the launch date", clientMessageId: "m1" })).status).toBeLessThan(300);
  await s.srv.idle();
  const ws = WS(s), now = new Date().toISOString();
  s.sql("INSERT INTO files (workspace_id, id, conversation_id, name, content_type, size, created_at) VALUES (?,?,?,?,?,?,?)", ws, "f-shared", ada.dmId, "plan.txt", "text/plain", 4, now);
  mkdirSync(join(s.dir, "files"), { recursive: true }); writeFileSync(join(s.dir, "files", "f-shared"), "plan");
  s.sql("INSERT INTO reminders (workspace_id, id, agent_id, note, due_at, created_at) VALUES (?,?,?,?,?,?)", ws, "r-1", ada.id, "call back", new Date(Date.now() + 60_000).toISOString(), now);
  s.sql("INSERT INTO tasks (workspace_id, id, agent_id, source, state, due_at, title, text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", ws, "t-1", ada.id, "owner", "queued", now, "Sort", "sort the files", now, now);
  s.sql("INSERT OR REPLACE INTO agent_autonomy (workspace_id, agent_id, level) VALUES (?,?,?)", ws, ada.id, "autonomous");
  s.sql("UPDATE agents SET sudo_on = 1, web_on = 0, browser_on = 0 WHERE workspace_id = ? AND id = ?", ws, bo.id);
  s.sql("UPDATE agents SET sudo_on = 0, web_on = 1, browser_on = 1, org_manager_person = 'p_someone' WHERE workspace_id = ? AND id = ?", ws, ada.id);
  s.sql("INSERT OR REPLACE INTO agent_budget (workspace_id, agent_id, daily_tokens, daily_actions) VALUES (?,?,?,?)", ws, ada.id, 5000, 40);
  // QA on c2278c3d: a request Ada made in a room stays behind at export, so the round trip still works.
  s.sql("INSERT INTO requests (workspace_id, id, agent_id, conversation_id, kind, state, urgency, title, created_at) VALUES (?,?,?,?,?,?,?,?,?)", ws, 9, ada.id, "room-elsewhere", "decision", "open", "normal", "In a room", now);
  // Settings that never arrive as they were: a relaxed DM, an HR role, a granted approval not used yet, an open request.
  s.sql("UPDATE conversations SET relaxed = 'on' WHERE workspace_id = ? AND id = ?", ws, ada.dmId);
  s.sql("UPDATE agents SET role = 'hr' WHERE workspace_id = ? AND id = ?", ws, bo.id);
  s.sql("INSERT INTO requests (workspace_id, id, agent_id, conversation_id, kind, state, urgency, title, created_at, answer, answered_at, grant_expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    ws, 7, ada.id, ada.dmId, "approval", "answered", "normal", "Deploy", now, "approve", now, new Date(Date.now() + 3_600_000).toISOString());
  s.sql("INSERT INTO requests (workspace_id, id, agent_id, conversation_id, kind, state, urgency, title, created_at) VALUES (?,?,?,?,?,?,?,?,?)", ws, 8, ada.id, ada.dmId, "decision", "open", "normal", "Pick", now);
  mkdirSync(join(s.dir, "agents", ada.id, "work"), { recursive: true }); writeFileSync(join(s.dir, "agents", ada.id, "work", "notes.txt"), "draft");
  const file = join(tmp("orcie-d131ib-"), "x.orcie-bundle");
  await exportAgents({ dataDir: s.dir, workspaceId: ws, agentIds: [ada.id, bo.id], passphrase: PASS, out: file, createdAt: now });
  const out = tmp("orcie-d131iu-");
  const b = await readBundle(PASS, once(readFileSync(file)));
  await unpack(b.plain, out, { maxTotal: 1 << 30 });
  return { ada, bo, out, file };
}

describe("D131 slice 3: import", () => {
  it("into an Orcie with an agent of the same id and name: both survive, every reference follows the new ids, everything arrives paused and tainted", { timeout: 60_000 }, async () => {
    const src = await bundle();
    const t = await orcie();
    const here = await t.agent("Ada"); // same name, and the same id ("ada") and DM id as the bundle's Ada
    expect(here.id).toBe(src.ada.id);
    const ws = WS(t);
    t.sql("INSERT INTO files (workspace_id, id, conversation_id, name, content_type, size, created_at) VALUES (?,?,?,?,?,?,?)", ws, "f-shared", here.dmId, "mine.txt", "text/plain", 4, new Date().toISOString());
    const before = JSON.stringify(t.sql("SELECT * FROM agents WHERE id = ?", here.id));

    const plan = planImport(t.dir, ws, src.out, { providerSignedIn: () => true, host: { cpus: 8, memoryMb: 16384 }, now: new Date() });
    expect(plan.preview.warnings).toContain("names_changed");
    const pa = plan.preview.agents.find((a) => a.name === "Ada")!, pb = plan.preview.agents.find((a) => a.name === "Bo")!;
    expect(pa).toMatchObject({ newName: "Ada imported", conversations: 1, messages: 2, raised: { autonomy: true, web: true, browser: true, dailyTokens: 5000, dailyActions: 40 } }); // the owner's line and the agent's reply
    expect(pb.raised).toEqual({ sudo: true });
    expect(pa.raised).not.toHaveProperty("dailyBudget"); // tokens and actions are never money
    expect(pa.dataBytes).toBe(5);
    expect(plan.preview.schedules).toBe(3); // the reminder, the queued task, the autonomy level
    applyImport(t.dir, ws, plan, new Date());

    const newAda = plan.result.agents.find((a) => a.sourceId === src.ada.id)!;
    expect(newAda.id).not.toBe(here.id);
    expect(JSON.stringify(t.sql("SELECT * FROM agents WHERE id = ?", here.id))).toBe(before); // never overwritten
    const row = t.sql("SELECT * FROM agents WHERE id = ?", newAda.id)[0]!;
    expect(row["name"]).toBe("Ada imported");
    expect(row["org_manager_person"]).toBe(""); // a person isn't carried: Ada reports to the owner here
    const dm = String(row["dm_id"]);
    expect(dm).not.toBe(here.dmId);
    expect(newAda.dmId).toBe(dm); // the result names the new DM, not the bundle's
    expect(t.sql("SELECT title FROM conversations WHERE id = ?", dm)[0]!["title"]).toBe("Ada imported");
    expect(t.sql("SELECT text FROM messages WHERE conversation_id = ?", dm).map((m) => m["text"])).toContain("remember the launch date");
    // The file: a new id (the bundle's was taken here), its bytes moved in under it, here's own file untouched.
    const f = t.sql("SELECT id FROM files WHERE conversation_id = ?", dm);
    expect(f).toHaveLength(1);
    expect(f[0]!["id"]).not.toBe("f-shared");
    expect(readFileSync(join(t.dir, "files", String(f[0]!["id"])), "utf8")).toBe("plan");
    expect(t.sql("SELECT conversation_id FROM files WHERE id = 'f-shared'")[0]!["conversation_id"]).toBe(here.dmId);
    // Schedules and state point at the new agent; nothing runs by itself: the agent is paused, the task held.
    expect(t.sql("SELECT agent_id FROM reminders").map((r) => r["agent_id"])).toEqual([newAda.id]);
    expect(t.sql("SELECT agent_id, held, state FROM tasks")).toEqual([{ agent_id: newAda.id, held: 1, state: "queued" }]);
    expect(t.sql("SELECT level FROM agent_autonomy WHERE agent_id = ?", newAda.id)[0]!["level"]).toBe("autonomous");
    expect(t.sql("SELECT agent_id FROM agent_pause").map((r) => r["agent_id"]).sort()).toEqual(plan.result.agents.map((a) => a.id).sort());
    // The DM's session starts tainted; the agent has seen its history (no turn over the whole of it on resume).
    expect(t.sql("SELECT taint_fresh, session_ref FROM sessions WHERE agent_id = ? AND conversation_id = ?", newAda.id, dm)).toEqual([{ taint_fresh: 1, session_ref: "" }]);
    const maxSeq = Number(t.sql("SELECT MAX(seq) AS n FROM messages WHERE conversation_id = ?", dm)[0]!["n"]);
    expect(t.sql("SELECT seq FROM delivery_positions WHERE agent_id = ? AND conversation_id = ?", newAda.id, dm)[0]!["seq"]).toBe(maxSeq);
    expect(readFileSync(join(t.dir, "agents", newAda.id, "work", "notes.txt"), "utf8")).toBe("draft");
    expect(t.sql("SELECT relaxed FROM conversations WHERE id = ?", dm)[0]!["relaxed"]).toBe("default");
    expect(t.sql("SELECT role FROM agents WHERE id = ?", plan.result.agents.find((a) => a.sourceId === src.bo.id)!.id)[0]!["role"]).toBe("worker");
    const reqs = t.sql("SELECT state, grant_used_at, agent_id, conversation_id FROM requests ORDER BY id");
    expect(reqs.map((r) => [r["state"], r["grant_used_at"] !== null, r["agent_id"], r["conversation_id"]])).toEqual([["answered", true, newAda.id, dm], ["expired", false, newAda.id, dm]]);
    // The server sees them: listed, paused.
    const list = ((await (await t.call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; name: string; paused?: true }> }).agents;
    expect(list.find((a) => a.id === newAda.id)).toMatchObject({ name: "Ada imported", paused: true });
    expect(list.find((a) => a.id === here.id)?.name).toBe("Ada");
  });

  it("a row that fails the checks refuses the whole import with nothing written; a failure while inserting rolls every row back", { timeout: 60_000 }, async () => {
    const src = await bundle();
    const t = await orcie();
    const ws = WS(t);
    const count = () => JSON.stringify(["agents", "conversations", "messages", "files", "reminders", "tasks", "agent_pause", "sessions"].map((x) => t.sql(`SELECT COUNT(*) AS n FROM ${x}`)[0]!["n"]));
    const before = count();
    const h = { providerSignedIn: () => true, host: { cpus: 8, memoryMb: 16384 }, now: new Date() };
    const refusal = (fn: () => unknown) => { try { fn(); return "ok"; } catch (e) { return e instanceof ImportRefused ? e.code : String(e); } };
    const msgs = join(src.out, "rows", "messages.jsonl"), good = readFileSync(msgs, "utf8");
    const tamper = (f: string, edit: (s: string) => string, run: () => unknown) => { const p = join(src.out, f), keep = readFileSync(p, "utf8"); writeFileSync(p, edit(keep)); try { return refusal(run); } finally { writeFileSync(p, keep); } };
    const plan = () => planImport(t.dir, ws, src.out, h);
    expect(tamper("rows/messages.jsonl", (s) => s.replace('"text":', '"extra":1,"text":'), plan)).toBe("bad_entry"); // unknown column
    expect(tamper("rows/agents.jsonl", (s) => s.replace('"name":"Ada"', '"name":"Ada<script>"'), plan)).toBe("bad_entry"); // the hire rules
    expect(tamper("rows/agents.jsonl", (s) => s.replace('"retired":0', '"retired":1'), plan)).toBe("bad_entry");
    expect(tamper("rows/reminders.jsonl", (s) => s.replace(/"agent_id":"[^"]+"/, '"agent_id":"someone-else"'), plan)).toBe("bad_entry"); // not in the bundle
    expect(tamper("rows/agents.jsonl", (s) => s.replace(/"profile_instructions":"[^"]*"/, `"profile_instructions":"${"x".repeat(4001)}"`), plan)).toBe("bad_entry");
    expect(tamper("rows/conversations.jsonl", (s) => s.replace('"kind":"owner-dm"', '"kind":"room"'), plan)).toBe("bad_entry");
    writeFileSync(join(src.out, "rows", "sessions.jsonl"), "{}\n");
    expect(refusal(plan)).toBe("bad_entry"); // a table that is never carried
    rmSync(join(src.out, "rows", "sessions.jsonl"));
    expect(readFileSync(msgs, "utf8")).toBe(good);
    expect(count()).toBe(before);
    // A plan whose last insert fails (a repeated message seq): no row of it stays, no folder is moved in.
    const p = plan();
    p.rows["requests"] = [...(p.rows["requests"] ?? []), { ...p.rows["messages"]![0]! }];
    expect(() => applyImport(t.dir, ws, p, new Date())).toThrow();
    expect(count()).toBe(before);
    expect(existsSync(join(t.dir, "agents", p.result.agents[0]!.id, "work"))).toBe(false);
    appendFileSync(msgs, ""); // the unpacked folder is still whole: the same plan applies cleanly
    applyImport(t.dir, ws, plan(), new Date());
    expect(count()).not.toBe(before);
  });

  it("the routes: owner with two-step only; upload, preview, apply; five wrong passphrases then too_many_attempts; audit without names or the passphrase", { timeout: 90_000 }, async () => {
    const src = await bundle();
    const plain = await orcie(); // two-step not set up: no import route
    const up0 = await plain.call("POST", "/api/imports", readFileSync(src.file));
    expect([up0.status, ((await up0.json()) as { code?: string }).code]).toEqual([403, "2fa_setup_required"]);
    const t = await orcie(true);
    const upload = async () => { const r = await t.call("POST", "/api/imports", readFileSync(src.file)); expect(r.status).toBe(201); return ((await r.json()) as { id: string }).id; };
    const id = await upload();
    const pv = (i: string, passphrase: string) => t.call("POST", `/api/imports/${i}/preview`, { passphrase });
    expect((await t.call("POST", `/api/imports/${id}/apply`)).status).toBe(409); // not previewed
    const p = await pv(id, PASS);
    expect(p.status).toBe(200);
    const preview = (await p.json()) as { id: string; agents: Array<{ name: string }>; schedules: number };
    expect(preview).toMatchObject({ id, schedules: 3 });
    const a = await t.call("POST", `/api/imports/${id}/apply`);
    expect(a.status).toBe(200);
    const result = (await a.json()) as { agents: Array<{ id: string; name: string; dmId: string }>; messages: number };
    expect(result.agents.map((x) => x.name).sort()).toEqual(["Ada", "Bo"]);
    // dmId: each agent's DM here, the one it owns (the page links to it without reloading the agents).
    for (const x of result.agents as Array<{ id: string; dmId: string }>) expect(t.sql("SELECT dm_id FROM agents WHERE id = ?", x.id)[0]!["dm_id"]).toBe(x.dmId);
    const list = ((await (await t.call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; paused?: true }> }).agents;
    for (const x of result.agents) expect(list.find((l) => l.id === x.id)?.paused).toBe(true);
    expect((await t.call("POST", `/api/imports/${id}/apply`)).status).toBe(404); // gone once applied
    expect(readdirOrEmpty(join(t.dir, "imports"))).toEqual([]);
    // Wrong passphrases: the same code as a damaged file, five per upload in ten minutes, then too_many_attempts.
    const id2 = await upload();
    for (let i = 0; i < 5; i++) expect(((await (await pv(id2, `not the passphrase ${i}`)).json()) as { code: string }).code).toBe("wrong_passphrase_or_damaged");
    const sixth = await pv(id2, PASS);
    expect([sixth.status, ((await sixth.json()) as { code: string }).code]).toEqual([429, "too_many_attempts"]);
    expect((await t.call("DELETE", `/api/imports/${id2}`)).status).toBe(200);
    expect(readdirOrEmpty(join(t.dir, "imports"))).toEqual([]);
    const audit = ((await (await t.call("GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail: string }> }).entries.filter((e) => e.kind.startsWith("import."));
    expect(audit.map((e) => e.kind).sort()).toEqual(["import.applied", "import.previewed", ...Array(7).fill("import.refused")] /* apply before preview, five wrong, the sixth */.sort());
    const text = JSON.stringify(audit);
    for (const no of ["Ada", "Bo", "launch date", PASS]) expect(text).not.toContain(no);
    expect(audit.find((e) => e.kind === "import.applied")!.detail).toMatch(/^agents 2; messages \d+; paused 3; ids /);
  });

  it("apply needs the session that previewed, a folder unchanged since, and dies with the hour (mutations: skip the session check, the folder check)", { timeout: 60_000 }, async () => {
    const src = await bundle();
    const t = await orcie();
    let now = Date.now();
    const im = createImports({ dataDir: t.dir, workspaceId: WS(t), now: () => now });
    const host = { providerSignedIn: () => true, host: { cpus: 8, memoryMb: 16384 } };
    const up = async () => { const r = await im.receive(Readable.from([readFileSync(src.file)]) as unknown as IncomingMessage); if (!r.ok) throw new Error(r.code); return r.value.id; };
    const id = await up();
    expect((await im.preview(id, PASS, "session-a", host)).ok).toBe(true);
    expect(im.apply(id, "session-b", host)).toMatchObject({ ok: false, status: 403, code: "other_session" });
    // The decrypted folder changed after the preview: refused, and the upload is dropped.
    const x = join(t.dir, "imports", id, "x", "rows", "agents.jsonl");
    const original = readFileSync(x, "utf8");
    const changed = original.replace('"sudo_on":0', '"sudo_on":1');
    expect(changed).not.toEqual(original);
    // [Codex] This is a metadata change check. Two same-size writes can fall in the same filesystem clock tick.
    const stamp = statSync(x);
    writeFileSync(x, changed);
    utimesSync(x, stamp.atime, new Date(stamp.mtimeMs + 2000));
    expect(im.apply(id, "session-a", host)).toMatchObject({ ok: false, status: 409, code: "changed" });
    expect(im.apply(id, "session-a", host)).toMatchObject({ ok: false, code: "not_found" });
    // An hour after the upload it is gone, previewed or not.
    const id2 = await up();
    expect((await im.preview(id2, PASS, "session-a", host)).ok).toBe(true);
    now += IMPORT_KEEP_MS;
    expect(im.apply(id2, "session-a", host)).toMatchObject({ ok: false, code: "not_found" });
    expect(existsSync(join(t.dir, "imports", id2))).toBe(false);
    // Too large: refused while streaming, nothing kept.
    const big = await im.receive(Readable.from([Buffer.alloc(2048)]) as unknown as IncomingMessage, 1024);
    expect(big).toMatchObject({ ok: false, status: 413, code: "too_large" });
    expect(readdirOrEmpty(join(t.dir, "imports"))).toEqual([]);
  });
});
const readdirOrEmpty = (p: string) => (existsSync(p) ? readdirSync(p) : []);
