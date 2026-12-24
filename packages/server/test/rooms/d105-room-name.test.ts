// D105 "Your name in shared rooms" (lead, 2026-12-09): an owner-only setting, empty by default; a guest owner's post in a shared
// room carries it, or nothing (the host then shows "Owner"). Never the Google account's name. The end-to-end half is in c4-guest-turn.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { revealsEmail } from "../../src/domain/display-name.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const body = async (r: Response) => { const t = await r.text(); return [r.status, t ? JSON.parse(t) : t]; };
type Call = (method: string, path: string, body?: unknown) => Promise<Response>;
const as = (s: { cookie: string; csrf: string }): Call => (method, path, b) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(b === undefined ? {} : { body: JSON.stringify(b) }) });
const start = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); };
const boot = async () => { await start(); const s = await ownerSession(srv!.url, dir, true); return { call: as(s), s }; };

describe("D105 owner's name in shared rooms", () => {
  it("empty by default; set, read, cleared by a blank; kept across a restart; bad bodies and names refused; audited without the name", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d105n-"));
    const { call, s } = await boot();
    expect(await body(await call("GET", "/api/settings/room-name"))).toEqual([200, { name: null }]);
    expect(await body(await call("PUT", "/api/settings/room-name", { name: "  Dana Lee " }))).toEqual([200, { name: "Dana Lee" }]);
    expect(await body(await call("GET", "/api/settings/room-name"))).toEqual([200, { name: "Dana Lee" }]);
    for (const b of [{}, { name: 1 }, { name: null }, { name: "x", extra: 1 }, ["x"], "x"]) expect((await call("PUT", "/api/settings/room-name", b)).status).toBe(400);
    for (const name of ["a".repeat(61), "Dana\u200BLee", "Dana\nLee", "Dana\u202ELee"]) expect(await body(await call("PUT", "/api/settings/room-name", { name }))).toEqual([400, { error: "a name of up to 60 visible characters", code: "bad_name" }]);
    expect((await call("PUT", "/api/settings/room-name", { name: "a".repeat(60) })).status).toBe(200);
    expect((await call("PUT", "/api/settings/room-name", { name: "Dana Lee" })).status).toBe(200);
    await srv!.stop(); await start(); // the session is kept in the data folder
    expect(await body(await as(s)("GET", "/api/settings/room-name"))).toEqual([200, { name: "Dana Lee" }]);
    expect(await body(await call("PUT", "/api/settings/room-name", { name: "   " }))).toEqual([200, { name: null }]);
    expect(await body(await call("GET", "/api/settings/room-name"))).toEqual([200, { name: null }]);
    const audit = JSON.stringify(await (await call("GET", "/api/audit?kind=settings.room_name_set")).json()) + JSON.stringify(await (await call("GET", "/api/audit?kind=settings.room_name_cleared")).json());
    expect(audit).toContain("settings.room_name_set"); expect(audit).toContain("settings.room_name_cleared");
    expect(audit).not.toContain("Dana");
  });

  it("a member can neither read nor set it", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d105n-"));
    const { call } = await boot();
    expect((await call("PUT", "/api/settings/room-name", { name: "Dana Lee" })).status).toBe(200);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const cookie = (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { personId: string; csrfToken: string };
    expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [], agents: [] })).status).toBe(200);
    const m = as({ cookie, csrf: me.csrfToken });
    const g = await m("GET", "/api/settings/room-name"); const p = await m("PUT", "/api/settings/room-name", { name: "Mia" });
    expect([g.status, p.status]).toEqual([404, 404]);
    expect(await g.text()).not.toContain("Dana");
    expect(await body(await call("GET", "/api/settings/room-name"))).toEqual([200, { name: "Dana Lee" }]);
  });

  it("refuses an email address, or the owner's own address before the @, so the sign-in address never reaches another Orcie (QA on 845dbb2d)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d105n-"));
    const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, "owner-sub", "dana.lee+orcie@example.com");
    const { call } = await boot();
    const refused = [400, { error: "a name that is not an email address", code: "bad_name" }];
    for (const name of ["dana.lee@example.com", "someone@else.org", "x@y", "Dana\uFF20example.com", "dana.lee", "Dana Lee", "DANA_LEE", "dana-lee"]) expect([name, await body(await call("PUT", "/api/settings/room-name", { name }))]).toEqual([name, refused]);
    expect(await body(await call("GET", "/api/settings/room-name"))).toEqual([200, { name: null }]);
    expect(await body(await call("PUT", "/api/settings/room-name", { name: "Dana" }))).toEqual([200, { name: "Dana" }]);
  });

  it("revealsEmail: any @, or a local part of one of the given addresses (case, spaces, dots, dashes, underscores and +tags ignored)", () => {
    expect(revealsEmail("a@b", [])).toBe(true);
    expect(revealsEmail("Sam Guest", ["sam.guest@example.com"])).toBe(true);
    expect(revealsEmail("samguest", [undefined, "x@y.z", "Sam_Guest+work@example.com"])).toBe(true);
    expect(revealsEmail("Sam", ["sam.guest@example.com", undefined])).toBe(false);
    expect(revealsEmail("Sam Guest", [])).toBe(false);
  });
});
