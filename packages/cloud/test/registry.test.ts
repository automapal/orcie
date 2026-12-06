import { generateKeyPairSync, sign, createPublicKey, type KeyObject } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCloudSignIn } from "../../server/src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../server/src/adapters/sqlite-cloud.js";
import { Registry, SIGN_REGISTER, CHALLENGE_TTL_S } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const NOW = TEST_NOW;
const inst = () => { const k = generateKeyPairSync("ed25519"); return { priv: k.privateKey, x: rawX(k.publicKey) }; };
const sig = (priv: KeyObject, challenge: string, label = SIGN_REGISTER) => sign(null, Buffer.from(label + challenge), priv).toString("base64url");
function reg(now = { s: NOW }) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-reg-"));
  const r = new Registry({ dbPath: join(dir, "reg.db"), nowMs: () => now.s * 1000 });
  return { r, now, dir };
}
const must = <T extends { ok: boolean }>(v: T): Extract<T, { ok: true }> => { if (!v.ok) throw new Error("expected ok"); return v as never; };

describe("registration", () => {
  it("runs start, approve, complete; the same signature asked again returns the same id", () => {
    const { r } = reg();
    const i = inst();
    const s = must(r.start(i.x, "c1"));
    expect(s.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.requestId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(r.complete(s.requestId, sig(i.priv, s.challenge))).toEqual({ status: "waiting" });
    expect(r.pending(s.requestId)?.fingerprint).toHaveLength(8);
    const a = must(r.approve(s.requestId, "owner-a"));
    const done = r.complete(s.requestId, sig(i.priv, s.challenge));
    expect(done).toEqual({ status: "registered", instanceId: a.instanceId });
    expect(r.complete(s.requestId, sig(i.priv, s.challenge))).toEqual(done);
    expect(r.instance(a.instanceId)).toEqual({ publicKey: i.x, owner: "owner-a" });
    expect(r.approve(s.requestId, "owner-a")).toEqual({ ok: false, code: "already_decided" });
  });

  it("tells a wrong or foreign signature apart from nothing: both look like an unknown request", () => {
    const { r } = reg();
    const i = inst(), other = inst();
    const s = must(r.start(i.x, "c1"));
    r.approve(s.requestId, "o");
    expect(r.complete(s.requestId, sig(other.priv, s.challenge))).toEqual({ status: "unknown" });
    expect(r.complete(s.requestId, sig(i.priv, s.challenge, "orcie-c0-exchange\n"))).toEqual({ status: "unknown" }); // domain separation
    expect(r.complete(s.requestId, sig(i.priv, "x".repeat(43)))).toEqual({ status: "unknown" });
    expect(r.complete(s.requestId, "not base64!")).toEqual({ status: "unknown" });
    expect(r.complete(s.requestId, 5)).toEqual({ status: "unknown" });
    expect(r.complete("A".repeat(22), sig(i.priv, s.challenge))).toEqual({ status: "unknown" });
    expect(r.complete("../etc", "AA")).toEqual({ status: "unknown" });
  });

  it("lets a request lapse after 10 minutes and refuses to approve it", () => {
    const { r, now } = reg();
    const i = inst();
    const s = must(r.start(i.x, "c1"));
    now.s += CHALLENGE_TTL_S + 1;
    expect(r.complete(s.requestId, sig(i.priv, s.challenge))).toEqual({ status: "expired" });
    expect(r.approve(s.requestId, "o")).toEqual({ ok: false, code: "expired" });
    expect(r.pending(s.requestId)).toBeUndefined();
  });

  it("answers a denied request with denied, and keeps an approved one valid even after the ten minutes", () => {
    const { r, now } = reg();
    const i = inst();
    const s = must(r.start(i.x, "c1"));
    expect(r.deny(s.requestId)).toBe(true);
    expect(r.complete(s.requestId, sig(i.priv, s.challenge))).toEqual({ status: "denied" });
    const s2 = must(r.start(i.x, "c1"));
    must(r.approve(s2.requestId, "o"));
    now.s += 3000;
    expect(r.complete(s2.requestId, sig(i.priv, s2.challenge)).status).toBe("registered");
  });

  it("never lets a second owner take over a registered key, and a revoked instance stops answering", () => {
    const { r } = reg();
    const i = inst();
    const s1 = must(r.start(i.x, "c1"));
    const a = must(r.approve(s1.requestId, "owner-a"));
    const s2 = must(r.start(i.x, "c1"));
    expect(r.approve(s2.requestId, "owner-b")).toEqual({ ok: false, code: "key_registered" });
    const s3 = must(r.start(i.x, "c1"));
    expect(must(r.approve(s3.requestId, "owner-a")).instanceId).toBe(a.instanceId); // the same owner re-linking keeps the id
    expect(r.revoke(a.instanceId)).toBe(true);
    expect(r.instance(a.instanceId)).toBeUndefined();
    expect(r.complete(s1.requestId, sig(i.priv, s1.challenge))).toEqual({ status: "denied" });
    const s4 = must(r.start(i.x, "c1"));
    expect(r.approve(s4.requestId, "owner-a")).toEqual({ ok: false, code: "key_registered" });
  });

  it("refuses bad keys and caps the pending requests one address can hold", () => {
    const { r } = reg();
    for (const bad of [undefined, 5, "", "short", "!".repeat(43), Buffer.alloc(33).toString("base64url")]) expect(r.start(bad, "c1")).toEqual({ ok: false, code: "malformed" });
    for (let n = 0; n < 20; n++) expect(must(r.start(inst().x, "busy")).requestId).toBeTruthy();
    expect(r.start(inst().x, "busy")).toEqual({ ok: false, code: "rate_limited" });
    expect(r.start(inst().x, "someone-else").ok).toBe(true);
  });

  it("forgets old requests after an hour", () => {
    const { r, now } = reg();
    const i = inst();
    const s = must(r.start(i.x, "c1"));
    now.s += 3700;
    must(r.start(inst().x, "c2"));
    expect(r.complete(s.requestId, sig(i.priv, s.challenge))).toEqual({ status: "unknown" });
  });
});

describe("registration over HTTP, with the instance's own client", () => {
  it("registers through POST /api/v1/instances and /complete exactly as the instance expects", async () => {
    const c = makeCloud();
    const { r } = reg({ s: NOW });
    // The cloud hands out approve links on its own public origin, which the instance requires to be the one it dialled.
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((done) => probe.close(() => done()));
    const base2 = `http://127.0.0.1:${port}`;
    const { server: s3 } = createCloudServer({ store: c.store, registry: r, nowMs: () => NOW * 1000, publicOrigin: base2 });
    await new Promise<void>((done) => s3.listen(port, "127.0.0.1", done));
    try {
      {
        const k = generateKeyPairSync("ed25519");
        const pub = Buffer.from(createPublicKey(k.privateKey).export({ format: "jwk" }).x as string, "base64url");
        const store = openSqliteCloud(mkdtempSync(join(tmpdir(), "orcie-inst-")));
        const client = createCloudSignIn({ store, root: c.root.publicKey, instanceKey: k.privateKey, instancePublic: pub, nowS: () => NOW, nowMs: () => NOW * 1000, base: base2 });
        const started = await client.register();
        if (!started.ok) throw new Error(`register failed: ${started.reason}`);
        expect(new URL(started.approveUrl).origin).toBe(base2);
        expect(await started.finish()).toBe("waiting");
        const id = new URL(started.approveUrl).searchParams.get("request")!;
        expect(r.pending(id)).toBeDefined();
        const approved = must(r.approve(id, "owner-1"));
        expect(await started.finish()).toBe("registered");
        expect(store.registration()?.instanceId).toBe(approved.instanceId);
        store.close();
      }
    } finally { s3.close(); c.store.close(); r.close(); }
  });

  it("answers malformed, unknown and wrong-method requests plainly", async () => {
    const c = makeCloud();
    const { r } = reg();
    const { server } = createCloudServer({ store: c.store, registry: r, nowMs: () => NOW * 1000 });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const post = (p: string, body: string) => fetch(`${base}${p}`, { method: "POST", body });
      expect((await post("/api/v1/instances", "{}")).status).toBe(400);
      expect((await post("/api/v1/instances", "{nope")).status).toBe(400);
      expect((await post("/api/v1/instances", JSON.stringify({ public_key: "x".repeat(5000) }))).status).toBe(413);
      expect((await fetch(`${base}/api/v1/instances`)).status).toBe(405);
      const i = inst();
      const ok = await post("/api/v1/instances", JSON.stringify({ public_key: i.x }));
      expect(ok.status).toBe(200);
      const j = await ok.json();
      expect(Object.keys(j).sort()).toEqual(["approve_url", "challenge", "request_id"]);
      expect((await post(`/api/v1/instances/${j.request_id}/complete`, JSON.stringify({ signature: sig(i.priv, j.challenge) }))).status).toBe(202);
      expect((await post(`/api/v1/instances/${j.request_id}/complete`, JSON.stringify({ signature: "AAAA" }))).status).toBe(404);
      expect((await post("/api/v1/instances/nope/complete", "{}")).status).toBe(404);
      expect((await fetch(`${base}/api/v1/instances/${j.request_id}/complete`)).status).toBe(405);
      expect((await fetch(`${base}/approve`)).status).toBe(404); // no approval page yet: fails closed
    } finally { server.close(); c.store.close(); r.close(); }
  });
});
