// #3242/#3243: the cloud home lists the spaces an account owns and the ones it is a member of. An instance reports its
// members as the pairwise subs the cloud gave it (signed, full set each time); the cloud maps them back through the subs it
// recorded at exchange. Author: automapal-orcie-be-4.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { verifyKeyList } from "./public.js";
import { createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM, SIGN_MEMBERS } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { FLOW_COOKIE, instanceSub, SIGN_EXCHANGE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const DAY = 86_400;
const ORIGIN = "https://orcie.automapal.com";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const SECRET = "google-secret-never-shown";
let now = TEST_NOW;
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); now = TEST_NOW; });

async function boot() {
  const c = makeCloud();
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => now });
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin: ORIGIN, nowMs: () => now * 1000 });
  const subSecret = randomBytes(32);
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now * 1000 });
  const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret, publicOrigin: ORIGIN, nowMs: () => now * 1000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); names.close(); registry.close(); c.store.close(); });
  const k = macKey(c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
  const list = c.root.signList({ version: TEST_NOW * 100, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
  expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  if (!verifyKeyList(list, c.root.publicKey, TEST_NOW).ok) throw new Error("keys");
  return { dbPath: join(c.dir, "cloud.db"), base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, g, registry, names, subSecret };
}
type T = Awaited<ReturnType<typeof boot>>;
type Inst = { id: string; key: KeyObject };

/** A registered instance owned by `owner`, with an active name if one is given. */
function instance(t: T, owner: string, name?: string): Inst {
  const k = generateKeyPairSync("ed25519");
  const s = t.registry.start(rawX(k.publicKey), "test"); if (!s.ok) throw new Error("start");
  const a = t.registry.approve(s.requestId, owner); if (!a.ok) throw new Error("approve");
  const inst = { id: a.instanceId, key: k.privateKey };
  if (name) {
    const sg = (o: Record<string, unknown>) => { const raw = Buffer.from(JSON.stringify(o)); return { raw, sig: sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url") }; };
    const cl = sg({ instance_id: inst.id, name, nonce: randomBytes(16).toString("base64url"), iat: now });
    const r = t.names.claim(cl.raw, cl.sig);
    const p = sg({ instance_id: inst.id, request_id: r.body["request_id"], nonce: randomBytes(16).toString("base64url"), iat: now });
    expect(t.names.complete(r.body["request_id"] as string, p.raw, p.sig).status).toBe(200);
  }
  return inst;
}

const flowOf = (r: Response) => new RegExp(`${FLOW_COOKIE}=([^;]*)`).exec(r.headers.get("set-cookie") ?? "")?.[1];
const get = (t: T, path: string, cookie?: string) => fetch(`${t.base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });

/** Google account `sub` signs in to the instance through the cloud, and the instance exchanges the code. */
async function signInTo(t: T, inst: Inst, sub: string, o: { exchange?: boolean } = {}) {
  const q = new URLSearchParams({ instance: inst.id, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: "http://127.0.0.1:7821/api/auth/cloud/callback" });
  const start = await get(t, `/signin?${q}`);
  expect(start.status).toBe(302);
  const g = t.g.consent(start.headers.get("location")!, { sub });
  const back = await get(t, `/auth/google/callback?${new URLSearchParams(g)}`, `${FLOW_COOKIE}=${flowOf(start)}`);
  const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
  if (o.exchange === false) return instanceSub(t.subSecret, sub, inst.id);
  const raw = JSON.stringify({ instance_id: inst.id, iat: now, code, nonce: "n".repeat(32) });
  const sig = sign(null, Buffer.from(SIGN_EXCHANGE + raw), inst.key).toString("base64url");
  const r = await fetch(`${t.base}/api/v1/signin/exchange`, { method: "POST", headers: { "content-type": "application/json", "orcie-instance-signature": sig }, body: raw });
  expect(r.status).toBe(200);
  return instanceSub(t.subSecret, sub, inst.id);
}

/** Google account `sub` signs in on the cloud's own account page. */
async function account(t: T, sub: string) {
  const start = await get(t, "/account/signin");
  const code = t.g.consent(start.headers.get("location")!, { sub });
  const back = await get(t, `/auth/google/callback?${new URLSearchParams(code)}`, `${FLOW_COOKIE}=${flowOf(start)}`);
  expect(back.headers.get("location")).toBe("/account");
  const cookie = /(__Host-orcie-acct=[^;]*)/.exec(back.headers.get("set-cookie") ?? "")![1]!;
  const first = await (await get(t, "/api/account/instances", cookie)).json() as { csrf: string };
  const list = async () => {
    const r = await get(t, "/api/account/instances", cookie);
    expect(r.status).toBe(200);
    return (await r.json() as { instances: Array<Record<string, unknown>> }).instances;
  };
  const post = (path: string) => fetch(`${t.base}${path}`, { method: "POST", headers: { cookie, origin: ORIGIN, "x-orcie-csrf": first.csrf, "content-type": "application/json" }, body: "{}" });
  return { list, post };
}

/** The instance's signed member report over HTTP. */
function report(t: T, inst: Inst, subs: unknown, o: { iat?: number; nonce?: string; key?: KeyObject; label?: string; sig?: string | null; raw?: string } = {}) {
  const raw = o.raw ?? JSON.stringify({ instance_id: inst.id, subs, nonce: o.nonce ?? randomBytes(16).toString("base64url"), iat: o.iat ?? now });
  const sig = o.sig === undefined ? sign(null, Buffer.from((o.label ?? SIGN_MEMBERS) + raw), o.key ?? inst.key).toString("base64url") : o.sig;
  return fetch(`${t.base}/api/v1/instances/members`, { method: "POST", headers: { "content-type": "application/json", ...(sig === null ? {} : { "orcie-instance-signature": sig }) }, body: raw });
}
/** What is left in the two #3242 tables for an instance, read straight from the database. */
function rows(t: T, instanceId: string) {
  const db = new DatabaseSync(t.dbPath);
  try {
    const n = (tb: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${tb} WHERE instance_id = ?`).get(instanceId) as { n: number }).n;
    return { subs: n("instance_subs"), members: n("instance_members") };
  } finally { db.close(); }
}
const ids = (l: Array<Record<string, unknown>>) => l.map((x) => x["instance_id"]);

describe("#3242 member spaces on the cloud home", () => {
  it("a member the instance reports sees the space with role member and only instance_id, name, address, connected, role", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    t.registry.touch(space.id, "poll", "1.2.3");
    t.registry.touch(space.id, "tunnel");
    const sub = await signInTo(t, space, "mem");
    const r = await report(t, space, [sub]);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ members: 1 });
    const l = await (await account(t, "mem")).list();
    expect(l).toHaveLength(1);
    expect(Object.keys(l[0]!).sort()).toEqual(["address", "connected", "instance_id", "name", "role"]);
    expect(l[0]).toEqual({ instance_id: space.id, name: "alpha", address: expect.stringContaining("alpha."), connected: true, role: "member" });
    // The owner's own row is unchanged apart from the role.
    const o = await (await account(t, "owner")).list();
    expect(o).toEqual([expect.objectContaining({ instance_id: space.id, role: "owner", version: "1.2.3", last_seen: expect.any(String), linked_at: expect.any(String) })]);
  });

  it("owned spaces come first, an account that is both owner and member sees owner once", async () => {
    const t = await boot();
    const other = instance(t, "google:x", "other"); // the oldest, yet listed last
    now += 1;
    const mine = instance(t, "google:me", "mine");
    now += 1;
    const unnamed = instance(t, "google:me");
    await report(t, other, [await signInTo(t, other, "me")]);
    await report(t, mine, [await signInTo(t, mine, "me")]);
    const l = await (await account(t, "me")).list();
    expect(l.map((x) => [x["instance_id"], x["role"]])).toEqual([[mine.id, "owner"], [unnamed.id, "owner"], [other.id, "member"]]);
  });

  it("a member left out of the next report stops seeing the space; others stay", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a"), b = await signInTo(t, space, "b");
    expect((await report(t, space, [a, b])).status).toBe(200);
    const ma = await account(t, "a"), mb = await account(t, "b");
    expect(ids(await ma.list())).toEqual([space.id]);
    expect((await report(t, space, [b])).status).toBe(200);
    expect(await ma.list()).toEqual([]);
    expect(ids(await mb.list())).toEqual([space.id]);
    expect((await report(t, space, [])).status).toBe(200);
    expect(await mb.list()).toEqual([]);
  });

  it("a stranger never sees it: not for a sub issued for someone else, another instance's sub, or one never exchanged", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha"), elsewhere = instance(t, "google:owner2", "beta");
    const mine = await signInTo(t, space, "m");
    const theirs = await signInTo(t, elsewhere, "s"); // a real sub, but for another instance
    const unexchanged = await signInTo(t, space, "u", { exchange: false }); // the instance never took this sign-in
    const forged = instanceSub(t.subSecret, "s", space.id); // what the cloud would give s here, but never did
    const r = await report(t, space, [mine, theirs, unexchanged, forged, "A".repeat(43)]);
    expect(await r.json()).toEqual({ members: 1 });
    expect(await (await account(t, "s")).list()).toEqual([]);
    expect(await (await account(t, "u")).list()).toEqual([]);
    expect(await (await account(t, "nobody")).list()).toEqual([]);
    expect(ids(await (await account(t, "m")).list())).toEqual([space.id]);
  });

  it("an unsigned report, a bad signature, another label, a stale iat, a reused nonce or a malformed body changes nothing", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a");
    const ma = await account(t, "a");
    const other = generateKeyPairSync("ed25519").privateKey;
    expect((await report(t, space, [a], { sig: null })).status).toBe(404);
    expect((await report(t, space, [a], { key: other })).status).toBe(404);
    expect((await report(t, space, [a], { label: "orcie-d144-lan\n" })).status).toBe(404);
    expect((await report(t, space, [a], { iat: now - 600 })).status).toBe(400);
    expect((await report(t, space, [a], { iat: now + 600 })).status).toBe(400);
    expect(await ma.list()).toEqual([]);
    const nonce = randomBytes(16).toString("base64url");
    expect((await report(t, space, [a], { nonce })).status).toBe(200);
    expect(ids(await ma.list())).toEqual([space.id]);
    expect((await report(t, space, [], { nonce })).status).toBe(400); // a replay can't drop anyone either
    expect(ids(await ma.list())).toEqual([space.id]);
    for (const bad of ["x", [1], ["has space"], [""], Array.from({ length: 2001 }, (_, i) => `s${i}`)]) {
      expect((await report(t, space, bad)).status).toBe(400);
    }
    expect(ids(await ma.list())).toEqual([space.id]);
  });

  it("a member gets the same 404 as a stranger on release and unlink", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    await report(t, space, [await signInTo(t, space, "m")]);
    const m = await account(t, "m");
    for (const act of ["release", "unlink"]) {
      const r = await m.post(`/api/account/instances/${space.id}/${act}`);
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: "not_found" });
    }
    expect(t.names.activeName(space.id)).toBe("alpha");
  });

  it("unlink drops the space from every member's list, and a later validly signed report changes nothing", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a");
    await report(t, space, [a]);
    const ma = await account(t, "a");
    expect(ids(await ma.list())).toEqual([space.id]);
    expect(rows(t, space.id)).toEqual({ subs: 1, members: 1 });
    expect((await (await account(t, "owner")).post(`/api/account/instances/${space.id}/unlink`)).status).toBe(200);
    expect(await ma.list()).toEqual([]);
    expect(rows(t, space.id)).toEqual({ subs: 0, members: 0 });
    expect((await report(t, space, [a])).status).toBe(404);
    expect(await ma.list()).toEqual([]);
  });

  it("release drops the members too, and a later validly signed report changes nothing", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a");
    await report(t, space, [a]);
    const ma = await account(t, "a");
    expect((await (await account(t, "owner")).post(`/api/account/instances/${space.id}/release`)).status).toBe(200);
    expect(await ma.list()).toEqual([]);
    expect((await report(t, space, [a])).status).toBe(409);
    expect(await ma.list()).toEqual([]);
    // The recorded subs went with it: a report under a new name couldn't bring the old member back.
    expect(rows(t, space.id)).toEqual({ subs: 0, members: 0 });
    expect(t.registry.setMembers(space.id, [a])).toBe(0);
    expect(t.registry.listMember("google:a")).toEqual([]);
  });

  it("revoke drops the members", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a");
    await report(t, space, [a]);
    expect(rows(t, space.id)).toEqual({ subs: 1, members: 1 });
    t.registry.revoke(space.id);
    expect(await (await account(t, "a")).list()).toEqual([]);
    expect(rows(t, space.id)).toEqual({ subs: 0, members: 0 });
    expect(t.registry.listMember("google:a")).toEqual([]);
  });

  it("forgetting a deleted cloud account drops its instance_subs and instance_members rows", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha");
    const a = await signInTo(t, space, "a"), b = await signInTo(t, space, "b");
    await report(t, space, [a, b]);
    expect(t.registry.listMember("google:a").map((r) => r.instanceId)).toEqual([space.id]);
    t.registry.forgetAccount("google:a");
    expect(t.registry.listMember("google:a")).toEqual([]);
    expect(t.registry.listMember("google:b").map((r) => r.instanceId)).toEqual([space.id]);
    // Its sub is gone too: the instance reporting it again doesn't bring the account back.
    expect(await (await report(t, space, [a, b])).json()).toEqual({ members: 1 });
    expect(t.registry.listMember("google:a")).toEqual([]);
  });

  it("member reports are rate limited per instance", async () => {
    const t = await boot();
    const space = instance(t, "google:owner", "alpha"), other = instance(t, "google:owner", "beta");
    let last = 0;
    for (let i = 0; i < 40 && last !== 429; i++) last = (await report(t, space, [])).status;
    expect(last).toBe(429);
    expect((await report(t, other, [])).status).toBe(200);
    now += 3601;
    expect((await report(t, space, [])).status).toBe(200);
  });
});
