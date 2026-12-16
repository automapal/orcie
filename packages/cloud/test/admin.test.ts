// D135 slice 3: /admin, the owner's growth page, behind one Google `sub`. Author: automapal-backend-dev-2.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Activity } from "../src/activity.js";
import { createGoogleClient } from "../src/google.js";
import { Names } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { FLOW_COOKIE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { makeCloud, rawX } from "./helpers.js";

const CLIENT_ID = "client-123.apps.googleusercontent.com", SECRET = "google-secret-never-shown", ORIGIN = "https://orcie.automapal.com";
const ADMIN_SUB = "112233445566778899";
const START = Date.UTC(2026, 11, 16, 12, 0, 0);
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

async function boot(adminSub: string | null = ADMIN_SUB, nInstances = 6) {
  const c = makeCloud(); let now = START;
  const db = join(c.dir, "cloud.db");
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => Math.floor(now / 1000) });
  const registry = new Registry({ dbPath: db, nowMs: () => now });
  const names = new Names({ dbPath: db, registry, origin: ORIGIN, nowMs: () => now });
  const activity = new Activity({ dbPath: db, nowMs: () => now });
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now });
  const { server } = createCloudServer({ store: c.store, registry, names, activity, google, subSecret: randomBytes(32), publicOrigin: ORIGIN, nowMs: () => now, ...(adminSub ? { adminSub } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); activity.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
  const ids: string[] = [];
  for (let i = 0; i < nInstances; i++) {
    const k = generateKeyPairSync("ed25519"), s = registry.start(rawX(k.publicKey), "t"); if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, `google:${1000 + i}`); if (!a.ok) throw new Error("approve");
    ids.push(a.instanceId);
  }
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, cookie?: string) => fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  /** The whole sign-in as a Google account with this `sub`: returns the admin cookie if one was set. */
  const signIn = async (sub: string) => {
    const start = await get("/admin/signin");
    expect(start.status).toBe(302);
    const flow = /__Host-orcie-flow=([^;]*)/.exec(start.headers.get("set-cookie") ?? "")?.[1];
    const code = g.consent(start.headers.get("location")!, { sub });
    const back = await get(`/auth/google/callback?${new URLSearchParams(code)}`, `${FLOW_COOKIE}=${flow}`);
    const admin = /(__Host-orcie-admin=[^;]*)/.exec(back.headers.get("set-cookie") ?? "")?.[1];
    return { back, admin };
  };
  return { base, get, signIn, activity, ids, advance: (ms: number) => { now += ms; } };
}

describe("D135 /admin", () => {
  it("without ORCIE_CLOUD_ADMIN_SUB there is no such page: 404 on all three paths", async () => {
    const t = await boot(null);
    for (const p of ["/admin", "/admin/signin", "/admin/data.json"]) expect((await t.get(p)).status).toBe(404);
  });
  it("a stranger (no cookie, a forged cookie, another Google account) gets the bare 404", async () => {
    const t = await boot();
    expect((await t.get("/admin")).status).toBe(404);
    expect((await t.get("/admin/data.json")).status).toBe(404);
    expect((await t.get("/admin", `__Host-orcie-admin=${Math.floor(START / 1000) + 600}.${"A".repeat(43)}`)).status).toBe(404);
    const other = await t.signIn("999999999");
    expect(other.back.status).toBe(404);
    expect(other.admin).toBeUndefined();
  });
  it("the configured sub gets a 30-minute session: the page and the json, no store, no index; then it expires", async () => {
    const t = await boot();
    const ok = await t.signIn(ADMIN_SUB);
    expect(ok.back.status).toBe(302); expect(ok.back.headers.get("location")).toBe("/admin");
    expect(ok.back.headers.get("set-cookie")).toMatch(/__Host-orcie-admin=.*HttpOnly.*Secure|__Host-orcie-admin=.*Secure.*HttpOnly/);
    const page = await t.get("/admin", ok.admin);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store"); expect(page.headers.get("x-robots-tag")).toBe("noindex");
    expect(await page.text()).toContain("Growth");
    expect((await t.get("/admin/data.json", ok.admin)).status).toBe(200);
    t.advance(31 * 60_000);
    expect((await t.get("/admin", ok.admin)).status).toBe(404);
  });
  it("the data holds counts only: no instance id, owner, name or address; counts under 5 are null", async () => {
    const t = await boot(ADMIN_SUB, 6);
    t.activity.note(t.ids[0]!, "poll", { version: "0.1.94", os: "darwin" });
    const ok = await t.signIn(ADMIN_SUB);
    const text = await (await t.get("/admin/data.json", ok.admin)).text();
    for (const id of t.ids) expect(text).not.toContain(id);
    expect(text).not.toMatch(/google:|instance|@|owner/i);
    const d = JSON.parse(text) as { linked: number | null; days: Array<{ newLinks: number | null }> };
    expect(d.linked).toBe(6);
    expect(d.days.at(-1)!.newLinks).toBe(6);
    const small = await boot(ADMIN_SUB, 3);
    const s2 = await small.signIn(ADMIN_SUB);
    expect(((await (await small.get("/admin/data.json", s2.admin)).json()) as { linked: number | null }).linked).toBeNull();
    expect(await (await small.get("/admin", s2.admin)).text()).toContain("&lt;5");
  });
  it("only GET: a POST, PUT or DELETE to any admin path gets 404 even with a valid session", async () => {
    const t = await boot();
    const ok = await t.signIn(ADMIN_SUB);
    for (const p of ["/admin", "/admin/data.json", "/admin/signin"]) for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await fetch(`${t.base}${p}`, { method, headers: { cookie: ok.admin! }, redirect: "manual" })).status).toBe(404);
    }
    expect((await t.get("/admin", ok.admin)).status).toBe(200); // the session itself is untouched
  });
});
