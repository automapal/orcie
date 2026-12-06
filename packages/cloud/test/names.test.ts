// C1 names at the cloud: claim, completion, the relay's lookup and the 30-day hold, over HTTP.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HOLD_S, NameStore } from "../src/names.js";
import { createCloudServer, LABEL_CLAIM, LABEL_LOOKUP } from "../src/server.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

let now = TEST_NOW;
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0)) f(); now = TEST_NOW; });

async function boot() {
  const c = makeCloud();
  // The C0 registry's view, as main.ts passes it: an active instance's key and owner; a revoked one is gone.
  const reg = new Map<string, { publicKey: string; owner: string }>();
  const names = new NameStore({ dbPath: join(c.dir, "names.db"), nowS: () => now, instances: (id) => reg.get(id) });
  const relay = generateKeyPairSync("ed25519");
  const { server } = createCloudServer({ store: c.store, names, relayKey: relay.publicKey, nowMs: () => now * 1000, publicOrigin: "https://orcie.automapal.com" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); names.close(); c.store.close(); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, names, relay, reg };
}
function instance(t: Awaited<ReturnType<typeof boot>>, id: string, owner = "owner-a") {
  const k = generateKeyPairSync("ed25519");
  t.reg.set(id, { publicKey: rawX(k.publicKey), owner });
  const post = (path: string, extra: Record<string, unknown> = {}, o: { key?: KeyObject; iat?: number; nonce?: string; label?: string } = {}) => {
    const body = JSON.stringify({ instance_id: id, nonce: o.nonce ?? randomBytes(16).toString("base64url"), iat: o.iat ?? now, ...extra });
    const sig = sign(null, Buffer.from((o.label ?? LABEL_CLAIM) + body), o.key ?? k.privateKey).toString("base64url");
    return fetch(`${t.base}${path}`, { method: "POST", headers: { "content-type": "application/json", "orcie-instance-signature": sig }, body });
  };
  const claim = async (name: string) => { const r = await post("/api/v1/names", { name }); return { status: r.status, body: await r.json() as Record<string, string> }; };
  const complete = async (rid: string) => { const r = await post(`/api/v1/names/${rid}/complete`); return { status: r.status, body: await r.json() as Record<string, string> }; };
  return { k, post, claim, complete, id };
}
const lookup = (t: Awaited<ReturnType<typeof boot>>, name: string, o: { key?: KeyObject; iat?: number } = {}) => {
  const iat = o.iat ?? now;
  return fetch(`${t.base}/api/v1/names/${name}`, { headers: { "orcie-relay-iat": String(iat), "orcie-relay-signature": sign(null, Buffer.from(`${LABEL_LOOKUP}${name}\n${iat}`), o.key ?? t.relay.privateKey).toString("base64url") } });
};

