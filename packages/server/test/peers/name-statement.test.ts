import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { createInProcessCloud, createTestCloud, newInProcessCloudKeep } from "../../src/adapters/test-cloud.js";
import { createNameStatement, nameHeldBy } from "../../src/adapters/name-statement.js";

const T = 1_800_000_000;
function setup(over: { keyBytes?: number; tamperName?: string; list?: "none" | "stale"; status?: number } = {}) {
  const tc = createTestCloud(() => T);
  const key = randomBytes(over.keyBytes ?? 32).toString("base64url");
  const list = tc.keyList({ version: 1 });
  let held: { token: string } | undefined = over.list === "none" ? undefined : over.list === "stale" ? { token: tc.keyList({ version: 1, keys: [{ kid: "old", x: key, exp: T + 1000 }] }).token } : { token: list.token };
  let refreshed = 0, fetched: string[] = [];
  const f = (async (url: string) => {
    fetched.push(url);
    const name = over.tamperName ?? /names\/([^/]+)\/statement/.exec(url)![1]!;
    return new Response(over.status === 404 ? "" : tc.statement({ name, instanceId: "inst-b", publicKey: key }), { status: over.status ?? 200 });
  }) as unknown as typeof fetch;
  const get = createNameStatement({ base: "http://127.0.0.1:9/", fetch: f, root: tc.rootPublic, keyList: () => held, refreshKeys: async () => { refreshed++; held = { token: list.token }; }, nowS: () => T });
  return { get, key, refreshed: () => refreshed, fetched: () => fetched };
}

describe("2b nameHeldBy with a real, checked name statement", () => {
  const T2 = 1_800_000_000;
  const lookup = (key: string) => {
    const tc = createTestCloud(() => T2);
    const list = tc.keyList({ version: 1 });
    // the cloud's instance id ("inst_..") is not derived from the key, so it can never equal a pinned peer's key-derived hex
    const f = (async (url: string) => new Response(tc.statement({ name: /names\/([^/]+)\/statement/.exec(url)![1]!, instanceId: "inst_4f5b0c", publicKey: key }), { status: 200 })) as unknown as typeof fetch;
    return createNameStatement({ base: "http://127.0.0.1:9/", fetch: f, root: tc.rootPublic, keyList: () => ({ token: list.token }), refreshKeys: async () => undefined, nowS: () => T2 });
  };
  it("holds when the statement's key is the pinned key, whatever the instance ids look like", async () => {
    const key = randomBytes(32);
    expect(await nameHeldBy(lookup(key.toString("base64url")), "beta", key)).toBe(true);
  });
  it("does not hold when the name now belongs to another key, or has no statement", async () => {
    expect(await nameHeldBy(lookup(randomBytes(32).toString("base64url")), "beta", randomBytes(32))).toBe(false);
    expect(await nameHeldBy(async () => undefined, "beta", randomBytes(32))).toBe(false);
  });
});

