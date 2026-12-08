// D101 (c4-rooms.md §3.2): `GET /api/v1/names/{name}/statement` on the real cloud server, checked end to end by the instance's
// own code: the key list from `/api/v1/keys` against the pinned root, then the statement against that list.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { NAME_STATEMENT_TTL_S } from "@orcie/contract";
import { afterEach, describe, expect, it } from "vitest";
import { liveKeys, verifyKeyList, verifyNameStatement } from "../../server/src/domain/cloud-signin.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { macKey, makeCloud, rawX, TEST_NOW } from "./helpers.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

async function world(o: { keyLifeS?: number; noKeys?: boolean } = {}) {
  const c = makeCloud();
  const now = TEST_NOW;
  if (!o.noKeys) {
    const k = macKey(c.wrappingPub, "k1", now + (o.keyLifeS ?? 6 * 24 * 3600));
    const list = c.root.signList({ version: now * 100, iat: now, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
    expect(c.store.importRun({ wrapping_key_id: c.wrap.id, keys: [k], lists: [list] })).toMatchObject({ ok: true });
  }
  const db = join(c.dir, "cloud.db");
  const registry = new Registry({ dbPath: db, nowMs: () => now * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => now * 1000 });
  const { server } = createCloudServer({ store: c.store, registry, names, nowMs: () => now * 1000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closers.push(() => { server.close(); server.closeAllConnections(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
  /** An approved instance holding `name` (D99: a first claim is active at once). */
  const named = (name: string) => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "t");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, "google:owner-1");
    if (!a.ok) throw new Error("approve");
    const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, name, nonce: randomBytes(16).toString("base64url"), iat: now }));
    const r = names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url"));
    expect(r.status).toBe(200);
    expect(names.statementFor(name)).toBeDefined();
    return { id: a.instanceId, x: rawX(k.publicKey) };
  };
  const get = (path: string, method = "GET") => fetch(`${base}${path}`, { method });
  const keys = async () => { const r = verifyKeyList(await (await get("/api/v1/keys")).text(), c.root.publicKey, now); if (!r.ok) throw new Error(r.reason); return liveKeys(r.value, now); };
  return { named, get, keys, registry, now };
}

describe("D101: the cloud's name statement route", () => {
  it("signs the name's instance id and key; the instance's own check accepts it through the root-signed list", async () => {
    const w = await world();
    const b = w.named("judy-two");
    const r = await w.get("/api/v1/names/judy-two/statement");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/jose");
    expect(r.headers.get("cache-control")).toBe("no-store");
    const v = verifyNameStatement(await r.text(), { keys: await w.keys(), name: "judy-two", nowS: w.now });
    expect(v).toEqual({ ok: true, value: { name: "judy-two", instanceId: b.id, publicKey: b.x, iat: w.now, exp: w.now + NAME_STATEMENT_TTL_S } });
  });
  it("is refused for another name by the instance, even though the cloud signed it", async () => {
    const w = await world();
    w.named("judy-two");
    const t = await (await w.get("/api/v1/names/judy-two/statement")).text();
    expect(verifyNameStatement(t, { keys: await w.keys(), name: "judy-three", nowS: w.now })).toEqual({ ok: false, reason: "name" });
  });
  it("never outlives its signing key", async () => {
    const w = await world({ keyLifeS: 1800 });
    w.named("short-key");
    const t = await (await w.get("/api/v1/names/short-key/statement")).text();
    const v = verifyNameStatement(t, { keys: await w.keys(), name: "short-key", nowS: w.now });
    expect(v.ok && v.value.exp).toBe(w.now + 1800);
  });
  it("answers the same 404 for an unknown name, an invalid one, and a revoked instance's name", async () => {
    const w = await world();
    const b = w.named("gone-soon");
    expect(w.registry.revoke(b.id)).toBe(true);
    for (const p of ["/api/v1/names/nobody-here/statement", "/api/v1/names/Bad_Name/statement", "/api/v1/names/gone-soon/statement"]) {
      const r = await w.get(p);
      expect([p, r.status, await r.json()]).toEqual([p, 404, { error: "not_found" }]);
    }
  });
  it("is GET only, and says so plainly when the cloud has no signing key", async () => {
    const w = await world();
    w.named("judy-two");
    expect((await w.get("/api/v1/names/judy-two/statement", "POST")).status).toBe(405);
    const n = await world({ noKeys: true });
    n.named("no-keys");
    const r = await n.get("/api/v1/names/no-keys/statement");
    expect([r.status, await r.json()]).toEqual([503, { error: "no_signing_key" }]);
  });
});
