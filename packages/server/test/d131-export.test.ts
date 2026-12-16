// D131 slice 2: export of a set of agents over HTTP (design `docs/design/d131-export-import.md` rules 1-3, § What a bundle
// carries, § Tests "Export"). Author: automapal-backend-dev.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { readBundle } from "../src/domain/bundle-format.js";
import { unpack } from "../src/domain/bundle-archive.js";
import { ownerSession } from "./browser-auth.js";

const PASS = "a long export passphrase 42";
let dir = "", keyDir = "", out = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir, out]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = out = ""; });

type S = { cookie: string; csrf: string };
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d131e-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d131k-")); out = mkdtempSync(join(tmpdir(), "orcie-d131o-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  // Rule 1: before two-step sign-in is set up and passed, the owner's own session has no export route (local address too).
  const plain = await ownerSession(srv.url, dir, false);
  const unenrolled = await Promise.all([["POST", "/api/exports", { scope: { kind: "agents", agentIds: ["x"] }, passphrase: PASS }], ["GET", "/api/exports/x"], ["GET", "/api/exports/x/file"], ["DELETE", "/api/exports/x"]]
    .map(async ([m, p, b]) => { const r = await fetch(`${srv!.url}${p as string}`, { method: m as string, headers: { "content-type": "application/json", cookie: plain.cookie, "x-csrf-token": plain.csrf }, ...(b ? { body: JSON.stringify(b) } : {}) }); return [r.status, ((await r.json()) as { code?: string }).code]; }));
  const owner = await ownerSession(srv.url, dir, true);
  const call = (s: S | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = async (name: string) => { const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201); return (await r.json()) as { id: string; dmId: string }; };
  const ready = async (id: string) => {
    for (let i = 0; i < 200; i++) { const v = (await (await call(owner, "GET", `/api/exports/${id}`)).json()) as { state: string }; if (v.state !== "running") return v; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error("export never finished");
  };
  return { owner, call, agent, ready, unenrolled };
}
async function* once(b: Buffer) { yield b; }
const tableJson = (d: string) => { const db = new DatabaseSync(join(d, "orcie.db"), { readOnly: true }); try { return ["agents", "messages", "conversations", "agent_notes"].map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all())).join("|"); } finally { db.close(); } };
const treeHash = (root: string): string => { const h = createHash("sha256"); const go = (r: string) => { for (const n of readdirSync(r).sort()) { const p = join(r, n); const st = lstatSync(p, { throwIfNoEntry: false }); h.update(p); if (st?.isDirectory()) go(p); else if (st?.isFile()) h.update(readFileSync(p)); } }; go(root); return h.digest("hex"); };