describe("D98 name statement check", () => {
  it("returns the checked name, instance id and 32-byte key", async () => {
    const s = setup();
    const r = await s.get("beta");
    expect(r?.name).toBe("beta"); expect(r?.instanceId).toBe("inst-b"); expect(Buffer.from(r!.publicKey).toString("base64url")).toBe(s.key);
    expect(s.fetched()).toEqual(["http://127.0.0.1:9/api/v1/names/beta/statement"]);
  });
  it.each([31, 33])("a %i-byte key in the statement is refused", async (n) => { expect(await setup({ keyBytes: n }).get("beta")).toBeUndefined(); });
  it("a statement for another name is refused", async () => { expect(await setup({ tamperName: "mallory" }).get("beta")).toBeUndefined(); });
  it("an unknown name (404) is undefined", async () => { expect(await setup({ status: 404 }).get("beta")).toBeUndefined(); });
  it("no key list held: refreshes once and then accepts", async () => { const s = setup({ list: "none" }); expect((await s.get("beta"))?.name).toBe("beta"); expect(s.refreshed()).toBe(1); });
  it("no key list and the refresh fails or leaves none: cloud_unreachable, never an unknown name", async () => {
    const tc = createTestCloud(() => T);
    const tok = tc.statement({ name: "beta", instanceId: "inst-b", publicKey: randomBytes(32).toString("base64url") });
    const f = (async () => new Response(tok, { status: 200 })) as unknown as typeof fetch;
    const mk = (refresh: () => Promise<void>) => createNameStatement({ base: "http://x", fetch: f, root: tc.rootPublic, keyList: () => undefined, refreshKeys: refresh, nowS: () => T });
    await expect(mk(async () => { throw new Error("down"); })("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    await expect(mk(async () => undefined)("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    // a list is held but no key in it signed this statement, and the refresh fails: still the cloud's trouble
    const stale = createNameStatement({ base: "http://x", fetch: f, root: tc.rootPublic, keyList: () => ({ token: tc.keyList({ version: 1, keys: [{ kid: "old", x: randomBytes(32).toString("base64url"), exp: T + 1000 }] }).token }), refreshKeys: async () => { throw new Error("down"); }, nowS: () => T });
    await expect(stale("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
  });
  it("a stale list with no key that signed it: refreshes once", async () => { const s = setup({ list: "stale" }); expect((await s.get("beta"))?.name).toBe("beta"); expect(s.refreshed()).toBe(1); });
  it("a list that is not signed by the root is never used", async () => {
    const tc2 = createTestCloud(() => T);
    const s = setup();
    const other = createNameStatement({ base: "http://x", fetch: (async () => new Response("a.b.c")) as unknown as typeof fetch, root: tc2.rootPublic, keyList: () => ({ token: "not-a-list" }), refreshKeys: async () => {}, nowS: () => T });
    await expect(other("beta")).rejects.toMatchObject({ code: "cloud_unreachable" }); void s; // no usable list: nothing is accepted, and it is not reported as an unknown name
  });
  it("a name that is not a plain label never reaches the network", async () => {
    const s = setup();
    for (const n of ["../x", "a/b", "", "a".repeat(65), "a b"]) expect(await s.get(n)).toBeUndefined();
    expect(s.fetched()).toEqual([]);
  });
  it("429, 5xx and a refused connection are all cloud_unreachable (rate_limited is only the daily invite cap); only 404 is an unknown name", async () => {
    await expect(setup({ status: 429 }).get("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    await expect(setup({ status: 500 }).get("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    await expect(setup({ status: 503 }).get("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    expect(await setup({ status: 404 }).get("beta")).toBeUndefined();
  });
  it("a request that runs past its time limit (the injected signal aborts) is cloud_unreachable, with no real timer", async () => {
    const tc = createTestCloud(() => T);
    const ac = new AbortController();
    let given: AbortSignal | undefined;
    const hung = ((_u: string, init: { signal: AbortSignal }) => new Promise((_, rej) => { given = init.signal; init.signal.addEventListener("abort", () => rej(new Error("aborted"))); })) as unknown as typeof fetch;
    const get = createNameStatement({ base: "http://x", fetch: hung, root: tc.rootPublic, keyList: () => ({ token: tc.keyList({ version: 1 }).token }), refreshKeys: async () => {}, nowS: () => T, signal: () => ac.signal });
    const p = get("beta"); ac.abort();
    await expect(p).rejects.toMatchObject({ code: "cloud_unreachable" });
    expect(given).toBe(ac.signal); // the injected signal is the one the request ran under
  });
  it("a dead connection is cloud_unreachable, not an unknown name", async () => {
    const tc = createTestCloud(() => T);
    const get = createNameStatement({ base: "http://x", fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch, root: tc.rootPublic, keyList: () => ({ token: tc.keyList({ version: 1 }).token }), refreshKeys: async () => {}, nowS: () => T });
    await expect(get("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
  });
});

// [automapal-orcie-be-2] C4 §9 test 2: every refusal the spec lists, through the real fetch-and-check path. Each returns undefined
// (the statement is not accepted) after the one key-list refresh; none throws as if the cloud were down.
describe("C4 test 2 name statement refusals", () => {
  const pk = () => randomBytes(32).toString("base64url");
  const mk = (tc: ReturnType<typeof createTestCloud>, body: string, list: { token: string }, now = T) => {
    let refreshed = 0;
    const get = createNameStatement({ base: "http://x", fetch: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch, root: tc.rootPublic,
      keyList: () => list, refreshKeys: async () => { refreshed++; }, nowS: () => now });
    return { get, refreshed: () => refreshed };
  };
  it("an expired statement is refused", async () => {
    const tc = createTestCloud(() => T);
    const s = mk(tc, tc.statement({ name: "beta", instanceId: "inst-b", publicKey: pk(), over: { iat: T - 7200, exp: T - 3600 } }), tc.keyList({ version: 1 }));
    expect(await s.get("beta")).toBeUndefined(); expect(s.refreshed()).toBe(1);
  });
  it("the same statement read after it expired is refused, though it was accepted while live", async () => {
    const tc = createTestCloud(() => T);
    const tok = tc.statement({ name: "beta", instanceId: "inst-b", publicKey: pk() }), list = tc.keyList({ version: 1 });
    expect((await mk(tc, tok, list, T + 60).get("beta"))?.name).toBe("beta");
    expect(await mk(tc, tok, list, T + 3600 + 3600).get("beta")).toBeUndefined();
  });
  it("a statement living longer than 1 hour, or past its signing key, is refused", async () => {
    const tc = createTestCloud(() => T);
    expect(await mk(tc, tc.statement({ name: "beta", instanceId: "inst-b", publicKey: pk(), over: { exp: T + 3601 } }), tc.keyList({ version: 1 })).get("beta")).toBeUndefined();
    // the signing key is listed for 10 minutes; a 1-hour statement outlives it
    expect(await mk(tc, tc.statement({ name: "beta", instanceId: "inst-b", publicKey: pk() }), tc.keyList({ version: 1, lifeS: 600 })).get("beta")).toBeUndefined();
  });
  it("a statement signed by a key in no current list is refused, even after a refresh", async () => {
    const tc = createTestCloud(() => T);
    const list = tc.keyList({ version: 1 }); // listed before the second key existed
    const kid = tc.addKey();
    const s = mk(tc, tc.statement({ name: "beta", instanceId: "inst-b", publicKey: pk(), kid }), list);
    expect(await s.get("beta")).toBeUndefined(); expect(s.refreshed()).toBe(1);
  });
  it("a statement of another type, or a bare key with no statement, is refused", async () => {
    const tc = createTestCloud(() => T);
    const list = tc.keyList({ version: 1 }), key = pk();
    expect(await mk(tc, tc.statement({ name: "beta", instanceId: "inst-b", publicKey: key, typ: "orcie-signin+jwt" }), list).get("beta")).toBeUndefined();
    expect(await mk(tc, key, list).get("beta")).toBeUndefined();
    expect(await mk(tc, JSON.stringify({ name: "beta", instance_id: "inst-b", public_key: key, revoked: false }), list).get("beta")).toBeUndefined();
  });
  it("a revoked instance's name has no statement: the cloud answers 404 and the name is unknown", async () => {
    const keep = newInProcessCloudKeep(), key = pk();
    keep.instances.set("inst_b", key); keep.names.set("inst_b", { name: "beta", revoked: false });
    const c = createInProcessCloud(() => T, keep);
    const list = c.cloud.keyList({ version: 1 });
    const get = createNameStatement({ base: c.base, fetch: c.fetch, root: c.cloud.rootPublic, keyList: () => list, refreshKeys: async () => {}, nowS: () => T });
    expect((await get("beta"))?.instanceId).toBe("inst_b"); // live and active: accepted
    c.names.revoke("beta");
    expect(await get("beta")).toBeUndefined();
  });
});