describe("C1 names at the cloud", () => {
  it("claim, waiting, approve, the name; then the relay's lookup returns the instance and its key", async () => {
    const t = await boot(); const a = instance(t, "inst_a");
    const c = await a.claim("steven");
    expect(c.status).toBe(200);
    expect(c.body["approve_url"]).toBe(`https://orcie.automapal.com/approve?purpose=name&request=${c.body["request_id"]}`);
    expect((await a.complete(c.body["request_id"]!)).status).toBe(202);
    expect((await lookup(t, "steven")).status).toBe(404); // not until approved
    t.names.decide(c.body["request_id"]!, true);
    expect(await a.complete(c.body["request_id"]!)).toEqual({ status: 200, body: { name: "steven", name_changed: false } });
    const l = await lookup(t, "steven");
    expect(await l.json()).toEqual({ name: "steven", instance_id: "inst_a", public_key: rawX(a.k.publicKey), revoked: false });
  });
  it("name rules from the contract: name_invalid, name_reserved (400); a taken name 409", async () => {
    const t = await boot(); const a = instance(t, "inst_a"); const b = instance(t, "inst_b", "owner-b");
    expect((await a.claim("ab")).body).toEqual({ error: "name_invalid" });
    expect((await a.claim("-ann")).body).toEqual({ error: "name_invalid" });
    expect((await a.claim("www")).body).toEqual({ error: "name_reserved" });
    const c = await a.claim("ann"); t.names.decide(c.body["request_id"]!, true); await a.complete(c.body["request_id"]!);
    expect(await b.claim("ann")).toEqual({ status: 409, body: { error: "name_taken" } });
  });
  it("a bad signature, a signature for another purpose, an old iat, a reused nonce, an unknown instance: 404, no detail", async () => {
    const t = await boot(); const a = instance(t, "inst_a");
    expect((await a.post("/api/v1/names", { name: "ann" }, { key: generateKeyPairSync("ed25519").privateKey })).status).toBe(404);
    expect((await a.post("/api/v1/names", { name: "ann" }, { label: "orcie-c0-exchange\n" })).status).toBe(404);
    expect((await a.post("/api/v1/names", { name: "ann" }, { iat: now - 31 })).status).toBe(404);
    expect((await a.post("/api/v1/names", { name: "ann" }, { nonce: "n".repeat(16) })).status).toBe(200);
    expect((await a.post("/api/v1/names", { name: "ann" }, { nonce: "n".repeat(16) })).status).toBe(404);
    t.reg.delete("inst_a"); // revoked in the registry
    expect((await a.claim("bob")).status).toBe(404);
  });
  it("only the instance that claimed gets an answer on completion; a refused claim is 403", async () => {
    const t = await boot(); const a = instance(t, "inst_a"); const b = instance(t, "inst_b", "owner-b");
    const c = await a.claim("ann");
    expect((await b.complete(c.body["request_id"]!)).status).toBe(404);
    expect((await a.complete("nr_" + "x".repeat(24))).status).toBe(404);
    t.names.decide(c.body["request_id"]!, false);
    expect((await a.complete(c.body["request_id"]!)).status).toBe(403);
  });
  it("first come, first served: two approved claims, the second gets name_taken at completion", async () => {
    const t = await boot(); const a = instance(t, "inst_a"); const b = instance(t, "inst_b", "owner-b");
    const ca = await a.claim("ann"), cb = await b.claim("ann");
    t.names.decide(ca.body["request_id"]!, true); t.names.decide(cb.body["request_id"]!, true);
    expect((await a.complete(ca.body["request_id"]!)).status).toBe(200);
    expect(await b.complete(cb.body["request_id"]!)).toEqual({ status: 409, body: { error: "name_taken" } });
  });
  it("renaming releases the old name, held 30 days for its owner only; then anyone may have it", async () => {
    const t = await boot(); const a = instance(t, "inst_a"); const b = instance(t, "inst_b", "owner-b"); const a2 = instance(t, "inst_a2", "owner-a");
    const take = async (i: typeof a, n: string) => { const c = await i.claim(n); if (c.status !== 200) return c; t.names.decide(c.body["request_id"]!, true); return i.complete(c.body["request_id"]!); };
    await take(a, "ann");
    expect((await take(a, "anna")).body).toEqual({ name: "anna", name_changed: true });
    expect((await lookup(t, "ann")).status).toBe(404); // stops resolving at once
    expect((await b.claim("ann")).body).toEqual({ error: "name_taken" }); // held for owner-a
    expect((await take(a2, "ann")).body).toEqual({ name: "ann", name_changed: false }); // the same owner's other machine may
    now += HOLD_S + 1;
    t.names.release("ann");
    expect((await b.claim("ann")).status).toBe(409);
  });
  it("an approval the hold overtook is refused at completion with name_held", async () => {
    const t = await boot(); const a = instance(t, "inst_a"); const b = instance(t, "inst_b", "owner-b");
    const cb = await b.claim("ann"); // b's claim waits for its owner...
    const ca = await a.claim("ann"); t.names.decide(ca.body["request_id"]!, true); await a.complete(ca.body["request_id"]!); // ...a gets there first
    const cr = await a.claim("anna"); t.names.decide(cr.body["request_id"]!, true); await a.complete(cr.body["request_id"]!); // a renames: "ann" is held for owner-a
    t.names.decide(cb.body["request_id"]!, true); // b's owner approves late
    expect(await b.complete(cb.body["request_id"]!)).toEqual({ status: 409, body: { error: "name_held" } });
  });
  it("the lookup: only the pinned relay key, iat within 30 s; revoked shows as revoked", async () => {
    const t = await boot(); const a = instance(t, "inst_a");
    const c = await a.claim("ann"); t.names.decide(c.body["request_id"]!, true); await a.complete(c.body["request_id"]!);
    expect((await lookup(t, "ann", { key: a.k.privateKey })).status).toBe(404);
    expect((await lookup(t, "ann", { iat: now - 31 })).status).toBe(404);
    expect((await fetch(`${t.base}/api/v1/names/ann`)).status).toBe(404);
    t.names.revoke("ann");
    expect(((await (await lookup(t, "ann")).json()) as { revoked: boolean }).revoked).toBe(true);
    // an instance revoked in the C0 registry: its name reads as revoked too
    const b = instance(t, "inst_b", "owner-b");
    const cb = await b.claim("bob"); t.names.decide(cb.body["request_id"]!, true); await b.complete(cb.body["request_id"]!);
    t.reg.delete("inst_b");
    expect(((await (await lookup(t, "bob")).json()) as { revoked: boolean }).revoked).toBe(true);
  });
  it("/approve refuses every approval until the cloud's Google step exists", async () => {
    const t = await boot();
    expect((await fetch(`${t.base}/approve?purpose=name&request=x`)).status).toBe(404);
  });
});
