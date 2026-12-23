import { KEY_LIST_MIN_VERSION } from "../../src/domain/cloud-signin.js";
// C0 (D40): the instance's cloud client and store: key list fetched only from the cloud and taken only with the root's
// signature, no rollback (also across a restart), the code exchange signed with the instance key, single-use assertions that
// survive a restart, and google offered only while a live key is held.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLOUD_ROOT_PUBLIC, createCloudSignIn, pinnedCloudRoot, SIGN_DELETE, SIGN_EXCHANGE, SIGN_REGISTER } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { createTestCloud } from "../../src/adapters/test-cloud.js";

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
    const client = createCloudSignIn({ store, root: cloud.rootPublic, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => now, nowMs: () => now * 1000, fetch: fetchFn, base: "https://cloud.test" });
    return { store, client };
  };
  return { cloud, inst, calls, open, at: (s: number) => { now = s; }, setList: (l: typeof list) => { list = l; }, answer: (a: typeof next) => { next = a; }, assert: (f: () => string) => { assertionFor = f; } };
}

describe("the pinned root", () => {
  it("is the release's raw Ed25519 key, and a list signed by any other root is refused and never stored", async () => {
    expect(CLOUD_ROOT_PUBLIC).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const root = pinnedCloudRoot();
    expect(root.asymmetricKeyType).toBe("ed25519");
    expect(root.export({ format: "jwk" }).x).toBe(CLOUD_ROOT_PUBLIC);
    const w = world(); // its cloud signs with a root of its own, not the pinned one
    const store = openSqliteCloud(dir);
    const refused: string[] = [];
    const client = createCloudSignIn({ store, root, instanceKey: w.inst.privateKey, instancePublic: w.inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => T0, nowMs: () => T0 * 1000, fetch: (async () => new Response(w.cloud.keyList().token)) as unknown as typeof fetch, base: "https://cloud.test", onKeyListRefused: (why) => refused.push(why) });
    await client.refreshKeys();
    store.setRegistration({ instanceId: "inst_1", registeredAt: "2026-12-06T00:00:00Z" });
    expect(refused.length).toBe(1);
    expect(store.keyList()).toBeUndefined();
    expect(client.available()).toBe(false);
    store.close();
  });
});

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
    expect(store.keyList()?.version).toBe(KEY_LIST_MIN_VERSION + 1);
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
    expect(JSON.parse(ex.body!)).toEqual({ instance_id: "inst_1", code: "c0de", nonce: NONCE, iat: T0 });
    expect(verify(null, Buffer.from(SIGN_EXCHANGE + ex.body!), w.inst.publicKey, Buffer.from(ex.headers["orcie-instance-signature"]!, "base64url"))).toBe(true);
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

