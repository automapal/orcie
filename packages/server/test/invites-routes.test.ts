// D78 part (c): the invite routes. Owner only, CSRF, never on the public listener; grants checked like approve.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownerSession } from "./browser-auth.js";
import { openSqliteInvites } from "../src/adapters/sqlite-invites.js";
import { openSqlitePeople, OWNER_ID } from "../src/adapters/sqlite-people.js";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";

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
  it("creates, lists and deletes an invite; the list never carries grants", async () => {
    const { call } = await owner();
    const made = await call("POST", "/api/invites", { email: "Ann@Example.com" });
    expect(made.status).toBe(201);
    const inv = (await made.json()) as any;
    expect(Object.keys(inv).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "status"]);
    expect(inv.email).toBe("ann@example.com");
    expect(Date.parse(inv.expiresAt) - Date.parse(inv.createdAt)).toBe(14 * 86_400_000);
    const list = (await (await call("GET", "/api/invites")).json()) as any;
    expect(list.invites).toHaveLength(1);
    expect(Object.keys(list.invites[0]).sort()).toEqual(["createdAt", "email", "expiresAt", "id", "status"]);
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
    expect((await call("POST", "/api/invites", { email: "a@x.org", role: "owner" })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", rooms: ["no-such-room"] })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", agents: ["no-such-agent"] })).status).toBe(400);
    expect((await call("POST", "/api/invites", { email: "a@x.org", canSend: "yes" })).status).toBe(400);
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
  });
  it("an owner without two-step can list but not create (403 2fa_required), and nothing is created", async () => {
    const { call } = await owner(false);
    const r = await call("POST", "/api/invites", { email: "a@x.org" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).code).toBe("2fa_required");
    expect(((await (await call("GET", "/api/invites")).json()) as any).invites).toHaveLength(0);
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
});
