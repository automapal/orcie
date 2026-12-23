// #388: the owner's switch for the cloud address. Off for a new install, on for one that already had an active name, changed
// only from the home network. [automapal-orcie-be-2]
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const mk = () => { dir = mkdtempSync(join(tmpdir(), "orcie-388-")); return dir; };

describe("cloud_access store", () => {
  it("a new install is off, and a name claimed later does not turn it on at the next open", () => {
    const d = mk();
    let s = openSqliteCloud(d);
    expect(s.cloudAccess()).toBe(false);
    s.setNameState({ active: "ann" }); s.close();
    s = openSqliteCloud(d);
    expect(s.cloudAccess()).toBe(false);
    s.setCloudAccess(true); s.close();
    expect(openSqliteCloud(d).cloudAccess()).toBe(true);
  });
  it("an install that already had an active name migrates to on, once", () => {
    const d = mk();
    let s = openSqliteCloud(d);
    s.setNameState({ active: "ann" });
    (s as unknown as { close(): void }).close();
    // Simulate a database from before the switch: no migration marker, no setting.
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(join(d, "orcie.db"));
    db.exec("DELETE FROM cloud_state WHERE k IN ('cloud_access','cloud_access_migrated')"); db.close();
    s = openSqliteCloud(d);
    expect(s.cloudAccess()).toBe(true);
    s.setCloudAccess(false); s.close();
    expect(openSqliteCloud(d).cloudAccess()).toBe(false); // the owner's off is kept, not migrated again
  });
});

describe("PUT /api/cloud/access", () => {
  it("is off by default, shows in GET /api/cloud, and the owner turns it on and off", async () => {
    srv = await startServer({ port: 0, dataDir: mk(), testLogin: true });
    const o = await ownerSession(srv.url, dir, false);
    const h = { cookie: o.cookie, "x-csrf-token": o.csrf, "content-type": "application/json" };
    const view = async () => ((await (await fetch(`${srv!.url}/api/cloud`, { headers: { cookie: o.cookie } })).json()) as { cloudAccess: boolean }).cloudAccess;
    expect(await view()).toBe(false);
    const on = await fetch(`${srv.url}/api/cloud/access`, { method: "PUT", headers: h, body: '{"on":true}' });
    expect([on.status, await on.json()]).toEqual([200, { access: true }]);
    expect(await view()).toBe(true);
    expect((await fetch(`${srv.url}/api/cloud/access`, { method: "PUT", headers: h, body: '{"on":"yes"}' })).status).toBe(400);
    await fetch(`${srv.url}/api/cloud/access`, { method: "PUT", headers: h, body: '{"on":false}' });
    expect(await view()).toBe(false);
  });
});
