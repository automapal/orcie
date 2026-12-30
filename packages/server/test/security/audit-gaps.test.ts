// Audit viewer gaps (GAPS "Security", Author: automapal-backend-dev): (1) a refused write to the vault leaves a `vault.refused`
// row: method, route, status, short code and who; never the body, a secret or the wording; (2) an approved member gets the same
// 404 as an unknown route on every route that isn't theirs, walked over the whole route table.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let keyDir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });
type S = { cookie: string; csrf: string };
const SECRET = "Sup3r-Secret-Value-1234";

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-audit-gaps-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  const owner = await ownerSession(srv.url, dir, false);
  const call = (s: S, method: string, path: string, body?: unknown, csrf = true) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const member = async (email: string, approve = true): Promise<S & { id: string }> => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
    const id = ((await (await call(owner, "GET", "/api/people")).json()) as { people: Array<{ id: string; email: string }> }).people.find((p) => p.email === email)!.id;
    if (approve) expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    return { cookie, csrf, id };
  };
  const refusedRows = async () => (((await (await call(owner, "GET", "/api/audit?kind=vault.refused")).json()) as { entries: Array<{ kind: string; detail: string }> }).entries).map((e) => e.detail);
  return { owner, call, member, refusedRows };
}

describe("vault.refused", () => {
  it("every refused vault write leaves one row naming the route, status, code and who; a write that goes through leaves none", async () => {
    const { owner, call, member, refusedRows } = await boot();
    const ok = await call(owner, "POST", "/api/vault", { service: "mail", account: "a", secret: SECRET, url: "https://mail.example/" });
    expect(ok.status).toBe(201);
    const vid = ((await ok.json()) as { id: string }).id;
    expect(await refusedRows()).toEqual([]);
    // The owner's own refusals: a bad body, an unknown entry, a grant to nobody that exists, a missing CSRF token.
    expect((await call(owner, "POST", "/api/vault", { account: "a", secret: SECRET })).status).toBe(400);
    expect((await call(owner, "PATCH", "/api/vault/v_unknown1234", { account: "b" })).status).toBe(404);
    expect((await call(owner, "PUT", `/api/vault/${vid}/grants`, { agentIds: ["nobody"] })).status).toBe(400);
    expect((await call(owner, "DELETE", `/api/vault/${vid}`, undefined, false)).status).toBe(403);
    // A member's write: the same 404 as anywhere else, and recorded.
    const m = await member("mia@example.test");
    expect((await call(m, "POST", "/api/vault", { service: "x", account: "a", secret: SECRET })).status).toBe(404);
    expect((await call(m, "DELETE", `/api/vault/${vid}`)).status).toBe(404);
    // QA on 236d32b7: a signed-out request and a pending person's leave no row, so nobody outside can fill the log in a loop.
    for (let i = 0; i < 5; i++) expect((await fetch(`${srv!.url}/api/vault`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await call({ cookie: "orcie_sid=forged", csrf: "x" }, "DELETE", `/api/vault/${vid}`)).status).toBe(401);
    const pending = await member("newcomer@example.test", false);
    expect((await call(pending, "POST", "/api/vault", { service: "x", account: "a", secret: SECRET })).status).toBe(403);
    // QA on d93ff86f: a disabled person is not recorded as a member either, whatever their request gets back.
    const gone = await member("gone@example.test");
    expect((await call(owner, "PATCH", `/api/people/${gone.id}`, { state: "disabled" })).status).toBe(200);
    const goneStatus = (await call(gone, "POST", "/api/vault", { service: "x", account: "a", secret: SECRET })).status;
    expect(goneStatus).toBe(401); // server.ts sessionOf: a disabled person has no session at all, so the hook never sees one
    // A read is not a write: nothing recorded for it.
    expect((await call(m, "GET", "/api/vault")).status).toBe(404);
    const rows = (await refusedRows()).reverse(); // oldest first
    expect(rows).toEqual([
      "POST /api/vault: 400 bad_request (owner)",
      "PATCH /api/vault/:id v_unknown1234: 404 not_found (owner)",
      "PUT /api/vault/:id/grants " + vid + ": 400 bad_request (owner)",
      "DELETE /api/vault/:id " + vid + ": 403 csrf (owner)",
      `POST /api/vault: 404 not_found (member ${m.id})`,
      `DELETE /api/vault/:id ${vid}: 404 not_found (member ${m.id})`,
    ]);
    expect(rows.some((r) => r.includes(gone.id))).toBe(false);
    for (const r of rows) { expect(r).not.toContain(SECRET); expect(r).not.toContain("mail"); }
    // The entry is untouched by all of that.
    expect((await call(owner, "GET", "/api/vault")).status).toBe(200);
  });
});

describe("members on routes that aren't theirs", () => {
  // The routes an approved member may call (server.ts, L2.3 and GAPS 149); everything else in the table must look like nothing.
  const MEMBER_OK = new Set(["GET /api/org", "GET /api/events", "GET /api/conversations", "GET /api/conversations/:id", "GET /api/conversations/:id/messages", "GET /api/conversations/:id/threads/:seq", "GET /api/search", "GET /api/files/:id", "POST /api/conversations/:id/messages", "POST /api/rooms/:id/agents", "PATCH /api/org/agents/:id", "POST /api/org/agents",
    // #1669 [automapal-orcie-be]: a person's own to-do queue and its actions (d1669 §3; handlers in slice 2).
    "GET /api/todos", "POST /api/todos/:id/complete", "POST /api/todos/:id/rework", "POST /api/todos/:id/reject",
    // #1659 slices 2-3 [automapal-orcie-be-4]: a sharer writes an agent's shares, a member lists what is shared with them, and a
    // room admin adds people and agents (d1659 §5.1, §6); their own refusals are tested in test/members/d1659-s*.test.ts.
    "PUT /api/agents/:id/sharing", "GET /api/agents/shared-with-me", "POST /api/rooms/:id/members"]);
  const OPEN = new Set(["public", "health", "session"]);

  it("every other route in the table answers exactly like an unknown route: 404 {error: not_found}", async () => {
    const { call, member } = await boot();
    const m = await member("pat@example.test");
    const unknown = await call(m, "GET", "/api/no-such-route");
    const want = [unknown.status, await unknown.text()];
    expect(want).toEqual([404, JSON.stringify({ error: "not_found" })]);
    const walked: string[] = []; const differ: string[] = [];
    for (const r of M1_ROUTES) {
      const key = `${r.method} ${r.pattern}`;
      if (OPEN.has(r.access) || MEMBER_OK.has(key)) continue;
      const path = r.pattern.replace(/:seq\b/g, "1").replace(/:[A-Za-z]+/g, "x_probe1234");
      const res = await call(m, r.method, path, r.method === "GET" || r.method === "DELETE" ? undefined : {});
      const got = [res.status, await res.text()];
      walked.push(key);
      if (JSON.stringify(got) !== JSON.stringify(want)) differ.push(`${key} -> ${got.join(" ")}`);
    }
    expect(differ).toEqual([]);
    expect(walked.length).toBeGreaterThan(100); // the whole table, not a handful
    for (const k of ["GET /api/audit", "GET /api/vault", "POST /api/vault", "GET /api/people", "PATCH /api/rooms/:id", "GET /api/version"]) expect(walked).toContain(k);
  });
});
