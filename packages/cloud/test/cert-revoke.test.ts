// D97(a) slice 3: a name's certificate is revoked when the name stops being the instance's: rename, release, signed delete, instance revoke.
// Author: automapal-backend-dev-2.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Names, SIGN_CLAIM, SIGN_DELETE } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { rawX, TEST_NOW } from "./helpers.js";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "cert-revoke-")), db = join(dir, "n.db"), gone: string[] = [];
  const registry = new Registry({ dbPath: db, nowMs: () => TEST_NOW * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => TEST_NOW * 1000, onNameGone: (n) => gone.push(n) });
  registry.onRevoke = (id) => names.instanceRevoked(id);
  const k = generateKeyPairSync("ed25519");
  const s = registry.start(rawX(k.publicKey), "c"); if (!s.ok) throw new Error();
  const a = registry.approve(s.requestId, "o1"); if (!a.ok) throw new Error();
  const id = a.instanceId;
  const post = (label: string, o: object) => { const raw = Buffer.from(JSON.stringify({ instance_id: id, nonce: randomBytes(16).toString("base64url"), iat: TEST_NOW, ...o })); return { raw, sig: sign(null, Buffer.concat([Buffer.from(label), raw]), k.privateKey).toString("base64url") }; };
  const take = (name: string) => { const c = post(SIGN_CLAIM, { name }); const r = names.claim(c.raw, c.sig); const p = post(SIGN_CLAIM, { request_id: r.body["request_id"] }); return { r, done: names.complete(r.body["request_id"] as string, p.raw, p.sig) }; };
  return { names, registry, id, gone, post, take };
}

describe("certificate revoke hooks", () => {
  it("first name: nothing gone; a rename (after the owner approves) reports the old name", () => {
    const w = world(); w.take("ann"); expect(w.gone).toEqual([]);
    const c = w.post(SIGN_CLAIM, { name: "bob" }); const r = w.names.claim(c.raw, c.sig);
    expect(w.names.approve(r.body["request_id"] as string, "o1")).toEqual({ ok: true, name: "bob" });
    expect(w.gone).toEqual(["ann"]);
  });
  it("release, the signed delete and an instance revoke each report the name", () => {
    const a = world(); a.take("ann"); expect(a.names.release(a.id)).toBe("ann"); expect(a.gone).toEqual(["ann"]);
    const b = world(); b.take("ann"); const d = b.post(SIGN_DELETE, {}); expect(b.names.deleteInstance(d.raw, d.sig).status).toBe(200); expect(b.gone).toEqual(["ann"]);
    const c = world(); c.take("ann"); expect(c.registry.revoke(c.id)).toBe(true); expect(c.gone).toEqual(["ann"]);
  });
  it("a hook that throws doesn't undo the release", () => {
    const w = world(); w.take("ann");
    (w.names as unknown as { o: { onNameGone: () => void } }).o.onNameGone = () => { throw new Error("x"); };
    expect(w.names.release(w.id)).toBe("ann"); expect(w.names.activeName(w.id)).toBeUndefined();
  });
});
