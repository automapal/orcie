import { generateKeyPairSync, sign, randomBytes, type KeyObject } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DISCONNECT_HOLD_S, HOLD_S, Names, SIGN_CLAIM, SIGN_DELETE, SIGN_LOOKUP, CLAIM_TTL_S } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const clock = { s: TEST_NOW };
const relay = generateKeyPairSync("ed25519");
function world() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-names-"));
  const db = join(dir, "n.db");
  const registry = new Registry({ dbPath: db, nowMs: () => clock.s * 1000 });
  const names = new Names({ dbPath: db, registry, relayPublic: relay.publicKey, nowMs: () => clock.s * 1000 });
  const enroll = (owner: string) => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "c");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, owner);
    if (!a.ok) throw new Error("approve");
    return { id: a.instanceId, priv: k.privateKey, x: rawX(k.publicKey) };
  };
  return { registry, names, enroll, dir };
}
type Inst = { id: string; priv: KeyObject; x: string };
const body = (o: Record<string, unknown>) => Buffer.from(JSON.stringify(o));
const nonce = () => randomBytes(16).toString("base64url");
const signed = (i: Inst, o: Record<string, unknown>, label = SIGN_CLAIM) => { const raw = body(o); return { raw, sig: sign(null, Buffer.concat([Buffer.from(label), raw]), i.priv).toString("base64url") }; };
const claimBody = (i: Inst, name: string, extra: Record<string, unknown> = {}) => ({ instance_id: i.id, name, nonce: nonce(), iat: clock.s, ...extra });
function claim(w: ReturnType<typeof world>, i: Inst, name: string, extra: Record<string, unknown> = {}) {
  const s = signed(i, claimBody(i, name, extra));
  return w.names.claim(s.raw, s.sig);
}
const poll = (w: ReturnType<typeof world>, i: Inst, rid: string, extra: Record<string, unknown> = {}) => {
  const s = signed(i, { instance_id: i.id, request_id: rid, nonce: nonce(), iat: clock.s, ...extra });
  return w.names.complete(rid, s.raw, s.sig);
};
const rid = (r: { body: Record<string, unknown> }) => r.body["request_id"] as string;
const lookup = (w: ReturnType<typeof world>, name: string, iat = clock.s, key = relay.privateKey, label = SIGN_LOOKUP) =>
  w.names.lookup(name, String(iat), sign(null, Buffer.from(`${label}${name}\n${iat}`), key).toString("base64url"));