describe("registration (C0 endpoints)", () => {
  function reg(answers: { start?: () => Response; complete?: Array<() => Response> }) {
    dir = mkdtempSync(join(tmpdir(), "orcie-cloud-"));
    const now = T0;
    const cloud = createTestCloud(() => now);
    const inst = generateKeyPairSync("ed25519");
    const pub = inst.publicKey.export({ type: "spki", format: "der" }).subarray(12);
    const challenge = Buffer.alloc(32, 7).toString("base64url");
    const calls: Array<{ url: string; body: string }> = [];
    const complete = [...(answers.complete ?? [])];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body ?? "") });
      if (url.endsWith("/api/v1/keys")) return new Response(cloud.keyList({ version: 1 }).token);
      if (url.endsWith("/api/v1/instances")) return answers.start?.() ?? Response.json({ request_id: "req_1", challenge, approve_url: "https://cloud.test/approve/req_1" });
      if (url.endsWith("/api/v1/instances/req_1/complete")) return (complete.shift() ?? (() => Response.json({ instance_id: "inst_9" })))();
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const store = openSqliteCloud(dir);
    const client = createCloudSignIn({ store, root: cloud.rootPublic, instanceKey: inst.privateKey, instancePublic: pub, nowS: () => now, nowMs: () => now * 1000, fetch: fetchFn, base: "https://cloud.test" });
    return { client, store, calls, inst, pub, challenge };
  }
  it("sends the public key, signs the exact challenge, waits for the owner, then stores the id and fetches the keys", async () => {
    const w = reg({ complete: [() => new Response("", { status: 202 })] });
    const r = await w.client.register();
    if (!r.ok) throw new Error(r.reason);
    expect(r.approveUrl).toBe("https://cloud.test/approve/req_1");
    expect(JSON.parse(w.calls[0]!.body)).toEqual({ public_key: w.pub.toString("base64url") });
    expect(await r.finish()).toBe("waiting");
    expect(w.store.registration()).toBeUndefined();
    expect(await r.finish()).toBe("registered");
    const sig = (JSON.parse(w.calls.find((c) => c.url.endsWith("/complete"))!.body) as { signature: string }).signature;
    expect(verify(null, Buffer.from(SIGN_REGISTER + w.challenge), w.inst.publicKey, Buffer.from(sig, "base64url"))).toBe(true);
    expect(w.store.registration()?.instanceId).toBe("inst_9");
    expect(w.client.available()).toBe(true);
    w.store.close();
  });
  it("refuses an approval page off the cloud, a malformed answer, and reports the cloud down", async () => {
    for (const [start, want] of [
      [() => Response.json({ request_id: "req_1", challenge: Buffer.alloc(32).toString("base64url"), approve_url: "https://evil.example/approve" }), "refused"],
      [() => Response.json({ request_id: "../x", challenge: "c", approve_url: "https://cloud.test/a" }), "refused"],
      [() => new Response("", { status: 503 }), "cloud_unreachable"],
    ] as const) {
      const w = reg({ start });
      expect(await w.client.register()).toEqual({ ok: false, reason: want });
      w.store.close(); rmSync(dir, { recursive: true, force: true });
    }
  });
  it("a refused completion stores nothing", async () => {
    const w = reg({ complete: [() => new Response("", { status: 403 })] });
    const r = await w.client.register();
    if (!r.ok) throw new Error(r.reason);
    expect(await r.finish()).toBe("refused");
    expect(w.store.registration()).toBeUndefined();
    w.store.close();
  });
});

describe("deregister (Disconnect's signed delete)", () => {
  const ask = async (answer: () => Response | Promise<Response> | never, opts?: { freeName?: boolean }) => {
    dir = mkdtempSync(join(tmpdir(), "orcie-cloud-"));
    const cloud = createTestCloud(() => T0), inst = generateKeyPairSync("ed25519");
    const sent: Array<{ url: string; sig: string; body: string }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent.push({ url, sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "", body: String(init.body) });
      return answer();
    }) as unknown as typeof fetch;
    const client = createCloudSignIn({ store: openSqliteCloud(dir), root: cloud.rootPublic, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => T0, nowMs: () => T0 * 1000, fetch: fetchFn, base: "https://cloud.test" });
    return { result: await client.deregister("inst_abc", opts), sent, inst };
  };
  it("signs the raw body over its own label, so a claim signature is never a delete", async () => {
    const { result, sent, inst } = await ask(() => Response.json({ deleted: true }));
    expect(result).toEqual({ result: "deleted" });
    expect(sent[0]!.url).toBe("https://cloud.test/api/v1/instances/delete");
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ instance_id: "inst_abc", iat: T0 });
    expect(verify(null, Buffer.from(SIGN_DELETE + sent[0]!.body), inst.publicKey, Buffer.from(sent[0]!.sig, "base64url"))).toBe(true);
    expect(verify(null, Buffer.from("orcie-c1-claim\n" + sent[0]!.body), inst.publicKey, Buffer.from(sent[0]!.sig, "base64url"))).toBe(false);
  });
  it("asks for the name to be freed (not held for a key that is about to be deleted) only when told to", async () => {
    const own = await ask(() => Response.json({ deleted: true }));
    expect(JSON.parse(own.sent[0]!.body)).not.toHaveProperty("free_name");
    const reset = await ask(() => Response.json({ deleted: true }), { freeName: true });
    expect(JSON.parse(reset.sent[0]!.body)).toMatchObject({ free_name: true });
  });
  it("counts only the cloud's own unknown_instance as nothing left to delete; a plain 404 from an older cloud is a retry", async () => {
    expect((await ask(() => Response.json({ error: "unknown_instance" }, { status: 404 }))).result).toEqual({ result: "unknown" });
    expect((await ask(() => Response.json({ error: "not_found" }, { status: 404 }))).result).toEqual({ result: "retry", reason: "cloud_not_updated" });
    expect((await ask(() => new Response("", { status: 404 }))).result).toEqual({ result: "retry", reason: "cloud_not_updated" });
  });
  it("says why it will retry: unreachable, a clock more than 5 minutes off, or a refusal", async () => {
    expect((await ask(() => { throw new Error("offline"); })).result).toEqual({ result: "retry", reason: "cloud_unreachable" });
    expect((await ask(() => new Response("", { status: 503 }))).result).toEqual({ result: "retry", reason: "cloud_unreachable" });
    expect((await ask(() => Response.json({ error: "request_expired" }, { status: 400 }))).result).toEqual({ result: "retry", reason: "request_expired" });
    expect((await ask(() => Response.json({ error: "x" }, { status: 403 }))).result).toEqual({ result: "retry", reason: "cloud_refused" });
  });
});

