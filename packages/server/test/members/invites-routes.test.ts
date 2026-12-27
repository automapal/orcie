// D78 part (c): the invite routes. Owner only, CSRF, never on the public listener; grants checked like approve.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteInvites } from "../../src/adapters/sqlite-invites.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-invr-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-invrk-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

async function owner(twoFactor = true) {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const { cookie, csrf } = await ownerSession(srv.url, dir, twoFactor);
  const call = (method: string, path: string, body?: unknown, withCsrf = true) => fetch(`${srv!.url}${path}`, {
    method, headers: { cookie, ...(withCsrf ? { "x-csrf-token": csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { call };
}

describe("invite routes (D78 part (c))", () => {
  it("creates, lists and deletes an invite; the list carries grants on open rows only", async () => {
    const { call } = await owner();
    const made = await call("POST", "/api/invites", { email: "Ann@Example.com" });
    expect(made.status).toBe(201);
    const inv = (await made.json()) as any;
    expect(Object.keys(inv).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "joinUrl", "status"]);
    expect(inv.email).toBe("ann@example.com");
    expect(Date.parse(inv.expiresAt) - Date.parse(inv.createdAt)).toBe(14 * 86_400_000);
    const list = (await (await call("GET", "/api/invites")).json()) as any;
    expect(list.invites).toHaveLength(1);
    expect(Object.keys(list.invites[0]).sort()).toEqual(["createdAt", "email", "expiresAt", "grants", "id", "status"]);
    expect(list.invites[0].grants).toEqual({ role: "viewer", canSend: false, rooms: [], agents: [] });
    expect((await call("DELETE", `/api/invites/${inv.id}`)).status).toBe(204);
    expect((await call("DELETE", `/api/invites/${inv.id}`)).status).toBe(404);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
  });
  it("refuses a second open invite for the same email with 409", async () => {
    const { call } = await owner();
    await call("POST", "/api/invites", { email: "a@x.org" });
    const again = await call("POST", "/api/invites", { email: "A@X.org" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as any).code).toBe("invite_exists");
  });
  it("checks the body: bad email, unknown keys, bad role, rooms and agents that don't exist", async () => {
    const { call } = await owner();
    for (const bad of [{ email: "nope" }, { email: "" }, {}, { email: "a@x.org", extra: 1 }, { email: "a b@x.org" }, { email: "<a>@x.org" }, { email: "a@x.org".padStart(300, "a") }]) {
      expect((await call("POST", "/api/invites", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call("POST", "/api/invites", { email: "a@x.org", role: "admin" })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", rooms: ["no-such-room"] })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", agents: ["no-such-agent"] })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", canSend: "yes" })).status).toBe(400);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
  });
  it("D94: an owner with no code set up creates an invite (no second-factor gate after sign-in)", async () => {
    const { call } = await owner(false);
    const r = await call("POST", "/api/invites", { email: "a@x.org" });
    expect(r.status).toBeLessThan(300);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(1);
  });
  it("revoking a used invite is 409 invite_used and the row stays", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "u@x.org" })).json()) as any;
    const st = openSqliteInvites(dir, "default"); // the Google callback is wired separately, so the sign-in is played through the store
    expect(st.consume("u@x.org", "sub-1", new Date())).toBeDefined();
    st.close();
    const r = await call("DELETE", `/api/invites/${inv.id}`);
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).code).toBe("invite_used");
    const list = ((await (await call("GET", "/api/invites")).json()) as any).invites;
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("used");
    expect(list[0]).not.toHaveProperty("grants");
    expect(((await (await call("GET", "/api/audit?kind=invite.deleted")).json()) as any).entries).toHaveLength(0);
  });
  it("refuses an invite for the owner's own email, in any case, with bad_email", async () => {
    const people = openSqlitePeople(dir, "default", new Date());
    people.setSub(OWNER_ID, "owner-sub", "boss@x.org");
    people.close();
    const { call } = await owner();
    for (const e of ["boss@x.org", "Boss@X.org"]) {
      const r = await call("POST", "/api/invites", { email: e });
      expect(r.status, e).toBe(400);
      expect(((await r.json()) as any).code).toBe("bad_email");
    }
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
  });
  it("GET lists the grants of open invites for the owner only: no session is 401, an approved member is refused and sees none", async () => {
    const { call } = await owner();
    const made = await call("POST", "/api/invites", { email: "g@x.org", role: "member", canSend: true, rooms: [], agents: [] });
    expect(made.status).toBe(201);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites[0].grants).toEqual({ role: "member", canSend: true, rooms: [], agents: [] });
    expect((await fetch(`${srv!.url}/api/invites`)).status).toBe(401);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const lr = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const mia = (lr.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: mia } })).json()) as { personId: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [], agents: [] })).status).toBe(200);
    const asMember = await fetch(`${srv!.url}/api/invites`, { headers: { cookie: mia } });
    expect(asMember.status).toBeGreaterThanOrEqual(401);
    expect(asMember.status).toBeLessThanOrEqual(404);
    expect(await asMember.text()).not.toContain("g@x.org");
  });
  it("needs the CSRF token and a session; nothing is created without them", async () => {
    const { call } = await owner();
    expect((await call("POST", "/api/invites", { email: "a@x.org" }, false)).status).toBe(403);
    const anon = await fetch(`${srv!.url}/api/invites`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@x.org" }) });
    expect([401, 403]).toContain(anon.status);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
  });
  it("audits create and delete without the grants' contents or the email", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "secret.person@x.org" })).json()) as any;
    await call("DELETE", `/api/invites/${inv.id}`);
    const entries = ((await (await call("GET", "/api/audit?kind=invite.created")).json()) as any).entries as Array<{ detail: string }>;
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain("secret.person");
    expect(((await (await call("GET", "/api/audit?kind=invite.deleted")).json()) as any).entries).toHaveLength(1);
  });
  it("PUT replaces an open invite's grants whole; consume applies them; email, id and expiry stay", async () => {
    const { call } = await owner();
    const room = (await (await call("POST", "/api/rooms", { title: "R" })).json()) as any;
    const inv = (await (await call("POST", "/api/invites", { email: "ed@x.org", role: "member", canSend: true, rooms: room.id ? [room.id] : [] })).json()) as any;
    const r = await call("PUT", `/api/invites/${inv.id}`, { role: "viewer" });
    expect(r.status).toBe(200);
    const body = (await r.json()) as any;
    expect(body).toMatchObject({ id: inv.id, email: "ed@x.org", status: "open", expiresAt: inv.expiresAt });
    expect(Object.keys(body).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "status"]);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites[0].grants).toEqual({ role: "viewer", canSend: false, rooms: [], agents: [] });
    const st = openSqliteInvites(dir, "default");
    expect(st.consume("ed@x.org", "sub-1", new Date())).toEqual({ role: "viewer", canSend: false, rooms: [], agents: [] }); // replaced, not merged
    st.close();
  });
  it("PUT on a used invite is 409 invite_not_open, an unknown id 404, and the grants stay", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "u@x.org" })).json()) as any;
    const st = openSqliteInvites(dir, "default");
    expect(st.consume("u@x.org", "sub-1", new Date())).toBeDefined();
    st.close();
    const r = await call("PUT", `/api/invites/${inv.id}`, { role: "member", canSend: true });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).code).toBe("invite_not_open");
    expect((await call("PUT", "/api/invites/no-such-id", { role: "viewer" })).status).toBe(404);
    const list = ((await (await call("GET", "/api/invites")).json()) as any).invites;
    expect(list[0].status).toBe("used");
  });
  it("PUT on a revoked invite is 404 (the row is gone) and on an expired one 409", async () => {
    const { call } = await owner();
    const gone = (await (await call("POST", "/api/invites", { email: "g@x.org" })).json()) as any;
    await call("DELETE", `/api/invites/${gone.id}`);
    expect((await call("PUT", `/api/invites/${gone.id}`, { role: "viewer" })).status).toBe(404);
    const old = (await (await call("POST", "/api/invites", { email: "o@x.org" })).json()) as any;
    const db = new DatabaseSync(join(dir, "orcie.db")); // the session would lapse before 14 days do, so the expiry is set in the row
    db.prepare("UPDATE invites SET expires_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), old.id);
    db.close();
    const r = await call("PUT", `/api/invites/${old.id}`, { role: "viewer" });
    expect([r.status, ((await r.json()) as any).code]).toEqual([409, "invite_not_open"]);
  });
  it("PUT checks the grants like create: bad role, unknown keys (email included), missing rooms and agents, bad canSend", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "b@x.org" })).json()) as any;
    for (const bad of [{ role: "admin" }, { email: "c@x.org" }, { extra: 1 }, { rooms: ["no-such-room"] }, { agents: ["no-such-agent"] }, { canSend: "yes" }, [], "x"]) {
      const r = await call("PUT", `/api/invites/${inv.id}`, bad);
      expect([JSON.stringify(bad), r.status, ((await r.json()) as any).code]).toEqual([JSON.stringify(bad), 400, "bad_grants"]);
    }
  });
  it("PUT needs the CSRF token and a session", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "c@x.org" })).json()) as any;
    expect((await call("PUT", `/api/invites/${inv.id}`, { role: "member" }, false)).status).toBe(403);
    const anon = await fetch(`${srv!.url}/api/invites/${inv.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "member" }) });
    expect([401, 403]).toContain(anon.status);
  });
  it("audits an edit with the invite id and no email or grants' contents", async () => {
    const { call } = await owner();
    const inv = (await (await call("POST", "/api/invites", { email: "secret.person@x.org" })).json()) as any;
    await call("PUT", `/api/invites/${inv.id}`, { role: "member" });
    const entries = ((await (await call("GET", "/api/audit?kind=invite.edited")).json()) as any).entries as Array<{ detail: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.detail).toContain(inv.id);
    expect(JSON.stringify(entries)).not.toContain("secret.person");
  });
});
