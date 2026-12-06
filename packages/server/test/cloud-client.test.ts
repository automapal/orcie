// C0 (D40): the instance's cloud client and store: key list fetched only from the cloud and taken only with the root's
// signature, no rollback (also across a restart), the code exchange signed with the instance key, single-use assertions that
// survive a restart, and google offered only while a live key is held.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn } from "../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../src/adapters/sqlite-cloud.js";
import { createTestCloud } from "../src/adapters/test-cloud.js";

const T0 = 1_800_000_000;
const NONCE = "n".repeat(32);
let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-cloud-"));
  let now = T0;
  const cloud = createTestCloud(() => now);
  const inst = generateKeyPairSync("ed25519");
  let list = cloud.keyList();
  let next: { status?: number; body?: string; throws?: boolean } | undefined;
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  let assertionFor: (() => string) | undefined;
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method!, headers: init.headers as Record<string, string>, ...(typeof init.body === "string" ? { body: init.body } : {}) });
    if (next?.throws) throw new Error("offline");
    if (url.endsWith("/api/v1/keys")) return new Response(next?.body ?? list.token, { status: next?.status ?? 200 });
    if (url.endsWith("/api/v1/signin/exchange")) return next?.status ? new Response("", { status: next.status }) : Response.json({ assertion: assertionFor!() });
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  const open = () => {
    const store = openSqliteCloud(dir);
    const client = createCloudSignIn({ store, root: cloud.rootPublic, instanceKey: inst.privateKey, nowS: () => now, nowMs: () => now * 1000, fetch: fetchFn, base: "https://cloud.test" });
    return { store, client };
  };
  return { cloud, inst, calls, open, at: (s: number) => { now = s; }, setList: (l: typeof list) => { list = l; }, answer: (a: typeof next) => { next = a; }, assert: (f: () => string) => { assertionFor = f; } };
}

describe("the key list", () => {
  it("google is offered only once registered and holding a root-checked list with a live key", async () => {
    const w = world();
    const { store, client } = w.open();
    expect(client.available()).toBe(false);
    await client.refreshKeys();
    expect(w.calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET https://cloud.test/api/v1/keys"]);
    expect(client.available()).toBe(false); // not registered
    store.setRegistration({ instanceId: "inst_1", registeredAt: "2026-12-06T00:00:00Z" });
    expect(client.available()).toBe(true);
    w.at(T0 + 7 * 24 * 3600); // every key expired and the cloud couldn't be reached
    expect(client.available()).toBe(false);
    store.close();
  });
  it("refuses a list the root didn't sign and keeps the old one", async () => {
    const w = world();
    const { store, client } = w.open();
    await client.refreshKeys();
    const good = store.keyList();
    const other = createTestCloud(() => T0);
    w.setList(other.keyList({ version: 99 }));
    w.at(T0 + 301); await client.refreshKeys();
    expect(store.keyList()).toEqual(good);
    store.close();
  });
  it("no rollback: an older version is refused, also after a restart", async () => {
    const w = world();
    const first = w.cloud.keyList(); const second = w.cloud.keyList();
    let o = w.open();
    w.setList(second); await o.client.refreshKeys();
    expect(o.store.keyList()?.version).toBe(second.version);
    o.store.close();
    o = w.open(); // restart
    w.setList(first); w.at(T0 + 301); await o.client.refreshKeys();
    expect(o.store.keyList()?.version).toBe(second.version);
    expect(() => o.store.setKeyList(first)).toThrow(/older/);
    o.store.close();
  });
  it("at most one fetch in 5 minutes; a failure or redirect changes nothing", async () => {
    const w = world();
    const { store, client } = w.open();
    await Promise.all([client.refreshKeys(), client.refreshKeys()]);
    await client.refreshKeys();
    expect(w.calls).toHaveLength(1);
    w.at(T0 + 301); w.answer({ status: 302 }); await client.refreshKeys();
    w.at(T0 + 602); w.answer({ throws: true }); await client.refreshKeys();
    expect(w.calls).toHaveLength(3);
    expect(store.keyList()?.version).toBe(1);
    expect(w.calls.every((c) => c.url.startsWith("https://cloud.test/"))).toBe(true);
    store.close();
  });
});

describe("the code exchange", () => {
  it("sends the code signed with the instance key and accepts the assertion once, also after a restart", async () => {
    const w = world();
    let o = w.open();
    o.store.setRegistration({ instanceId: "inst_1", registeredAt: "x" });
    await o.client.refreshKeys();
    const token = w.cloud.assertion({ instanceId: "inst_1", purpose: "signin", nonce: NONCE, sub: "s1", email: "a@b.co" });
    w.assert(() => token);
    const r = await o.client.exchange({ code: "c0de", purpose: "signin", nonce: NONCE });
    expect(r).toMatchObject({ ok: true, value: { sub: "s1", email: "a@b.co" } });
    const ex = w.calls.find((c) => c.url.endsWith("/exchange"))!;
    expect(JSON.parse(ex.body!)).toEqual({ instance_id: "inst_1", code: "c0de", iat: T0 });
    expect(verify(null, Buffer.from(ex.body!), w.inst.publicKey, Buffer.from(ex.headers["orcie-instance-signature"]!, "base64url"))).toBe(true);
    o.store.close();
    o = w.open();
    expect(await o.client.exchange({ code: "c0de", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "replay" });
    o.store.close();
  });
  it("an unknown kid fetches the list again once; a link assertion never signs in", async () => {
    const w = world();
    const { store, client } = w.open();
    store.setRegistration({ instanceId: "inst_1", registeredAt: "x" });
    await client.refreshKeys();
    const kid = w.cloud.addKey();
    w.setList(w.cloud.keyList());
    w.assert(() => w.cloud.assertion({ instanceId: "inst_1", purpose: "signin", nonce: NONCE, sub: "s1", email: "a@b.co", kid }));
    w.at(T0 + 301);
    expect((await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).ok).toBe(true);
    w.assert(() => w.cloud.assertion({ instanceId: "inst_1", purpose: "link", nonce: NONCE, sub: "s1", email: "a@b.co" }));
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "purpose" });
    store.close();
  });
  it("the cloud down is cloud_unreachable; a refusal or junk is exchange_refused; unregistered never calls out", async () => {
    const w = world();
    const { store, client } = w.open();
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "not_registered" });
    expect(w.calls).toHaveLength(0);
    store.setRegistration({ instanceId: "inst_1", registeredAt: "x" });
    w.answer({ throws: true });
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "cloud_unreachable" });
    w.answer({ status: 503 });
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "cloud_unreachable" });
    w.answer({ status: 400 });
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "exchange_refused" });
    w.answer(undefined); w.assert(() => 42 as unknown as string);
    expect(await client.exchange({ code: "c", purpose: "signin", nonce: NONCE })).toEqual({ ok: false, reason: "exchange_refused" });
    store.close();
  });
});
