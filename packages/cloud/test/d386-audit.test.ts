// #386 audit (Q40, "orcie reset releases the cloud name"), the cloud's half: what the signed delete with free_name does to the
// name. The Mac's half (reset's order, the client, the --offline text) is packages/server/test/ops/d386-audit.test.ts.
// Author: [automapal-orcie-be]
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DISCONNECT_HOLD_S, Names, SIGN_CLAIM, SIGN_DELETE } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { rawX, TEST_NOW, testDir } from "./helpers.js";

const clock = { s: TEST_NOW };
function world() {
  clock.s = TEST_NOW;
  const db = join(testDir("orcie-d386-"), "n.db"), gone: string[] = [];
  const registry = new Registry({ dbPath: db, nowMs: () => clock.s * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => clock.s * 1000, onNameGone: (n) => gone.push(n) });
  const enroll = (owner = "o1") => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "c"); if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, owner); if (!a.ok) throw new Error("approve");
    return { id: a.instanceId, priv: k.privateKey, x: rawX(k.publicKey), owner };
  };
  type Inst = ReturnType<typeof enroll>;
  const post = (i: { id: string; priv: KeyObject }, label: string, o: object = {}) => {
    const raw = Buffer.from(JSON.stringify({ instance_id: i.id, nonce: randomBytes(16).toString("base64url"), iat: clock.s, ...o }));
    return { raw, sig: sign(null, Buffer.concat([Buffer.from(label), raw]), i.priv).toString("base64url") };
  };
  const take = (i: Inst, name: string) => {
    const c = post(i, SIGN_CLAIM, { name }); const r = names.claim(c.raw, c.sig);
    if (r.status !== 200) return r;
    const p = post(i, SIGN_CLAIM, { request_id: r.body["request_id"] });
    return names.complete(r.body["request_id"] as string, p.raw, p.sig);
  };
  const del = (i: Inst, o: object = {}) => { const d = post(i, SIGN_DELETE, o); return names.deleteInstance(d.raw, d.sig); };
  return { registry, names, enroll, take, del, gone };
}

describe("#386 audit: the cloud side of orcie reset's name release", () => {
  it("(1) a delete with free_name frees the name at once: a fresh install (a new key, same or another machine) gets it", () => {
    const w = world(); const old = w.enroll(); w.take(old, "alice");
    expect(w.names.activeName(old.id)).toBe("alice");
    expect(w.del(old, { free_name: true })).toMatchObject({ status: 200 });
    const again = w.enroll(); // orcie setup after the reset: a new server key, so a new instance
    expect(w.names.availability("alice", again.x)).toEqual({ available: true });
    expect(w.names.freeFor("alice", again.x)).toBe(true);
    expect(w.names.availability("alice", w.enroll("o2").x)).toEqual({ available: true }); // nor held for the old account
    w.take(again, "alice");
    expect(w.names.activeName(again.id)).toBe("alice");
    expect(w.registry.instanceAny(old.id)).toBeUndefined(); // the registration is gone too, not just the name
  });

  it("(2) without free_name (Disconnect, which keeps the key) the name is still held 30 days for that key only", () => {
    const w = world(); const i = w.enroll(); w.take(i, "bobby");
    expect(w.del(i).status).toBe(200);
    expect(w.names.availability("bobby", w.enroll().x)).toEqual({ available: false, reason: "held" });
    expect(w.names.freeFor("bobby", i.x)).toBe(true);
    clock.s += DISCONNECT_HOLD_S + 1;
    expect(w.names.availability("bobby", w.enroll().x)).toEqual({ available: true });
  });

  it("(3) the release reports the name gone, and the cloud's wiring revokes both its certificates (public and home network)", () => {
    const w = world(); const i = w.enroll(); w.take(i, "carol");
    expect(w.del(i, { free_name: true }).status).toBe(200);
    expect(w.gone).toEqual(["carol"]);
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    const hook = /onNameGone:\s*\(n\)\s*=>\s*\{([^\n]*)/.exec(main)?.[1] ?? "";
    expect(hook).toContain("revokeName(`${n}.${cfg.nameDomain}`)");
    expect(hook).toContain("revokeName(`${n}.${LAN_DOMAIN}`)");
  });

  it("(4) what --offline leaves: a name the cloud was never told about stays that instance's past 30 days, until the account releases it", () => {
    // The fact the Mac's --offline text must match (server audit (4)): nothing expires a registered instance's name.
    const w = world(); const i = w.enroll(); w.take(i, "dave");
    clock.s += DISCONNECT_HOLD_S + 24 * 3600;
    expect(w.names.activeName(i.id)).toBe("dave");
    expect(w.names.availability("dave", w.enroll().x)).toEqual({ available: false, reason: "taken" });
    // #387: the signed-in account can still release (or unlink) it from the account page without the deleted key.
    expect(w.names.releaseFor(i.owner, i.id)).toEqual({ ok: true, name: "dave" });
    expect(w.names.activeName(i.id)).toBeUndefined();
    expect(w.gone).toEqual(["dave"]);
  });
});