describe("name claims", () => {
  it("claims, waits for approval, completes, and the relay can look it up", () => {
    const w = world(); const i = w.enroll("o1");
    const c = claim(w, i, "alice");
    expect(c.status).toBe(200);
    expect(c.body["approve_url"]).toContain(`request=${rid(c)}`);
    expect(poll(w, i, rid(c))).toMatchObject({ status: 202 });
    expect(lookup(w, "alice").status).toBe(404); // not approved yet
    expect(w.names.approve(rid(c), "o1")).toEqual({ ok: true, name: "alice" });
    expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
    expect(lookup(w, "alice")).toEqual({ status: 200, body: { name: "alice", instance_id: i.id, public_key: i.x, revoked: false } });
  });

  it("refuses bad names, stale iat, replayed nonces, bad and foreign signatures", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    expect(claim(w, i, "a").body).toEqual({ error: "name_invalid" });
    expect(claim(w, i, "Bad_Name").body).toEqual({ error: "name_invalid" });
    expect(claim(w, i, "admin").body).toEqual({ error: "name_reserved" });
    expect(claim(w, i, "alice", { iat: clock.s - 31 }).body).toEqual({ error: "request_expired" });
    expect(claim(w, i, "alice", { iat: clock.s + 31 }).status).toBe(400);
    expect(claim(w, i, "alice", { iat: clock.s - 30 }).status).toBe(200);
    const b = claimBody(i, "bobby"); const s = signed(i, b);
    expect(w.names.claim(s.raw, s.sig).status).toBe(200);
    expect(w.names.claim(s.raw, s.sig).status).toBe(400); // replay
    expect(claim(w, i, "carol", { nonce: "short" }).status).toBe(400);
    const wrong = signed(j, claimBody(i, "dave")); // another instance's key
    expect(w.names.claim(wrong.raw, wrong.sig)).toEqual({ status: 404, body: { error: "not_found" } });
    const lab = signed(i, claimBody(i, "erin"), "orcie-c0-exchange\n"); // domain separation
    expect(w.names.claim(lab.raw, lab.sig).status).toBe(404);
    expect(w.names.claim(Buffer.from("{"), "AA").status).toBe(404);
    expect(w.names.claim(s.raw, undefined).status).toBe(404);
    expect(w.names.claim(body({ ...claimBody(i, "frank"), instance_id: "nope" }), "AA").status).toBe(404);
  });

  it("gives every refusal on a poll the same 404 for another instance's key or an unknown request", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    const c = claim(w, i, "alice");
    const other = poll(w, j, rid(c));
    const unknown = poll(w, i, "A".repeat(22));
    expect(other).toEqual(unknown);
    expect(other.status).toBe(404);
    expect(poll(w, i, rid(c), { request_id: "B".repeat(22) }).status).toBe(404); // body names another request
  });

  it("first come first served; a second instance gets name_taken, at claim and at approval", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    const a = claim(w, i, "alice"), b = claim(w, j, "alice");
    expect(a.status).toBe(200); expect(b.status).toBe(200); // both pending, none taken yet
    expect(w.names.approve(rid(a), "o1").ok).toBe(true);
    expect(w.names.approve(rid(b), "o2")).toEqual({ ok: false, code: "name_taken" });
    expect(poll(w, j, rid(b))).toEqual({ status: 409, body: { error: "name_taken" } });
    expect(claim(w, j, "alice")).toEqual({ status: 409, body: { error: "name_taken" } });
  });

  it("only the owner of the instance can approve; denied means 403; expired means 410", () => {
    const w = world(); const i = w.enroll("o1");
    const c = claim(w, i, "alice");
    expect(w.names.approve(rid(c), "someone-else")).toEqual({ ok: false, code: "not_owner" });
    expect(w.names.approve("A".repeat(22), "o1")).toEqual({ ok: false, code: "unknown" });
    expect(w.names.deny(rid(c))).toBe(true);
    expect(poll(w, i, rid(c))).toEqual({ status: 403, body: { error: "refused" } });
    expect(w.names.approve(rid(c), "o1")).toEqual({ ok: false, code: "already_decided" });
    const d = claim(w, i, "bobby");
    clock.s += CLAIM_TTL_S + 1;
    expect(poll(w, i, rid(d)).status).toBe(410);
    expect(w.names.approve(rid(d), "o1")).toEqual({ ok: false, code: "expired" });
    expect(w.names.pending(rid(d))).toBeUndefined();
    clock.s = TEST_NOW;
  });

  it("one name per instance: a rename puts the old one on hold for 30 days, signals name_changed once, and the same instance may take it back", () => {
    clock.s = TEST_NOW;
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    const a = claim(w, i, "alice"); w.names.approve(rid(a), "o1");
    const b = claim(w, i, "bobby"); expect(w.names.approve(rid(b), "o1")).toEqual({ ok: true, name: "bobby" });
    expect(w.names.activeName(i.id)).toBe("bobby");
    expect(lookup(w, "alice").status).toBe(404);
    expect(poll(w, i, rid(b)).body).toEqual({ name: "bobby", name_changed: true });
    expect(poll(w, i, rid(b)).body).toEqual({ name: "bobby", name_changed: false }); // once
    expect(poll(w, i, rid(a)).status).toBe(403); // the old claim no longer holds
    expect(claim(w, j, "alice")).toEqual({ status: 409, body: { error: "name_held" } });
    clock.s += HOLD_S - 5;
    expect(claim(w, j, "alice").status).toBe(409);
    const back = claim(w, i, "alice"); expect(back.status).toBe(200); // same instance may reclaim
    expect(w.names.approve(rid(back), "o1")).toEqual({ ok: true, name: "alice" });
    expect(claim(w, j, "bobby")).toEqual({ status: 409, body: { error: "name_held" } });
    clock.s += HOLD_S + 10;
    expect(claim(w, j, "bobby").status).toBe(200);
    clock.s = TEST_NOW;
  });

  it("release puts the name on hold; approval re-checks a hold that began after the claim", () => {
    clock.s = TEST_NOW;
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    const a = claim(w, i, "alice"); w.names.approve(rid(a), "o1");
    const pending = claim(w, j, "bobby");
    const k = claim(w, i, "carol"); w.names.approve(rid(k), "o1"); // alice now held for i
    const late = claim(w, j, "alice");
    expect(late).toEqual({ status: 409, body: { error: "name_held" } });
    expect(w.names.release(i.id)).toBe("carol");
    expect(w.names.release(i.id)).toBeUndefined();
    expect(claim(w, j, "carol").body).toEqual({ error: "name_held" });
    expect(w.names.approve(rid(pending), "o2").ok).toBe(true);
  });

  it("caps pending claims per instance", () => {
    const w = world(); const i = w.enroll("o1");
    for (const n of ["aaa", "bbb", "ccc"]) expect(claim(w, i, n).status).toBe(200);
    expect(claim(w, i, "ddd")).toEqual({ status: 429, body: { error: "rate_limited" } });
  });

  it("a revoked instance can't claim or poll, and shows revoked:true in lookup", () => {
    const w = world(); const i = w.enroll("o1");
    const a = claim(w, i, "alice"); w.names.approve(rid(a), "o1");
    const b = claim(w, i, "bobby");
    w.registry.revoke(i.id);
    expect(claim(w, i, "carol").status).toBe(404);
    expect(poll(w, i, rid(b)).status).toBe(404);
    expect(w.names.approve(rid(b), "o1")).toEqual({ ok: false, code: "revoked" });
    expect(lookup(w, "alice").body).toMatchObject({ revoked: true });
  });
});

