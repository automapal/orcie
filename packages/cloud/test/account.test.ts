// #387: the signed-in account page's cloud API: list / release / unlink, account-scoped. Author: automapal-orcie-be-4.
import { createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { FLOW_COOKIE } from "../src/web.js";
import { ACCOUNT_CSP, ACCOUNT_SCRIPT, ACCOUNT_SCRIPT_HASH } from "../src/account-page.js";
import { makeFakeGoogle } from "./fake-google.js";
import { makeCloud, rawX } from "./helpers.js";

const CLIENT_ID = "client-123.apps.googleusercontent.com", SECRET = "google-secret-never-shown", ORIGIN = "https://orcie.automapal.com";
const START = Date.UTC(2026, 11, 16, 12, 0, 0);
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

type Inst = { id: string; priv: KeyObject };
async function boot() {
  const c = makeCloud(); let now = START;
  const db = join(c.dir, "cloud.db");
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => Math.floor(now / 1000) });
  const registry = new Registry({ dbPath: db, nowMs: () => now });
  const names = new Names({ dbPath: db, registry, origin: ORIGIN, nowMs: () => now });
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now });
  const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret: randomBytes(32), publicOrigin: ORIGIN, nowMs: () => now });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
  const enroll = (owner: string, name?: string): Inst => {
    const k = generateKeyPairSync("ed25519"), s = registry.start(rawX(k.publicKey), "t"); if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, owner); if (!a.ok) throw new Error("approve");
    const i = { id: a.instanceId, priv: k.privateKey };
    if (name) {
      const sg = (o: Record<string, unknown>) => { const raw = Buffer.from(JSON.stringify(o)); return { raw, sig: sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url") }; };
      const cl = sg({ instance_id: i.id, name, nonce: randomBytes(16).toString("base64url"), iat: Math.floor(now / 1000) });
      const r = names.claim(cl.raw, cl.sig);
      const p = sg({ instance_id: i.id, request_id: r.body["request_id"], nonce: randomBytes(16).toString("base64url"), iat: Math.floor(now / 1000) });
      expect(names.complete(r.body["request_id"] as string, p.raw, p.sig).status).toBe(200);
    }
    return i;
  };
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, cookie?: string) => fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  const post = (path: string, cookie?: string, o: { origin?: string | null; csrf?: string } = {}) => fetch(`${base}${path}`, {
    method: "POST", redirect: "manual",
    headers: { ...(cookie ? { cookie } : {}), ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }), ...(o.csrf ? { "x-orcie-csrf": o.csrf } : {}), "content-type": "application/json" }, body: "{}",
  });
  const signIn = async (sub: string) => {
    const start = await get("/account/signin");
    expect(start.status).toBe(302);
    const flow = /__Host-orcie-flow=([^;]*)/.exec(start.headers.get("set-cookie") ?? "")?.[1];
    const code = g.consent(start.headers.get("location")!, { sub });
    const back = await get(`/auth/google/callback?${new URLSearchParams(code)}`, `${FLOW_COOKIE}=${flow}`);
    expect(back.headers.get("location")).toBe("/account");
    const cookie = /(__Host-orcie-acct=[^;]*)/.exec(back.headers.get("set-cookie") ?? "")![1]!;
    const list = await get("/api/account/instances", cookie);
    const j = await list.json() as { csrf: string; instances: Array<Record<string, unknown>> };
    return { cookie, csrf: j.csrf, list: j.instances };
  };
  return { get, post, signIn, enroll, registry, names, advance: (ms: number) => { now += ms; } };
}

