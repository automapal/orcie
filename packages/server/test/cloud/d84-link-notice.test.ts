// D84 step 3 (GAPS 163) [automapal-orcie-be]: once a link finishes, the owner's own Orcie says which account it was linked to, in
// full, once: GET /api/session's cloud.linkNotice stays set (a restart too) until the owner dismisses it, and the next link sets it again.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d84n-")); nowMs = Date.now(); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const dev = async (what: "start" | "poll" | "confirm", body: unknown = {}) => {
  const r = await fetch(`${srv!.url}/api/cloud/device/${what}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
};
async function boot() {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const session = async () => (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as Record<string, any>;
  const csrf = (await session())["csrfToken"] as string;
  const seen = (withCsrf = true) => fetch(`${srv!.url}/api/cloud/link-notice/seen`, { method: "POST", headers: { cookie, ...(withCsrf ? { "x-csrf-token": csrf } : {}) } });
  const unlink = () => fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } });
  return { session, seen, unlink, names: srv.testCloudNames! };
}
async function link(w: Awaited<ReturnType<typeof boot>>) {
  await dev("start", { name: "alice" });
  nowMs += 2500; await dev("poll");
  w.names.approveConnect({ sub: "111222333", email: "owner@example.com" });
  nowMs += 2500; await dev("poll");
  expect((await dev("confirm")).json).toMatchObject({ state: "done" });
}

describe("D84 step 3: the one-time notice of the linked account", () => {
  it("is off before any link, set by a link with the full account, kept over a restart, and gone once the owner dismisses it", async () => {
    let w = await boot();
    expect((await w.session())["cloud"]["linkNotice"]).toBeUndefined();
    await link(w);
    expect((await w.session())["cloud"]).toMatchObject({ linked: true, account: "owner@example.com", linkNotice: true });
    await srv!.stop(); srv = undefined;
    w = await boot();
    expect((await w.session())["cloud"]).toMatchObject({ account: "owner@example.com", linkNotice: true });
    expect((await w.seen(false)).status).toBe(403); // an owner route: CSRF first
    expect((await w.session())["cloud"]["linkNotice"]).toBe(true);
    expect((await w.seen()).status).toBe(200);
    expect((await w.session())["cloud"]["linkNotice"]).toBeUndefined();
    expect((await w.session())["cloud"]["account"]).toBe("owner@example.com"); // the account itself stays (Settings masks it)
  });

  it("a disconnect clears it", async () => {
    const w = await boot();
    await link(w);
    expect((await w.unlink()).status).toBe(200);
    expect(openSqliteCloud(dir).linkNotice()).toBe(false);
  });

  it("the store: off by default, on and off again", () => {
    const s = openSqliteCloud(dir);
    expect(s.linkNotice()).toBe(false);
    s.setLinkNotice(true); expect(s.linkNotice()).toBe(true);
    s.setLinkNotice(false); expect(s.linkNotice()).toBe(false);
    s.close();
  });
});