describe("relay lookup", () => {
  it("is signed by the pinned relay key: a failed relay signature or clock is 401 relay_auth, an unknown name or no headers is the bare 404", () => {
    const w = world(); const i = w.enroll("o1");
    w.names.approve(rid(claim(w, i, "alice")), "o1");
    const nf = { status: 404, body: { error: "not_found" } };
    const ra = { status: 401, body: { error: "relay_auth" } };
    expect(lookup(w, "alice").status).toBe(200);
    expect(lookup(w, "alice", clock.s, generateKeyPairSync("ed25519").privateKey)).toEqual(ra);
    expect(lookup(w, "alice", clock.s, i.priv)).toEqual(ra); // an instance key is not the relay's
    expect(lookup(w, "alice", clock.s, relay.privateKey, "orcie-c1-claim\n")).toEqual(ra);
    expect(lookup(w, "alice", clock.s - 31)).toEqual(ra);
    expect(lookup(w, "alice", clock.s + 31)).toEqual(ra);
    expect(lookup(w, "nobody")).toEqual(nf); // valid signature, unknown name
    expect(lookup(w, "Bad_Name")).toEqual(nf);
    expect(w.names.lookup("alice", undefined, undefined)).toEqual(nf);
    expect(w.names.lookup("alice", String(clock.s), undefined)).toEqual(nf);
    expect(w.names.lookup("alice", "abc", "AA")).toEqual(ra);
    // a signature for one name can't be used for another
    const sig = sign(null, Buffer.from(`${SIGN_LOOKUP}alice\n${clock.s}`), relay.privateKey).toString("base64url");
    expect(w.names.lookup("alicf", String(clock.s), sig)).toEqual(ra);
  });

  it("refuses junk on the cheap tests first: no signature check for a stale iat, a bad format, or a wrong length", () => {
    const w = world(); const i = w.enroll("o1");
    w.names.approve(rid(claim(w, i, "alice")), "o1");
    const good = sign(null, Buffer.from(`${SIGN_LOOKUP}alice\n${clock.s}`), relay.privateKey).toString("base64url");
    const before = w.names.verifyCalls;
    w.names.lookup("alice", String(clock.s - 400), good);
    w.names.lookup("alice", String(clock.s + 400), good);
    w.names.lookup("alice", "12x", good);
    w.names.lookup("alice", String(clock.s), "AA");
    w.names.lookup("alice", String(clock.s), "!".repeat(86));
    w.names.lookup("Bad_Name", String(clock.s), good);
    expect(w.names.verifyCalls).toBe(before);
    expect(w.names.lookup("alice", String(clock.s), good).status).toBe(200);
    expect(w.names.verifyCalls).toBe(before + 1);
  });

  it("is closed with no relay key configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-names-"));
    const registry = new Registry({ dbPath: join(dir, "n.db"), nowMs: () => clock.s * 1000 });
    const names = new Names({ dbPath: join(dir, "n.db"), registry, nowMs: () => clock.s * 1000 });
    expect(lookup({ names } as never, "alice").status).toBe(404);
  });
});