describe("#387 account API", () => {
  it("lists only this account's instances with name, address, connected, last seen and version", async () => {
    const t = await boot();
    const a = t.enroll("google:1", "alpha"), b = t.enroll("google:1"), other = t.enroll("google:2", "beta");
    t.registry.touch(a.id, "poll", "1.2.3");
    t.registry.touch(a.id, "tunnel");
    t.registry.touch(other.id, "poll", "9.9.9");
    const me = await t.signIn("1");
    expect(me.list.map((x) => x["instance_id"]).sort()).toEqual([a.id, b.id].sort());
    const ra = me.list.find((x) => x["instance_id"] === a.id)!;
    expect(ra).toMatchObject({ name: "alpha", connected: true, version: "1.2.3", last_seen: new Date(START).toISOString().replace(/\.\d+Z$/, ".000Z") });
    expect(String(ra["address"])).toContain("alpha.");
    expect(me.list.find((x) => x["instance_id"] === b.id)).toMatchObject({ name: null, connected: false, last_seen: null, version: null });
    t.advance(16 * 60_000);
    const later = await (await t.get("/api/account/instances", me.cookie)).json() as { instances: Array<Record<string, unknown>> };
    expect(later.instances.find((x) => x["instance_id"] === a.id)).toMatchObject({ connected: false });
  });

  it("refuses without a session, with a forged cookie, and after expiry", async () => {
    const t = await boot(); const a = t.enroll("google:1", "alpha");
    expect((await t.get("/api/account/instances")).status).toBe(401);
    expect((await t.get("/api/account/instances", `__Host-orcie-acct=${Math.floor(START / 1000) + 600}.${Buffer.from("google:1").toString("base64url")}..${"A".repeat(43)}`)).status).toBe(401);
    const me = await t.signIn("1");
    expect((await t.post(`/api/account/instances/${a.id}/release`, undefined)).status).toBe(401);
    t.advance(31 * 60_000);
    expect((await t.get("/api/account/instances", me.cookie)).status).toBe(401);
  });

  it("POST needs the same Origin and the CSRF token", async () => {
    const t = await boot(); const a = t.enroll("google:1", "alpha");
    const me = await t.signIn("1"); const url = `/api/account/instances/${a.id}/release`;
    expect((await t.post(url, me.cookie, { csrf: me.csrf, origin: "https://evil.example" })).status).toBe(403);
    expect((await t.post(url, me.cookie, { csrf: me.csrf, origin: null })).status).toBe(403);
    expect((await t.post(url, me.cookie, {})).status).toBe(403);
    expect((await t.post(url, me.cookie, { csrf: "x".repeat(43) })).status).toBe(403);
    expect(t.names.activeName(a.id)).toBe("alpha");
    expect((await t.post(url, me.cookie, { csrf: me.csrf })).status).toBe(200);
  });

  it("another account cannot release or unlink; it gets the same 404 as for a missing id", async () => {
    const t = await boot(); const a = t.enroll("google:1", "alpha");
    const evil = await t.signIn("2");
    for (const act of ["release", "unlink"]) {
      expect((await t.post(`/api/account/instances/${a.id}/${act}`, evil.cookie, { csrf: evil.csrf })).status).toBe(404);
      expect((await t.post(`/api/account/instances/nosuchid/${act}`, evil.cookie, { csrf: evil.csrf })).status).toBe(404);
    }
    expect(t.names.activeName(a.id)).toBe("alpha");
    expect(t.registry.listOwned("google:1")).toHaveLength(1);
    expect((await (await t.get("/api/account/instances", evil.cookie)).json() as { instances: unknown[] }).instances).toEqual([]);
  });

  it("release frees the name but keeps the instance; the owner holds it, a stranger can't take it", async () => {
    const t = await boot(); const a = t.enroll("google:1", "alpha"); const me = await t.signIn("1");
    expect((await t.post(`/api/account/instances/${a.id}/release`, me.cookie, { csrf: me.csrf })).status).toBe(200);
    expect(t.names.activeName(a.id)).toBeUndefined();
    expect(t.registry.listOwned("google:1")).toHaveLength(1);
    expect((await t.post(`/api/account/instances/${a.id}/release`, me.cookie, { csrf: me.csrf })).status).toBe(409);
    const own = rawX(createPublicKey(a.priv)), stranger = rawX(generateKeyPairSync("ed25519").publicKey);
    expect(t.names.freeFor("alpha", stranger, "google:2")).toBe(false);
    expect(t.names.freeFor("alpha", stranger, "google:1")).toBe(false);
    expect(t.names.freeFor("alpha", own, "google:1")).toBe(true);
    expect(t.names.freeFor("alpha", own, "google:2")).toBe(false);
  });

  it("unlink removes the instance from the account and frees its name for the same account only", async () => {
    const t = await boot(); const a = t.enroll("google:1", "alpha"); const me = await t.signIn("1");
    const r = await t.post(`/api/account/instances/${a.id}/unlink`, me.cookie, { csrf: me.csrf });
    expect(r.status).toBe(200); expect(await r.json()).toMatchObject({ unlinked: true, released: "alpha" });
    expect(t.registry.listOwned("google:1")).toEqual([]);
    expect(t.names.activeName(a.id)).toBeUndefined();
    const own = rawX(createPublicKey(a.priv)), stranger = rawX(generateKeyPairSync("ed25519").publicKey);
    expect(t.names.freeFor("alpha", stranger, "google:2")).toBe(false);
    expect(t.names.freeFor("alpha", stranger, "google:1")).toBe(false);
    expect(t.names.freeFor("alpha", own, "google:1")).toBe(true);
    expect(t.names.freeFor("alpha", own, "google:2")).toBe(false);
    expect((await t.post(`/api/account/instances/${a.id}/unlink`, me.cookie, { csrf: me.csrf })).status).toBe(404);
  });

  it("sign-out clears the cookie", async () => {
    const t = await boot(); const me = await t.signIn("1");
    const r = await t.post("/api/account/signout", me.cookie, { csrf: me.csrf });
    expect(r.status).toBe(200); expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("#387 account page", () => {
  it("sends a signed-out browser to sign-in and serves the shell, pinned by hash, to a signed-in one", async () => {
    const t = await boot();
    const out = await t.get("/account");
    expect(out.status).toBe(302); expect(out.headers.get("location")).toBe("/account/signin");
    const me = await t.signIn("1");
    const r = await t.get("/account", me.cookie), html = await r.text();
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toBe(ACCOUNT_CSP);
    expect(ACCOUNT_CSP).toContain(`script-src '${ACCOUNT_SCRIPT_HASH}'`);
    expect(ACCOUNT_CSP).toContain("connect-src 'self'");
    expect(html).toContain(`<script>${ACCOUNT_SCRIPT}</script>`);
    expect(html).toContain("<h1 id=\"t\">Your Orcies</h1>");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("the script never writes API text as HTML", () => {
    expect(ACCOUNT_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(ACCOUNT_SCRIPT).toContain('startsWith("https://")');
  });
  it("is in Chinese for a Chinese browser", async () => {
    const t = await boot(); const me = await t.signIn("1");
    const r = await fetch(`${(await t.get("/account", me.cookie)).url}`, { headers: { cookie: me.cookie, "accept-language": "zh-CN" } });
    expect(await r.text()).toContain('lang="zh-CN"');
  });
});

describe("#387 registry.touch", () => {
  it("ignores unknown ids and bad versions, keeps the old version on an empty one", async () => {
    const t = await boot(); const a = t.enroll("google:1");
    t.registry.touch("ghost", "poll", "1.0.0");
    t.registry.touch(a.id, "poll", "<script>");
    expect(t.registry.listOwned("google:1")[0]).toMatchObject({ version: "", tunnelSeen: null });
    t.advance(61_000);
    t.registry.touch(a.id, "poll", "2.3.4");
    t.advance(61_000);
    t.registry.touch(a.id, "poll");
    expect(t.registry.listOwned("google:1")[0]!.version).toBe("2.3.4");
  });
});