describe("D131 slice 2: POST /api/exports", () => {
  it("exports the chosen agents (rows, their DM with its messages, their /data without links) into a bundle only the passphrase opens; the source is unchanged; the passphrase is written nowhere", { timeout: 60_000 }, async () => {
    const { owner, call, agent, ready } = await boot();
    const ada = await agent("Ada"), bo = await agent("Bo"), cy = await agent("Cy");
    expect((await call(owner, "POST", `/api/conversations/${ada.dmId}/messages`, { text: "remember the launch date", clientMessageId: "m1" })).status).toBeLessThan(300);
    await srv!.idle();
    const data = join(dir, "agents", ada.id);
    mkdirSync(join(data, "work"), { recursive: true });
    writeFileSync(join(data, "work", "my notes.txt"), "draft one");
    symlinkSync("/etc", join(data, "etc-link"));
    const before = tableJson(dir), beforeData = treeHash(data);
    const r = await call(owner, "POST", "/api/exports", { scope: { kind: "agents", agentIds: [ada.id, bo.id] }, passphrase: PASS });
    expect(r.status).toBe(202);
    const v0 = (await r.json()) as { id: string; state: string; agents: number };
    expect(v0).toMatchObject({ state: "running", agents: 2 });
    const v = (await ready(v0.id)) as { state: string; bytes: number; sha256: string; expiresAt: string };
    expect(v.state).toBe("ready");
    const f = await call(owner, "GET", `/api/exports/${v0.id}/file`);
    expect(f.status).toBe(200);
    expect(f.headers.get("content-disposition")).toMatch(/attachment/);
    expect(f.headers.get("cache-control")).toBe("private, no-store");
    const file = Buffer.from(await f.arrayBuffer());
    expect(file.length).toBe(v.bytes);
    expect(createHash("sha256").update(file).digest("hex")).toBe(v.sha256);
    // The source: rows and /data byte-identical; nothing in the data folder (db, WAL, audit, temp) holds the passphrase.
    expect(tableJson(dir)).toBe(before);
    expect(treeHash(data)).toBe(beforeData);
    const leaks: string[] = [];
    const scan = (r: string) => { for (const n of readdirSync(r)) { const p = join(r, n); const st = lstatSync(p, { throwIfNoEntry: false }); if (st?.isDirectory()) scan(p); else if (st?.isFile() && readFileSync(p).includes(Buffer.from(PASS))) leaks.push(p); } };
    scan(dir);
    expect(leaks).toEqual([]);
    const audit = ((await (await call(owner, "GET", "/api/audit?kind=export.created")).json()) as { entries: Array<{ detail: string }> }).entries;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toBe(`agents 2; browser no; vault no; sha256 ${v.sha256}`);
    // The bundle: open, unpack, read.
    const b = await readBundle(PASS, once(file));
    expect(b.header).toMatchObject({ scope: "agents", includes: { browser: false, vault: false } });
    await unpack(b.plain, out, { maxTotal: 1 << 30 });
    const rows = (t: string) => readFileSync(join(out, "rows", `${t}.jsonl`), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows("agents").map((a) => a["name"]).sort()).toEqual(["Ada", "Bo"]); // not Cy
    expect(rows("agents").every((a) => !("workspace_id" in a))).toBe(true);
    expect(rows("conversations").map((c) => c["id"]).sort()).toEqual([ada.dmId, bo.dmId].sort());
    expect(rows("messages").some((m) => m["text"] === "remember the launch date" && m["conversation_id"] === ada.dmId)).toBe(true);
    expect(rows("messages").every((m) => m["conversation_id"] !== cy.dmId)).toBe(true);
    expect(readFileSync(join(out, "agents", ada.id, "work", "my notes.txt"), "utf8")).toBe("draft one");
    expect(existsSync(join(out, "agents", ada.id, "etc-link"))).toBe(false);
    expect(JSON.parse(readFileSync(join(out, "rows", "manifest-counts.json"), "utf8"))).toMatchObject({ agents: 2, skippedLinks: 1, dataFiles: 1 });
    expect(await readBundle("not the passphrase at all", once(file)).then(async (x) => { for await (const _ of x.plain) void _; return "ok"; }).catch((e: { code?: string }) => e.code)).toBe("wrong_passphrase_or_damaged");
    // Delete removes the file; it's gone from the list and the download.
    expect((await call(owner, "DELETE", `/api/exports/${v0.id}`)).status).toBe(200);
    expect((await call(owner, "GET", `/api/exports/${v0.id}/file`)).status).toBe(404);
    expect(readdirSync(join(dir, "exports"))).toEqual([]);
  });

  it("refuses: no session, a bad or short passphrase, other scopes and includes (not yet), unknown or laid-off agents, extra fields and before two-step; one export at a time (mutations: drop the include check, the two-step check, the 409)", async () => {
    const { owner, call, agent, ready, unenrolled } = await boot();
    expect(unenrolled).toEqual(Array(4).fill([403, "2fa_setup_required"]));
    const ada = await agent("Ada");
    const post = async (s: S | undefined, b: unknown) => { const r = await call(s, "POST", "/api/exports", b); return [r.status, ((await r.json().catch(() => ({}))) as { error?: string }).error]; };
    const ok = { scope: { kind: "agents", agentIds: [ada.id] }, passphrase: PASS };
    expect((await post(undefined, ok))[0]).toBe(401);
    expect(await post(owner, { ...ok, passphrase: "short" })).toEqual([400, "bad_passphrase"]);
    expect(await post(owner, { ...ok, passphrase: undefined })).toEqual([400, "bad_passphrase"]);
    expect(await post(owner, { ...ok, scope: { kind: "team", rootAgentId: ada.id } })).toEqual([400, "scope_not_supported_yet"]);
    expect(await post(owner, { ...ok, scope: { kind: "workspace" } })).toEqual([400, "scope_not_supported_yet"]);
    expect(await post(owner, { ...ok, vault: true })).toEqual([400, "include_not_supported_yet"]);
    expect(await post(owner, { ...ok, browser: true })).toEqual([400, "include_not_supported_yet"]);
    expect(await post(owner, { ...ok, scope: { kind: "agents", agentIds: [] } })).toEqual([400, "bad_scope"]);
    expect(await post(owner, { ...ok, scope: { kind: "agents", agentIds: [ada.id, ada.id] } })).toEqual([400, "bad_scope"]);
    expect(await post(owner, { ...ok, extra: 1 })).toEqual([400, "bad_body"]);
    // One export at a time; a running one can't be deleted (the key derivation alone keeps the first one running here).
    const first = (await (await call(owner, "POST", "/api/exports", ok)).json()) as { id: string };
    expect(await post(owner, ok)).toEqual([409, "export_running"]);
    expect((await call(owner, "DELETE", `/api/exports/${first.id}`)).status).toBe(409);
    expect((await ready(first.id)).state).toBe("ready");
    expect((await call(owner, "DELETE", `/api/exports/${first.id}`)).status).toBe(200);
    const audit = ((await (await call(owner, "GET", "/api/audit?kind=export.refused")).json()) as { entries: unknown[] }).entries;
    expect(audit).toHaveLength(4);
    expect((await post(owner, { ...ok, scope: { kind: "agents", agentIds: ["nobody"] } }))[0]).toBe(404);
    expect((await call(owner, "POST", `/api/agents/${ada.id}/layoff`, { confirm: "Ada" })).status).toBeLessThan(300);
    expect((await post(owner, ok))[0]).toBe(404);
    expect((await call(owner, "GET", "/api/exports/nope")).status).toBe(404);
  });
});