describe("name routes over HTTP", () => {
  it("claim, poll and lookup work end to end", async () => {
    clock.s = TEST_NOW;
    const w = world(); const i = w.enroll("o1");
    const { store } = makeCloud();
    const { server } = createCloudServer({ store, registry: w.registry, names: w.names, nowMs: () => clock.s * 1000 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const s = signed(i, claimBody(i, "alice"));
      const r = await fetch(`${base}/api/v1/names`, { method: "POST", body: s.raw, headers: { "orcie-instance-signature": s.sig } });
      expect(r.status).toBe(200);
      const { request_id } = await r.json() as { request_id: string };
      w.names.approve(request_id, "o1");
      const p = signed(i, { instance_id: i.id, request_id, nonce: nonce(), iat: clock.s });
      const pr = await fetch(`${base}/api/v1/names/${request_id}/complete`, { method: "POST", body: p.raw, headers: { "orcie-instance-signature": p.sig } });
      expect(await pr.json()).toEqual({ name: "alice", name_changed: false });
      const sg = sign(null, Buffer.from(`${SIGN_LOOKUP}alice\n${clock.s}`), relay.privateKey).toString("base64url");
      const lr = await fetch(`${base}/api/v1/names/alice`, { headers: { "orcie-relay-iat": String(clock.s), "orcie-relay-signature": sg } });
      expect(lr.status).toBe(200);
      expect(await lr.json()).toMatchObject({ name: "alice", instance_id: i.id });
      expect((await fetch(`${base}/api/v1/names/alice`)).status).toBe(404);
      expect((await fetch(`${base}/api/v1/names/alice`, { headers: { "orcie-relay-iat": String(clock.s - 99), "orcie-relay-signature": sg } })).status).toBe(401);
      expect((await fetch(`${base}/api/v1/names`)).status).toBe(405);
      const big = await fetch(`${base}/api/v1/names`, { method: "POST", body: "x".repeat(5000) });
      expect(big.status).toBe(413);
    } finally { server.close(); }
  });
});

describe("Disconnect over HTTP", () => {
  it("POST /api/v1/instances/delete deletes with a valid signature, then the name is unknown; GET is 405, an oversized body 413", async () => {
    clock.s = TEST_NOW;
    const w = world(); const i = w.enroll("o1");
    w.names.approve(rid(claim(w, i, "alice")), "o1");
    const { store } = makeCloud();
    const { server } = createCloudServer({ store, registry: w.registry, names: w.names, nowMs: () => clock.s * 1000 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const sg = sign(null, Buffer.from(`${SIGN_LOOKUP}alice\n${clock.s}`), relay.privateKey).toString("base64url");
    const look = () => fetch(`${base}/api/v1/names/alice`, { headers: { "orcie-relay-iat": String(clock.s), "orcie-relay-signature": sg } });
    try {
      expect((await look()).status).toBe(200);
      expect((await fetch(`${base}/api/v1/instances/delete`)).status).toBe(405);
      expect((await fetch(`${base}/api/v1/instances/delete`, { method: "POST", body: "x".repeat(5000) })).status).toBe(413);
      const s = signed(i, { instance_id: i.id, nonce: nonce(), iat: clock.s }, SIGN_DELETE);
      expect((await fetch(`${base}/api/v1/instances/delete`, { method: "POST", body: s.raw, headers: { "orcie-instance-signature": "x".repeat(86) } })).status).toBe(404);
      const r = await fetch(`${base}/api/v1/instances/delete`, { method: "POST", body: s.raw, headers: { "orcie-instance-signature": s.sig } });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ deleted: true });
      expect((await look()).status).toBe(404);
    } finally { server.close(); }
  });
});

describe("relay rate-limit bucket", () => {
  it("a valid relay signature uses its own bucket; a forged header still counts against the address", async () => {
    clock.s = TEST_NOW;
    const w = world(); const i = w.enroll("o1");
    w.names.approve(rid(claim(w, i, "alice")), "o1");
    const { store } = makeCloud();
    const { server } = createCloudServer({ store, registry: w.registry, names: w.names, nowMs: () => clock.s * 1000, ratePerMinute: 60 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const good = sign(null, Buffer.from(`${SIGN_LOOKUP}alice\n${clock.s}`), relay.privateKey).toString("base64url");
    const hdr = (sig: string) => ({ "orcie-relay-iat": String(clock.s), "orcie-relay-signature": sig });
    try {
      for (let n = 0; n < 61; n++) expect((await fetch(`${base}/api/v1/names/alice`, { headers: hdr(good) })).status).toBe(200);
      const bad = sign(null, Buffer.from("x"), relay.privateKey).toString("base64url");
      let last = 0;
      for (let n = 0; n < 61; n++) last = (await fetch(`${base}/api/v1/names/alice`, { headers: hdr(bad) })).status;
      expect(last).toBe(429);
      expect((await fetch(`${base}/api/v1/names/alice`, { headers: hdr(good) })).status).toBe(200); // relay still served
    } finally { server.close(); }
  });
});

describe("Disconnect: the instance's own signed delete", () => {
  const del = (w: ReturnType<typeof world>, i: Inst, o: Record<string, unknown> = {}, label = SIGN_DELETE, key = i.priv) => {
    const raw = body({ instance_id: i.id, nonce: nonce(), iat: clock.s, ...o });
    return w.names.deleteInstance(raw, sign(null, Buffer.concat([Buffer.from(label), raw]), key).toString("base64url"));
  };
  const named = (w: ReturnType<typeof world>, i: Inst, name: string) => { const c = claim(w, i, name); w.names.approve(rid(c), "o1"); };

  it("removes the instance and its name: a lookup answers as for a name that never existed", () => {
    const w = world(); const i = w.enroll("o1");
    named(w, i, "alice");
    expect(lookup(w, "alice").status).toBe(200);
    expect(del(w, i)).toEqual({ status: 200, body: { deleted: true } });
    expect(lookup(w, "alice")).toEqual(lookup(w, "neverexisted"));
    expect(w.registry.instanceAny(i.id)).toBeUndefined();
  });

  it("holds the name for 30 days against other keys; the same key claims it at once (also after registering again)", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    named(w, i, "alice");
    expect(del(w, i).status).toBe(200);
    expect(claim(w, j, "alice")).toMatchObject({ status: 409, body: { error: "name_held" } });
    clock.s += DISCONNECT_HOLD_S - 24 * 3600; // day 29
    try { expect(claim(w, j, "alice")).toMatchObject({ status: 409, body: { error: "name_held" } }); } finally { clock.s = TEST_NOW; }
    const s = w.registry.start(i.x, "c");
    if (!s.ok) throw new Error("start");
    const a = w.registry.approve(s.requestId, "o1");
    if (!a.ok) throw new Error("approve");
    expect(claim(w, { ...i, id: a.instanceId }, "alice").status).toBe(200);
    // Day 31, in a fresh world: another key may have it.
    const w2 = world(); const k = w2.enroll("o1"), m = w2.enroll("o2");
    named(w2, k, "alice");
    expect(del(w2, k).status).toBe(200);
    clock.s += DISCONNECT_HOLD_S + 24 * 3600;
    try { expect(claim(w2, m, "alice").status).toBe(200); } finally { clock.s = TEST_NOW; }
  });

  it("answers an instance it doesn't have with its own body (unknown_instance), unlike a bad signature for one it has", () => {
    const w = world(); const i = w.enroll("o1");
    expect(del(w, i).status).toBe(200);
    expect(del(w, i)).toEqual({ status: 404, body: { error: "unknown_instance" } }); // already deleted
    expect(del(w, { ...i, id: "no_such_instance_id" })).toEqual({ status: 404, body: { error: "unknown_instance" } });
    const j = w.enroll("o2");
    expect(del(w, j, {}, SIGN_CLAIM)).toEqual({ status: 404, body: { error: "not_found" } }); // exists, wrong signature: the bare 404
  });

  it("the same key can register again afterwards", () => {
    const w = world(); const i = w.enroll("o1");
    expect(del(w, i).status).toBe(200);
    const s = w.registry.start(i.x, "c");
    if (!s.ok) throw new Error("start");
    expect(w.registry.approve(s.requestId, "o1")).toMatchObject({ ok: true });
  });

  it("refuses a time more than 5 minutes off (and takes 4 minutes), and changes nothing when refused", () => {
    const w = world(); const i = w.enroll("o1");
    named(w, i, "alice");
    expect(del(w, i, { iat: clock.s - 301 })).toMatchObject({ status: 400, body: { error: "request_expired" } });
    expect(del(w, i, { iat: clock.s + 301 })).toMatchObject({ status: 400 });
    expect(lookup(w, "alice").status).toBe(200);
    expect(del(w, i, { iat: clock.s - 240 }).status).toBe(200);
  });

  it("a replay finds nothing: the same signed request twice is a 404 the second time", () => {
    const w = world(); const i = w.enroll("o1");
    const raw = body({ instance_id: i.id, nonce: nonce(), iat: clock.s });
    const sig = sign(null, Buffer.concat([Buffer.from(SIGN_DELETE), raw]), i.priv).toString("base64url");
    expect(w.names.deleteInstance(raw, sig).status).toBe(200);
    expect(w.names.deleteInstance(raw, sig).status).toBe(404);
  });

  it("another key, a claim-domain signature, a repeated nonce and a missing signature delete nothing", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    named(w, i, "alice");
    expect(del(w, i, {}, SIGN_DELETE, j.priv).status).toBe(404);
    expect(del(w, i, {}, SIGN_CLAIM).status).toBe(404); // a signature meant for a claim can't be turned into a delete
    expect(w.names.deleteInstance(body({ instance_id: i.id, nonce: nonce(), iat: clock.s }), undefined).status).toBe(404);
    expect(w.registry.instanceAny(i.id)).toBeDefined();
    expect(lookup(w, "alice").status).toBe(200);
  });

  it("one instance cannot delete another, and its own name stays", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    named(w, i, "alice"); named(w, j, "bobby");
    expect(del(w, j, { instance_id: i.id }).status).toBe(404); // j signs a body naming i
    expect(lookup(w, "alice").status).toBe(200);
    expect(del(w, j).status).toBe(200);
    expect(lookup(w, "alice").status).toBe(200);
    expect(lookup(w, "bobby").status).toBe(404);
  });
});

