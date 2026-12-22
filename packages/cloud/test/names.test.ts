import { DatabaseSync } from "node:sqlite";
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
let firstN = 0;
/**
 * D99: an instance's first claim is approved at once. This gives `i` a throwaway first name (checked active, one
 * `claim.auto_approved` audit row), so its next claim is a rename and waits for the owner on /approve.
 */
function giveFirstName(w: ReturnType<typeof world>, i: Inst, name = `first${++firstN}`): string {
  const c = claim(w, i, name);
  expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name, name_changed: false } });
  return name;
}
/** An enrolled instance that already holds a (throwaway) first name: its claims are renames, pending until approved. */
const enrollNamedFirst = (w: ReturnType<typeof world>, owner: string) => { const i = w.enroll(owner); giveFirstName(w, i); return i; };

describe("name claims", () => {
  it("claims, waits for approval, completes, and the relay can look it up", () => {
    const w = world(); const i = enrollNamedFirst(w, "o1"); // D99: a first name is approved at once, so claim a rename
    const c = claim(w, i, "alice");
    expect(c.status).toBe(200);
    expect(c.body["approve_url"]).toContain(`request=${rid(c)}`);
    expect(poll(w, i, rid(c))).toMatchObject({ status: 202 });
    expect(lookup(w, "alice").status).toBe(404); // not approved yet
    expect(w.names.approve(rid(c), "o1")).toEqual({ ok: true, name: "alice" });
    expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name: "alice", name_changed: true } }); // replaced the first name
    expect(lookup(w, "alice")).toEqual({ status: 200, body: { name: "alice", instance_id: i.id, public_key: i.x, revoked: false, tunnel_seen: null } });
  });

  it("#644: the lookup says when a tunnel was last seen for the instance (null until one is; a poll alone doesn't count)", () => {
    const w = world(); const i = w.enroll("o1"); const name = giveFirstName(w, i);
    expect(lookup(w, name).body["tunnel_seen"]).toBeNull();
    w.registry.touch(i.id, "poll");
    expect(lookup(w, name).body["tunnel_seen"]).toBeNull();
    const j = w.enroll("o2"); const nj = giveFirstName(w, j);
    w.registry.touch(j.id, "tunnel");
    const seen = lookup(w, nj).body["tunnel_seen"];
    expect(typeof seen).toBe("number");
    expect(Number.isInteger(seen) && (seen as number) > 0).toBe(true);
    expect(w.registry.tunnelSeen(j.id)).toBe(seen);
    expect(lookup(w, name).body["tunnel_seen"]).toBeNull(); // another instance's is never shown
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
    const w = world(); const i = enrollNamedFirst(w, "o1"), j = enrollNamedFirst(w, "o2");
    const a = claim(w, i, "alice"), b = claim(w, j, "alice");
    expect(a.status).toBe(200); expect(b.status).toBe(200); // both pending, none taken yet
    expect(w.names.approve(rid(a), "o1").ok).toBe(true);
    expect(w.names.approve(rid(b), "o2")).toEqual({ ok: false, code: "name_taken" });
    expect(poll(w, j, rid(b))).toEqual({ status: 409, body: { error: "name_taken" } });
    expect(claim(w, j, "alice")).toEqual({ status: 409, body: { error: "name_taken" } });
  });

  it("only the owner of the instance can approve; denied means 403; expired means 410", () => {
    const w = world(); const i = enrollNamedFirst(w, "o1");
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
    const w = world(); const i = w.enroll("o1"), j = enrollNamedFirst(w, "o2"); // j's claim below is a rename: pending
    const a = claim(w, i, "alice"); expect(poll(w, i, rid(a)).status).toBe(200); // i's first name: approved at once (D99)
    const pending = claim(w, j, "bobby");
    expect(poll(w, j, rid(pending)).status).toBe(202);
    const k = claim(w, i, "carol"); w.names.approve(rid(k), "o1"); // alice now held for i
    const late = claim(w, j, "alice");
    expect(late).toEqual({ status: 409, body: { error: "name_held" } });
    expect(w.names.release(i.id)).toBe("carol");
    expect(w.names.release(i.id)).toBeUndefined();
    expect(claim(w, j, "carol").body).toEqual({ error: "name_held" });
    expect(w.names.approve(rid(pending), "o2").ok).toBe(true);
  });

  it("caps pending claims per instance", () => {
    const w = world(); const i = enrollNamedFirst(w, "o1"); // renames stay pending; a first claim would be approved at once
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

  // #301 (D99): the hold an unlink leaves is the Google account's as well as the key's. Author: automapal-orcie-fe-2.
  const again = (w: ReturnType<typeof world>, i: Inst, owner: string): Inst => {
    const s = w.registry.start(i.x, "c");
    if (!s.ok) throw new Error("start");
    const a = w.registry.approve(s.requestId, owner);
    if (!a.ok) throw new Error("approve");
    return { ...i, id: a.instanceId };
  };

  it("D99: the same key linked to another Google account doesn't get the held name; the account that held it does (mutation: drop the owner check)", () => {
    const w = world(); const i = w.enroll("o1");
    named(w, i, "alice");
    expect(del(w, i).status).toBe(200);
    const other = again(w, i, "o2");
    expect(claim(w, other, "alice")).toMatchObject({ status: 409, body: { error: "name_held" } });
    // The register page's check (D84) says the same, for the other account only.
    expect(w.names.freeFor("alice", i.x, "o2")).toBe(false);
    expect(w.names.freeFor("alice", i.x, "o1")).toBe(true);
    // Once the 30 days are over, the other account may have it.
    clock.s += DISCONNECT_HOLD_S + 24 * 3600;
    try { expect(w.names.freeFor("alice", i.x, "o2")).toBe(true); } finally { clock.s = TEST_NOW; }
  });

  it("D99: the account that held the name links the same key again and claims it at once", () => {
    const w = world(); const i = w.enroll("o1");
    named(w, i, "alice");
    expect(del(w, i).status).toBe(200);
    expect(claim(w, again(w, i, "o1"), "alice").status).toBe(200);
  });

  it("D99: a cloud upgraded with holds from before this has the owner column, and those holds stay the key's alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-names-old-"));
    const db = join(dir, "n.db");
    const old = new DatabaseSync(db);
    old.exec("CREATE TABLE name_holds (name TEXT PRIMARY KEY, instance_id TEXT NOT NULL, until INTEGER NOT NULL)");
    old.prepare("INSERT INTO name_holds (name, instance_id, until) VALUES (?, ?, ?)").run("alice", "key:K", TEST_NOW + DISCONNECT_HOLD_S);
    old.close();
    const registry = new Registry({ dbPath: db, nowMs: () => clock.s * 1000 });
    const names = new Names({ dbPath: db, registry, relayPublic: relay.publicKey, nowMs: () => clock.s * 1000 });
    expect(names.freeFor("alice", "K", "anyone")).toBe(true);
    expect(names.freeFor("alice", "L", "anyone")).toBe(false);
    const cols = (new DatabaseSync(db).prepare("PRAGMA table_info(name_holds)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain("owner");
  });

  it("answers an instance it doesn't have with its own body (unknown_instance), unlike a bad signature for one it has", () => {
    const w = world(); const i = w.enroll("o1");
    expect(del(w, i).status).toBe(200);
    expect(del(w, i)).toEqual({ status: 404, body: { error: "unknown_instance" } }); // already deleted
    expect(del(w, { ...i, id: "no_such_instance_id" })).toEqual({ status: 404, body: { error: "unknown_instance" } });
    const j = w.enroll("o2");
    expect(del(w, j, {}, SIGN_CLAIM)).toEqual({ status: 404, body: { error: "not_found" } }); // exists, wrong signature: the bare 404
  });

  it("free_name (orcie reset, whose key is deleted): another key can claim the name at once; without it the name is held", () => {
    const w = world(); const i = w.enroll("o1"), j = w.enroll("o1"), k = w.enroll("o1");
    named(w, i, "alice"); named(w, k, "bobby");
    expect(del(w, i, { free_name: true }).status).toBe(200);
    expect(claim(w, j, "alice").status).toBe(200);
    expect(del(w, k).status).toBe(200);
    expect(claim(w, w.enroll("o1"), "bobby")).toMatchObject({ status: 409, body: { error: "name_held" } });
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

describe("D99: the first name is approved at once; a rename waits for the owner", () => {
  /** Registered with `name` shown on the approve page (D84), approved now. */
  const enrollNamed = (w: ReturnType<typeof world>, owner: string, name: string) => {
    const k = generateKeyPairSync("ed25519");
    const s = w.registry.start(rawX(k.publicKey), "c", name);
    if (!s.ok) throw new Error("start");
    expect(w.registry.pending(s.requestId)).toMatchObject({ name });
    const a = w.registry.approve(s.requestId, owner);
    if (!a.ok) throw new Error("approve");
    return { id: a.instanceId, priv: k.privateKey, x: rawX(k.publicKey) };
  };
  const auto = (i: Inst, name: string) => ({ at: clock.s, kind: "claim.auto_approved", instanceId: i.id, name });

  it("the name the owner approved on the register page is active at once, with one audit line", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    const c = claim(w, i, "alice");
    expect(c.status).toBe(200);
    expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
    expect(w.names.audit()).toEqual([auto(i, "alice")]);
  });

  it("a first claim for any name, not only the page's, is active at once, with one audit line", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    const c = claim(w, i, "bobby");
    expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name: "bobby", name_changed: false } });
    expect(w.names.activeName(i.id)).toBe("bobby");
    expect(lookup(w, "bobby")).toMatchObject({ status: 200, body: { name: "bobby", instance_id: i.id } });
    expect(w.names.audit()).toEqual([auto(i, "bobby")]);
  });

  it("a registration with no name on its page: the first claim is active at once too", () => {
    const w = world(); const i = w.enroll("o1");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
    expect(w.names.audit()).toEqual([auto(i, "alice")]);
  });

  it("at any time: 31 minutes after the registration, and days later, the first claim is still active at once", () => {
    try {
      const w = world(); const i = enrollNamed(w, "o1", "alice"), j = w.enroll("o2");
      clock.s += 31 * 60; // past the old FIRST_NAME_S
      expect(poll(w, i, rid(claim(w, i, "alice")))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
      const first = auto(i, "alice");
      expect(w.names.audit()).toEqual([first]);
      clock.s += 5 * 24 * 3600;
      expect(poll(w, j, rid(claim(w, j, "bobby")))).toEqual({ status: 200, body: { name: "bobby", name_changed: false } });
      expect(w.names.audit()).toEqual([auto(j, "bobby"), first]);
    } finally { clock.s = TEST_NOW; }
  });

  it("a rename waits: an instance that holds a name and claims another gets 202, and no new audit line", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 200 });
    const r = claim(w, i, "bobby");
    expect(r.status).toBe(200);
    expect(poll(w, i, rid(r))).toEqual({ status: 202, body: { status: "waiting" } });
    expect(w.names.activeName(i.id)).toBe("alice");
    expect(w.names.pending(rid(r))).toMatchObject({ name: "bobby", instanceId: i.id });
    expect(w.names.audit()).toEqual([auto(i, "alice")]);
    // Also when the first name was not the page's, and also back to the page's name.
    const j = enrollNamed(w, "o2", "carol");
    expect(poll(w, j, rid(claim(w, j, "dave1")))).toMatchObject({ status: 200 });
    expect(poll(w, j, rid(claim(w, j, "carol")))).toEqual({ status: 202, body: { status: "waiting" } });
    expect(w.names.audit()).toEqual([auto(j, "dave1"), auto(i, "alice")]);
  });

  it("a revoked registration is not approved: its claim is the bare 404 and nothing is named or audited", () => {
    const w = world(); const i = enrollNamed(w, "o1", "alice");
    w.registry.revoke(i.id);
    expect(w.registry.instance(i.id)).toBeUndefined();
    expect(claim(w, i, "alice")).toEqual({ status: 404, body: { error: "not_found" } });
    expect(w.names.activeName(i.id)).toBeUndefined();
    expect(lookup(w, "alice").status).toBe(404);
    expect(w.names.audit()).toEqual([]);
  });

  it("taken, held, reserved and invalid names are still refused, and the pending-claim limit still applies, with no audit line", () => {
    const w = world(); const other = w.enroll("o2");
    expect(poll(w, other, rid(claim(w, other, "alice")))).toMatchObject({ status: 200 });
    const before = w.names.audit();
    expect(before).toEqual([auto(other, "alice")]);
    const i = enrollNamed(w, "o1", "alice");
    expect(claim(w, i, "alice")).toEqual({ status: 409, body: { error: "name_taken" } });
    expect(claim(w, i, "admin")).toEqual({ status: 400, body: { error: "name_reserved" } });
    expect(claim(w, i, "Bad_Name")).toEqual({ status: 400, body: { error: "name_invalid" } });
    expect(w.names.activeName(i.id)).toBeUndefined();
    // held: released by its old instance
    expect(w.names.release(other.id)).toBe("alice");
    const k = enrollNamed(w, "o3", "alice");
    expect(claim(w, k, "alice")).toEqual({ status: 409, body: { error: "name_held" } });
    expect(w.names.audit()).toEqual(before);
    // The limit on pending claims per instance: three pending renames, then the name is released, so the instance has no
    // row in `names` and its next claim would be a first name; the limit refuses it before auto-approval is reached.
    const m = w.enroll("o4"); const first = giveFirstName(w, m);
    const withFirst = w.names.audit();
    expect(withFirst).toEqual([auto(m, first), ...before]);
    for (const n of ["aaaa1", "aaaa2", "aaaa3"]) expect(poll(w, m, rid(claim(w, m, n)))).toMatchObject({ status: 202 });
    expect(w.names.release(m.id)).toBe(first);
    expect(claim(w, m, "zelda")).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(w.names.activeName(m.id)).toBeUndefined();
    expect(w.names.audit()).toEqual(withFirst);
  });

  it("after a release the hold rules still apply: another instance's first claim is refused; the same instance's claim waits", () => {
    try {
      const w = world(); const i = w.enroll("o1"), j = w.enroll("o2");
      expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 200 });
      expect(w.names.release(i.id)).toBe("alice");
      expect(w.names.activeName(i.id)).toBeUndefined();
      expect(claim(w, j, "alice")).toEqual({ status: 409, body: { error: "name_held" } });
      clock.s += HOLD_S - 5;
      expect(claim(w, j, "alice")).toEqual({ status: 409, body: { error: "name_held" } });
      expect(w.names.audit()).toEqual([{ ...auto(i, "alice"), at: TEST_NOW }]);
      // i once held a name: even its own released name is not a first name again (QA). Its hold doesn't refuse it; it waits.
      const back = claim(w, i, "alice");
      expect(poll(w, i, rid(back))).toMatchObject({ status: 202 });
      expect(w.names.audit()).toEqual([{ ...auto(i, "alice"), at: TEST_NOW }]);
      // Once the hold has run out, another instance's first claim is active at once.
      clock.s += 15;
      expect(poll(w, j, rid(claim(w, j, "alice")))).toEqual({ status: 200, body: { name: "alice", name_changed: false } });
      expect(w.names.audit()[0]).toEqual(auto(j, "alice"));
    } finally { clock.s = TEST_NOW; }
  });

  it("a registration that ever held a name gets no automatic name again: claim X, release X, claim Y waits (QA)", () => {
    const w = world(); const i = w.enroll("o1");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 200 });
    expect(w.names.release(i.id)).toBe("alice");
    const y = claim(w, i, "bobby");
    expect(poll(w, i, rid(y))).toMatchObject({ status: 202 });
    expect(w.names.activeName(i.id)).toBeUndefined();
    expect(w.names.audit().map((a) => a.name)).toEqual(["alice"]); // no claim.auto_approved for bobby
    // The owner can still approve it on /approve.
    expect(w.names.approve(rid(y), "o1")).toEqual({ ok: true, name: "bobby" });
  });

  it("a cloud upgraded with names already approved counts those registrations as named (no new automatic name)", () => {
    const w = world(); const i = w.enroll("o1");
    expect(poll(w, i, rid(claim(w, i, "alice")))).toMatchObject({ status: 200 });
    // As before the table existed: the record is gone, the `names` row stays; a restart seeds it again from `names`.
    const db = new DatabaseSync(join(w.dir, "n.db")); db.exec("DELETE FROM named_instances"); db.close();
    w.names.close();
    const again = new Names({ dbPath: join(w.dir, "n.db"), registry: w.registry, relayPublic: relay.publicKey, nowMs: () => clock.s * 1000 });
    try {
      again.release(i.id);
      const s = signed(i, claimBody(i, "bobby"));
      const c = again.claim(s.raw, s.sig);
      const p = signed(i, { instance_id: i.id, request_id: c.body["request_id"], nonce: nonce(), iat: clock.s });
      expect(again.complete(c.body["request_id"] as string, p.raw, p.sig)).toMatchObject({ status: 202 });
    } finally { again.close(); }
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
    giveFirstName(w, j);
    const k = enrollNamedFirst(w, "o3"); // both hold a name, so their claims below are renames
    const p1 = claim(w, k, "bobby"), p2 = claim(w, j, "bobby"); // both merely pending
    expect(poll(w, k, rid(p1))).toMatchObject({ status: 202 });
    expect(poll(w, j, rid(p2))).toMatchObject({ status: 202 });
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
  // D99: the instance's first name, approved at once.
  const own = (w: ReturnType<typeof world>, i: Inst, name: string) => { const c = claim(w, i, name); expect(poll(w, i, rid(c))).toEqual({ status: 200, body: { name, name_changed: false } }); };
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