describe("D97: the cloud name `orcie status` reads", () => {
  it("is the active name, nothing for a pending claim, and nothing (no database made) when the folder is empty", async () => {
    const { readCloudName } = await import("../../src/adapters/sqlite-cloud.js");
    const { existsSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "orcie-d97-"));
    try {
      expect(readCloudName(dir)).toBeUndefined();
      expect(existsSync(join(dir, "orcie.db"))).toBe(false);
      const s = openSqliteCloud(dir);
      s.setNameState({ pending: { name: "acme", requestId: "r1", approveUrl: "https://example.test/a", until: 1 } });
      expect(readCloudName(dir)).toBeUndefined();
      s.setNameState({ active: "acme" });
      s.close();
      const { readFileSync, statSync, writeFileSync } = await import("node:fs");
      const db = join(dir, "orcie.db"), before = readFileSync(db), mtime = statSync(db).mtimeMs;
      const others = () => (["-wal", "-shm"] as const).map((x) => existsSync(db + x));
      const sidecars = others();
      expect(readCloudName(dir)).toBe("acme");
      expect(readFileSync(db).equals(before)).toBe(true); expect(statSync(db).mtimeMs).toBe(mtime); expect(others()).toEqual(sidecars);
      // While the server holds it open (WAL in use), the read still sees the name.
      const live = openSqliteCloud(dir); live.setNameState({ active: "acme2" });
      try { expect(readCloudName(dir)).toBe("acme2"); } finally { live.close(); }
      // A database with no cloud table, or a damaged file, gives nothing and doesn't throw.
      const d2 = mkdtempSync(join(tmpdir(), "orcie-d97-"));
      try {
        // A real database with no cloud table yet: nothing, and no table made (a writable open with CREATE would change it).
        const { DatabaseSync } = (await import("node:module")).createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
        const other = new DatabaseSync(join(d2, "orcie.db")); other.exec("CREATE TABLE t (v TEXT)"); other.close();
        const b2 = readFileSync(join(d2, "orcie.db"));
        expect(readCloudName(d2)).toBeUndefined();
        expect(readFileSync(join(d2, "orcie.db")).equals(b2)).toBe(true);
        rmSync(join(d2, "orcie.db"));
        writeFileSync(join(d2, "orcie.db"), "not a database");
        expect(readCloudName(d2)).toBeUndefined();
      } finally { rmSync(d2, { recursive: true, force: true }); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