describe("the first name, approved with the registration (D84 fix 2, QA's four conditions)", () => {
  /** Registered with `name` shown on the approve page, approved now. */
  const enrollNamed = (w: ReturnType<typeof world>, owner: string, name: string) => {
    const k = generateKeyPairSync("ed25519");
    const s = w.registry.start(rawX(k.publicKey), "c", name);
    if (!s.ok) throw new Error("start");
    expect(w.registry.pending(s.requestId)).toMatchObject({ name });
    const a = w.registry.approve(s.requestId, owner);
    if (!a.ok) throw new Error("approve");
    return { id: a.instanceId, priv: k.privateKey, x: rawX(k.publicKey) };
  };

  it("the name the owner approved on the register page is active at once, with one audit line", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    const c = claim(w, i, "alice");
    expect(c.status).toBe(200);
    expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
    expect(w.names.audit()).toEqual([{ at: clock.s, kind: "claim.auto_approved", instanceId: i.id, name: "alice" }]);
  });

  it("1: a different name than the one on the page waits for the normal approval", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    expect(poll(w, i, rid(claim(w, i, "bobby")))).toMatchObject({ status: 202 });
    expect(w.names.audit()).toEqual([]);
  });

  it("1: a registration with no name on its page grants nothing", () => {
    const w = world(); const i = w.enroll("o1");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 202 });
  });

  it("2: only the first claim: after a different first claim, the page's name waits too", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    claim(w, i, "bobby");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 202 });
  });

  it("2: only once: a rename later, even back to the same name, waits", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 200 });
    const r = claim(w, i, "bobby");
    expect(poll(w, i, rid(r))).toMatchObject({ status: 202 });
    expect(w.names.audit()).toHaveLength(1);
  });

  it("2: only soon: 30 minutes after the approval it waits; at exactly 30 it doesn't", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice"), j = enrollNamed(w, "o2", "bobby");
    clock.s += 30 * 60;
    expect(poll(w, j, rid(claim(w, j, "bobby")))).toMatchObject({ status: 200 });
    clock.s += 1;
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 202 });
  });

  it("3: a taken or held name is still refused, and the pending-claim limit still applies", () => {
    const w = world(); const other = w.enroll("o2");
    w.names.approve(rid(claim(w, other, "alice")), "o2");
    const i = enrollNamed(w, "o1", "alice");
    expect(claim(w, i, "alice")).toEqual({ status: 409, body: { error: "name_taken" } });
    expect(w.names.audit()).toEqual([]);
    // held: released by its old instance
    w.names.release(other.id);
    const k = enrollNamed(w, "o3", "alice");
    expect(claim(w, k, "alice")).toEqual({ status: 409, body: { error: "name_held" } });
    // the limit on pending claims per instance, then the grant is never reached
    const m = enrollNamed(w, "o4", "zelda");
    for (const n of ["aaaa1", "aaaa2", "aaaa3"]) expect(claim(w, m, n).status).toBe(200);
    expect(claim(w, m, "zelda").status).toBe(429);
    expect(w.names.audit()).toEqual([]);
  });

  it("3: a reserved or invalid name can't even be put on the register page", () => {
    const w = world(); const k = generateKeyPairSync("ed25519");
    expect(w.registry.start(rawX(k.publicKey), "c", "admin")).toEqual({ ok: false, code: "malformed" });
    expect(w.registry.start(rawX(k.publicKey), "c", "Bad_Name")).toEqual({ ok: false, code: "malformed" });
    expect(w.registry.start(rawX(k.publicKey), "c", 5)).toEqual({ ok: false, code: "malformed" });
  });

  it("another instance claiming a name that is pending or granted for this one never gets this one's claim", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice"), j = w.enroll("o2");
    const mine = claim(w, i, "alice");
    const theirs = claim(w, j, "alice");
    expect(theirs).toEqual({ status: 409, body: { error: "name_taken" } }); // granted to i at once
    const k = w.enroll("o3");
    const p1 = claim(w, k, "bobby"), p2 = claim(w, j, "bobby"); // both merely pending
    expect(rid(p2)).not.toBe(rid(p1));
    expect(p2.body["approve_url"]).not.toBe(p1.body["approve_url"]);
    expect(poll(w, j, rid(p1))).toEqual({ status: 404, body: { error: "not_found" } }); // not even pollable by j
    expect(rid(mine)).toBeTruthy();
  });

  it("the register approve page shows the name", async () => {
    const w = world();
    const s = w.registry.start(rawX(generateKeyPairSync("ed25519").publicKey), "c", "alice");
    expect(s.ok && w.registry.pending(s.requestId)).toEqual({ fingerprint: expect.any(String), name: "alice" });
  });
});

