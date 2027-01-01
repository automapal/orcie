// #201 audit (Q54, "D84/D86 device-code phishing: show the approver's account on /link") [automapal-orcie-fe-3]: one test per
// criterion, against main as it is. A plain `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on
// the line above it. The instance's half of GAPS 163 (D84 step 3): after a link the owner's Orcie says, once and in full, which
// account it was linked to, until the owner dismisses it. The cloud's approve screen is packages/cloud/test/d201-audit.test.ts;
// the page is apps/web/test/app/d201-audit.test.tsx.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d201-")); nowMs = Date.now(); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const dev = async (what: "start" | "poll" | "confirm", body: unknown = {}) => {
  const r = await fetch(`${srv!.url}/api/cloud/device/${what}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
};
async function login(as: Record<string, string>) {
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const session = async () => (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as Record<string, any>;
  const csrf = ((await session())["csrfToken"] ?? "") as string;
  const seen = () => fetch(`${srv!.url}/api/cloud/link-notice/seen`, { method: "POST", headers: { cookie, "x-csrf-token": csrf } });
  const unlink = () => fetch(`${srv!.url}/api/cloud`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } });
  return { session, seen, unlink };
}
async function boot() {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
  return { owner: await login({ as: "owner" }), names: srv.testCloudNames! };
}
async function link(w: Awaited<ReturnType<typeof boot>>, email: string) {
  await dev("start", { name: "alice" });
  nowMs += 2500; await dev("poll");
  w.names.approveConnect({ sub: "111222333", email });
  nowMs += 2500; await dev("poll");
  expect((await dev("confirm")).json).toMatchObject({ state: "done" });
}

describe("#201 audit: the linked account's notice", () => {
  it("#201: a link puts the approving account, in full, in the owner's session with the one-time notice", async () => {
    const w = await boot();
    await link(w, "ann.smith@example.com");
    expect((await w.owner.session())["cloud"]).toMatchObject({ linked: true, account: "ann.smith@example.com", linkNotice: true });
  });

  it("#201: dismissing clears the notice only (the account stays); a disconnect and the next link set it again", async () => {
    const w = await boot();
    await link(w, "ann.smith@example.com");
    expect((await w.owner.seen()).status).toBe(200);
    expect((await w.owner.session())["cloud"]).toMatchObject({ account: "ann.smith@example.com" });
    expect((await w.owner.session())["cloud"]["linkNotice"]).toBeUndefined();
    expect((await w.owner.unlink()).status).toBe(200);
    await link(w, "ann.smith@example.com");
    expect((await w.owner.session())["cloud"]["linkNotice"]).toBe(true);
  });

  it("#201: someone else who is signed in sees no account and no notice, and can't dismiss the owner's", async () => {
    const w = await boot();
    await link(w, "ann.smith@example.com");
    const other = await login({ as: "person", email: "sam@example.com" });
    const s = await other.session();
    expect(JSON.stringify(s)).not.toContain("ann.smith@example.com");
    expect(s["cloud"]?.["linkNotice"]).toBeUndefined();
    expect((await other.seen()).status).toBeGreaterThanOrEqual(401);
    expect((await w.owner.session())["cloud"]["linkNotice"]).toBe(true);
  });
});

describe("#201 audit: the tests", () => {
  it("#201: a test keeps the notice over a restart, needs CSRF to dismiss, and clears it on disconnect", () => {
    const src = readFileSync(resolve(__dirname, "d84-link-notice.test.ts"), "utf8");
    expect(src).toContain("expect((await w.seen(false)).status).toBe(403)");
    expect(src).toContain("w = await boot();");
    expect(src).toContain("a disconnect clears it");
  });
});
