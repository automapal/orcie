// D98 cloud half: the invite mailbox and its limits, on the real Names/Registry/Invites, plus one run through the HTTP server.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { inviteRequestHeaders, inviteRequestMessage } from "@orcie/contract";
import { Invites, INVITES_PER_DAY, MAILBOX_CAP, INVITE_TTL_S, BLOCK_S } from "../src/invites.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

interface Party { id: string; key: KeyObject; name: string }
const iid = () => randomBytes(18).toString("base64url");
/**
 * The two mailbox-cap tests need MAILBOX_CAP distinct named senders (one open invite per pair), each a registered, approved
 * and named instance: about 800 SQLite commits. That is deterministic work, not a wait on timing: 15-18 s alone on a loaded
 * machine (load average 28) and past the 20 s default in a full run, measured 2026-12-17. Hence their own budget.
 */
const SLOW_MS = 60_000;

function world() {
  const c = makeCloud();
  let now = TEST_NOW;
  const db = join(c.dir, "cloud.db");
  const registry = new Registry({ dbPath: db, nowMs: () => now * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => now * 1000 });
  const invites = new Invites({ dbPath: db, registry, names, nowMs: () => now * 1000 });
  closers.push(() => { invites.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
  const party = (name: string): Party => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "t");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, `google:${name}`);
    if (!a.ok) throw new Error("approve");
    const raw = Buffer.from(JSON.stringify({ instance_id: a.instanceId, name, nonce: randomBytes(16).toString("base64url"), iat: now }));
    expect(names.claim(raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url")).status).toBe(200);
    return { id: a.instanceId, key: k.privateKey, name };
  };
  const headersFor = (p: Party, method: string, path: string, raw: Buffer) => {
    const parts = { iat: now, nonce: randomBytes(16).toString("base64url") };
    const sig = sign(null, inviteRequestMessage({ method, path, ...parts, body: raw }), p.key).toString("base64url");
    return inviteRequestHeaders(p.id, parts, sig);
  };
  const call = (p: Party, method: string, path: string, body?: unknown) => {
    const raw = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    return invites.handle({ method, path, raw, headers: headersFor(p, method, path, raw) });
  };
  const frame = (p: Party, to: string, kind: string, inviteId: string, payload: Record<string, unknown> = {}) => call(p, "POST", "/api/v1/invites", { to, kind, inviteId, payload });
  const mailbox = (p: Party) => call(p, "GET", "/api/v1/mailbox").body as { frames: Array<{ id: number; inviteId: string; kind: string; from: string; payload: unknown }>; ended: string[] };
  return { c, registry, names, invites, party, call, frame, mailbox, headersFor, advance: (s: number) => { now += s; }, now: () => now, db };
}

describe("D98 cloud invites", () => {
  it("relays the six frames in order, sender from authentication, and ends on ready", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    expect(w.frame(a, "beta", "invite", id, { commit: "c" }).status).toBe(202);
    expect(w.mailbox(b).frames).toMatchObject([{ inviteId: id, kind: "invite", from: "alpha", payload: { commit: "c" } }]);
    for (const [p, to, kind] of [[b, "alpha", "respond"], [a, "beta", "reveal"], [b, "alpha", "confirm"], [a, "beta", "ack"], [b, "alpha", "ready"]] as const) {
      expect(w.frame(p, to, kind, id).status).toBe(202);
    }
    expect(w.mailbox(a).frames.map((f) => f.kind)).toEqual(["respond", "confirm", "ready"]);
    expect(w.mailbox(b).frames.map((f) => f.kind)).toEqual(["invite", "reveal", "ack"]);
    expect(w.frame(a, "beta", "invite", iid()).status).toBe(202); // done frees the pair
  });

  it("direction per kind: the wrong side gets 403, a stranger gets 404", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"), x = w.party("gamma"); const id = iid();
    w.frame(a, "beta", "invite", id);
    expect(w.frame(a, "beta", "respond", id).status).toBe(403);
    w.frame(b, "alpha", "respond", id);
    expect(w.frame(b, "alpha", "reveal", id).status).toBe(403);
    expect(w.frame(x, "alpha", "reveal", id).status).toBe(404);
  });

  it("order: a kind must follow the last stored one, and an inviteId is used once", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id);
    expect(w.frame(b, "alpha", "confirm", id).status).toBe(409);
    expect(w.frame(a, "beta", "invite", id).body).toMatchObject({ error: "already_open" });
  });

  it("a declined invite reads as already_open to the sender, exactly like a live one", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id);
    const live = w.frame(a, "beta", "invite", iid());
    expect(w.call(b, "POST", `/api/v1/invites/${id}/decline`).status).toBe(200);
    const after = w.frame(a, "beta", "invite", iid());
    expect(after).toEqual(live);
    expect(after.body).toEqual({ error: "already_open" });
    // and a later frame from A that is out of order gets the live invite's answer; nothing is delivered
    expect(w.frame(a, "beta", "reveal", id).status).toBe(409);
    expect(w.mailbox(b).frames).toEqual([]);
    // B is told the invite ended; the decline is never in A's mailbox
    expect(w.frame(b, "alpha", "respond", id).status).toBe(409);
    expect(w.mailbox(a)).toEqual({ frames: [], ended: [] });
  });

  it("A gets the same answer for every frame kind whether B declined or just stayed quiet", () => {
    for (const declineAfter of [0, 1]) {
      // declineAfter 0: B declines straight after the invite; 1: B responds first and then declines
      const w = world(); const a = w.party("alpha"), b = w.party("beta"), a2 = w.party("gamma"), b2 = w.party("delta");
      const live = iid(), dec = iid();
      w.frame(a, "beta", "invite", dec); w.frame(a2, "delta", "invite", live);
      if (declineAfter) { w.frame(b, "alpha", "respond", dec); w.frame(b2, "gamma", "respond", live); }
      w.call(b, "POST", `/api/v1/invites/${dec}/decline`);
      const sa = (p: typeof a, to: string, id: string, kind: string) => { const r = w.frame(p, to, kind, id); return { status: r.status, body: r.body }; };
      for (const kind of ["ack", "reveal", "ack", "reveal"]) expect(sa(a, "beta", dec, kind)).toEqual(sa(a2, "delta", live, kind));
      expect(w.mailbox(b).frames.filter((f) => f.inviteId === dec && f.kind !== "invite" && f.kind !== "respond")).toEqual([]);
    }
  });

  it("the mailbox cap applies to later frames too, not only the first", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id); w.frame(b, "alpha", "respond", id);
    for (let i = 0; i < MAILBOX_CAP - 1; i++) expect(w.frame(w.party(`filler-${i}`), "beta", "invite", iid()).status).toBe(202);
    expect(w.frame(a, "beta", "reveal", id)).toMatchObject({ status: 429, body: { error: "mailbox_full" } });
  }, SLOW_MS);

  it("an instance that lost its name can no longer send frames, even on an invite already open", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id); w.frame(b, "alpha", "respond", id);
    expect(w.names.release(b.id)).toBeDefined();
    expect(w.frame(b, "alpha", "confirm", id)).toMatchObject({ status: 403, body: { error: "no_name" } });
  });

  it("the decline call works for the receiver only, once", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id);
    expect(w.call(a, "POST", `/api/v1/invites/${id}/decline`).status).toBe(404);
    expect(w.call(b, "POST", `/api/v1/invites/${id}/decline`).status).toBe(200);
    expect(w.call(b, "POST", `/api/v1/invites/${id}/decline`).status).toBe(409);
  });

  it("three declines from one sender to one receiver block that pair for 30 days, and only that pair", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"), c = w.party("gamma");
    for (let i = 0; i < 3; i++) {
      const id = iid();
      expect(w.frame(a, "beta", "invite", id).status).toBe(202);
      w.call(b, "POST", `/api/v1/invites/${id}/decline`);
      w.call(a, "DELETE", `/api/v1/invites/${id}`); // the sender cancels to try again
      w.advance(60);
    }
    expect(w.frame(a, "beta", "invite", iid()).body).toEqual({ error: "invite_blocked" });
    expect(w.frame(a, "gamma", "invite", iid()).status).toBe(202); // another receiver is unaffected
    expect(w.frame(b, "alpha", "invite", iid()).status).toBe(202); // and so is the other direction
    void c;
    w.advance(BLOCK_S);
    expect(w.frame(a, "beta", "invite", iid()).status).not.toBe(409);
  });

  it("cancel frees the slot, is not a decline, and tells B", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id); w.frame(b, "alpha", "respond", id);
    expect(w.call(b, "DELETE", `/api/v1/invites/${id}`).status).toBe(404);
    expect(w.call(a, "DELETE", `/api/v1/invites/${id}`).status).toBe(200);
    expect(w.mailbox(b)).toMatchObject({ ended: [id], frames: [] });
    expect(w.mailbox(b).ended).toEqual([]); // told once
    expect(w.frame(b, "alpha", "confirm", id).body).toEqual({ error: "invite_ended" }); // an Accept after a cancel
    expect(w.call(b, "POST", `/api/v1/invites/${id}/decline`).status).toBe(409);
    for (let i = 0; i < 4; i++) { const n = iid(); expect(w.frame(a, "beta", "invite", n).status).toBe(202); w.call(a, "DELETE", `/api/v1/invites/${n}`); }
  });

  it("20 invites a day per sender; refused attempts count too", () => {
    const w = world(); const a = w.party("alpha"); w.party("beta");
    for (let i = 0; i < 10; i++) expect(w.frame(a, "nobody", "invite", iid()).body).toEqual({ error: "name_unknown" });
    for (let i = 0; i < 10; i++) expect(w.frame(a, "alpha", "invite", iid()).body).toEqual({ error: "self_invite" });
    expect(INVITES_PER_DAY).toBe(20);
    expect(w.frame(a, "beta", "invite", iid()).body).toEqual({ error: "daily_cap" }); // its own code, never the per-instance 429's `rate_limited`
    w.advance(24 * 3600 + 1);
    expect(w.frame(a, "beta", "invite", iid()).status).toBe(202);
  });

  it("a full mailbox refuses the new frame and keeps the old ones", () => {
    const w = world(); const b = w.party("beta");
    const ids: string[] = [];
    for (let i = 0; i < MAILBOX_CAP; i++) { const id = iid(); ids.push(id); expect(w.frame(w.party(`sender-${i}`), "beta", "invite", id).status).toBe(202); }
    const late = w.frame(w.party("late-sender"), "beta", "invite", iid());
    expect(late).toMatchObject({ status: 429, body: { error: "mailbox_full" } });
    expect(w.mailbox(b).frames.map((f) => f.inviteId)).toEqual(ids.slice(0, 100)); // the oldest are all still there
    const first = w.mailbox(b).frames.map((f) => f.id);
    w.call(b, "POST", "/api/v1/mailbox/received", { ids: first });
    expect(w.frame(w.party("after-room"), "beta", "invite", iid()).status).toBe(202); // room again once stored frames are acknowledged
  }, SLOW_MS);

  it("received removes only the caller's own frames; invites expire after 7 days with their frames", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"); const id = iid();
    w.frame(a, "beta", "invite", id);
    const [f] = w.mailbox(b).frames;
    expect(w.call(a, "POST", "/api/v1/mailbox/received", { ids: [f!.id] }).status).toBe(200);
    expect(w.mailbox(b).frames).toHaveLength(1);
    expect(w.call(b, "POST", "/api/v1/mailbox/received", { ids: [f!.id] }).status).toBe(200);
    expect(w.mailbox(b).frames).toHaveLength(0);
    w.frame(b, "alpha", "respond", id);
    w.advance(INVITE_TTL_S + 1);
    expect(w.mailbox(a).frames).toEqual([]);
    expect(w.frame(b, "alpha", "confirm", id).status).toBe(404);
    expect(w.frame(a, "beta", "invite", iid()).status).toBe(202);
  });

  it("requests need a live instance key: a bad signature, a replay, a stale iat and a revoked instance are refused", () => {
    const w = world(); const a = w.party("alpha"); w.party("beta");
    const raw = Buffer.from(JSON.stringify({ to: "beta", kind: "invite", inviteId: iid(), payload: {} }));
    const h = w.headersFor(a, "POST", "/api/v1/invites", raw);
    expect(w.invites.handle({ method: "POST", path: "/api/v1/invites", raw, headers: h }).status).toBe(202);
    expect(w.invites.handle({ method: "POST", path: "/api/v1/invites", raw, headers: h }).status).toBe(401); // replay
    const forged = w.headersFor(a, "POST", "/api/v1/invites", raw);
    expect(w.invites.handle({ method: "POST", path: "/api/v1/mailbox/received", raw, headers: forged }).status).toBe(401); // signed for another path
    const old = w.headersFor(a, "POST", "/api/v1/invites", raw); w.advance(120);
    expect(w.invites.handle({ method: "POST", path: "/api/v1/invites", raw, headers: old }).status).toBe(400);
    w.registry.remove(a.id);
    expect(w.call(a, "GET", "/api/v1/mailbox").status).toBe(401);
  });

  it("payload cap: over 2 KB is refused; the cloud stores the payload as given", () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta");
    expect(w.frame(a, "beta", "invite", iid(), { x: "y".repeat(2100) }).status).toBe(413);
    expect(w.frame(a, "beta", "invite", iid(), { commit: "z" }).status).toBe(202);
    expect(w.mailbox(b).frames[0]!.payload).toEqual({ commit: "z" });
  });

  it("through the HTTP server: a signed frame reaches the other instance's mailbox", async () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta");
    const { server } = createCloudServer({ store: w.c.store, registry: w.registry, names: w.names, invites: w.invites, nowMs: () => w.now() * 1000 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    closers.push(() => { server.close(); server.closeAllConnections(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const raw = Buffer.from(JSON.stringify({ to: "beta", kind: "invite", inviteId: iid(), payload: { commit: "c" } }));
    const post = await fetch(`${base}/api/v1/invites`, { method: "POST", body: raw, headers: w.headersFor(a, "POST", "/api/v1/invites", raw) });
    expect(post.status).toBe(202);
    const get = await fetch(`${base}/api/v1/mailbox`, { headers: w.headersFor(b, "GET", "/api/v1/mailbox", Buffer.alloc(0)) });
    expect(get.status).toBe(200);
    expect((await get.json() as { frames: Array<{ kind: string }> }).frames[0]!.kind).toBe("invite");
    expect((await fetch(`${base}/api/v1/mailbox`)).status).toBe(401);
  });
  it("signed calls are limited per instance, not per address: many Orcies behind one address, and a forger spends nobody's budget", async () => {
    const w = world(); const a = w.party("alpha"), b = w.party("beta"), c = w.party("gamma");
    const { server } = createCloudServer({ store: w.c.store, registry: w.registry, names: w.names, invites: w.invites, nowMs: () => w.now() * 1000, ratePerMinute: 5, instancePerMinute: 4 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    closers.push(() => { server.close(); server.closeAllConnections(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const poll = (p: Party) => fetch(`${base}/api/v1/mailbox`, { headers: w.headersFor(p, "GET", "/api/v1/mailbox", Buffer.alloc(0)) });
    // Unsigned requests naming alpha, from the same address, use up nobody's instance budget.
    for (let i = 0; i < 10; i++) expect((await fetch(`${base}/api/v1/mailbox`, { headers: { "orcie-instance-id": a.id } })).status).toBe(401);
    // Three Orcies behind this address make 12 signed calls, more than the per-address 5 a minute that used to apply.
    for (const p of [a, b, c]) for (let i = 0; i < 4; i++) expect((await poll(p)).status).toBe(200);
    // The fifth call of one instance is its own 429, with retry-after (`rate_limited`, which the instance reads as busy; the daily cap answers `daily_cap`).
    const over = await poll(a);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    // A minute on, alpha is served again.
    w.advance(61);
    expect((await poll(a)).status).toBe(200);
  });

  it("the public name statement has its own per-address limit, above the general one", async () => {
    const w = world(); w.party("alpha");
    const { server } = createCloudServer({ store: w.c.store, registry: w.registry, names: w.names, invites: w.invites, nowMs: () => w.now() * 1000, ratePerMinute: 5 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    closers.push(() => { server.close(); server.closeAllConnections(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (let i = 0; i < 20; i++) expect((await fetch(`${base}/api/v1/names/alpha/statement`)).status).not.toBe(429);
    // Other public routes stay on the general limit.
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await fetch(`${base}/api/v1/name-check?name=zzz`)).status);
    expect(codes).toContain(429);
  });
});