describe("D94: name availability for the Connect screen", () => {
  const own = (w: ReturnType<typeof world>, i: Inst, name: string) => { const c = claim(w, i, name); expect(w.names.approve(rid(c), "o1")).toMatchObject({ ok: true }); };
  it("free, taken, held, reserved and invalid; an instance's own name and hold count as free for its own key only", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
    expect(w.names.availability("alice")).toEqual({ available: true });
    own(w, i, "alice");
    expect(w.names.availability("alice")).toEqual({ available: false, reason: "taken" });
    expect(w.names.availability("alice", j.x)).toEqual({ available: false, reason: "taken" });
    expect(w.names.availability("alice", i.x)).toEqual({ available: true });
    expect(w.names.release(i.id)).toBe("alice");
    expect(w.names.availability("alice")).toEqual({ available: false, reason: "held" });
    expect(w.names.availability("alice", j.x)).toEqual({ available: false, reason: "held" });
    expect(w.names.availability("alice", i.x)).toEqual({ available: true });
    expect(w.names.availability("admin")).toEqual({ available: false, reason: "reserved" });
    for (const bad of ["a", "Bad_Name", "ab--cd", "x".repeat(40)]) expect(w.names.availability(bad)).toEqual({ available: false, reason: "invalid" });
  });

  it("GET /api/v1/name-check answers without a signature and never says whose name it is", async () => {
    const w = world(); const i = w.enroll("o1"); own(w, i, "alice");
    const { server } = createCloudServer({ store: makeCloud().store, registry: w.registry, names: w.names, nowMs: () => clock.s * 1000 });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const get = async (q: string) => { const r = await fetch(`${base}/api/v1/name-check?${q}`); return [r.status, await r.json()]; };
      expect(await get("name=alice")).toEqual([200, { name: "alice", available: false, reason: "taken" }]);
      expect(await get(`name=alice&key=${i.x}`)).toEqual([200, { name: "alice", available: true }]);
      expect(await get("name=bobby")).toEqual([200, { name: "bobby", available: true }]);
      expect(await get("name=x&key=short")).toEqual([400, { error: "malformed" }]);
      expect((await fetch(`${base}/api/v1/name-check?name=alice`, { method: "POST" })).status).toBe(405);
    } finally { server.close(); }
  });
});
