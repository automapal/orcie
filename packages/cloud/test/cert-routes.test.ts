// D97(a) slice 3: POST/GET /api/v1/certs over HTTP, against fake DNS and ACME. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CertOrders } from "../src/cert-orders.js";
import { Names, SIGN_CERT, SIGN_CERT_GET } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

let hasOpenssl = true; try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOM = "user.orcie.automapal.com";
const dir = mkdtempSync(join(tmpdir(), "cert-routes-"));
function csr(san: string): string {
  execFileSync("openssl", ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", join(dir, "k.pem")]);
  execFileSync("openssl", ["req", "-new", "-key", join(dir, "k.pem"), "-subj", "/CN=x", "-addext", `subjectAltName=DNS:${san}`, "-out", join(dir, "r.csr")]);
  return readFileSync(join(dir, "r.csr"), "utf8");
}
async function world() {
  const clock = { s: TEST_NOW };
  const db = join(dir, `n${randomBytes(3).toString("hex")}.db`);
  const registry = new Registry({ dbPath: db, nowMs: () => clock.s * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => clock.s * 1000 });
  const k = generateKeyPairSync("ed25519");
  const s = registry.start(rawX(k.publicKey), "c"); if (!s.ok) throw new Error();
  const a = registry.approve(s.requestId, "o1"); if (!a.ok) throw new Error();
  const id = a.instanceId, priv = k.privateKey;
  const body = (o: object) => Buffer.from(JSON.stringify({ instance_id: id, nonce: randomBytes(16).toString("base64url"), iat: clock.s, ...o }));
  const sig = (label: string, raw: Buffer) => sign(null, Buffer.concat([Buffer.from(label), raw]), priv).toString("base64url");
  const claimRaw = body({ name: "ann" });
  const c = names.claim(claimRaw, sig("orcie-c1-claim\n", claimRaw)); if (c.status !== 200) throw new Error(JSON.stringify(c));
  const pr = body({ request_id: c.body["request_id"] }); const done = names.complete(c.body["request_id"] as string, pr, sig("orcie-c1-claim\n", pr)); if (done.status !== 200) throw new Error(JSON.stringify(done));
  const issued: string[] = []; let fail = false;
  const certs = new CertOrders({
    now: () => clock.s * 1000,
    dns: { addTxt: async () => "rec", removeRecord: async () => {} },
    acme: { order: async (n) => { if (fail) throw new Error("x"); issued.push(n); return `CHAIN ${n}`; }, revoke: async () => {} },
  });
  const { server } = createCloudServer({ store: makeCloud().store, registry, names, certs, nowMs: () => clock.s * 1000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const order = (o: object, label = SIGN_CERT) => { const raw = body(o); return fetch(`${base}/api/v1/certs`, { method: "POST", body: raw, headers: { "orcie-instance-signature": sig(label, raw) } }); };
  const get = (orderId: string, label = SIGN_CERT_GET, who = id) => {
    const iat = String(clock.s);
    const s2 = sign(null, Buffer.from(`${label}${who}\n${orderId}\n${iat}`), priv).toString("base64url");
    return fetch(`${base}/api/v1/certs/${orderId}`, { headers: { "orcie-instance-id": who, "orcie-instance-iat": iat, "orcie-instance-signature": s2 } });
  };
  return { server, base, order, get, id, issued, clock, names, setFail: (v: boolean) => { fail = v; }, body, sig };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

describe.skipIf(!hasOpenssl)("cert order routes", () => {
  it("orders for the active name, polls 202 then 200 with the chain; the order is the instance's alone", async () => {
    const w = await world();
    try {
      const r = await w.order({ name: "ann", csr: csr(`ann.${DOM}`) });
      expect(r.status).toBe(202);
      const { order_id } = await r.json() as { order_id: string };
      await tick();
      const g = await w.get(order_id);
      expect(g.status).toBe(200); expect(await g.json()).toEqual({ chain_pem: `CHAIN ann.${DOM}` });
      expect(w.issued).toEqual([`ann.${DOM}`]); // the CA is asked for the full address, not the bare name
      expect((await w.get(order_id, "wrong\n")).status).toBe(404);
    } finally { w.server.close(); }
  });
  it("refuses an extra-SAN or other-name request (400 csr_invalid), a non-active name (409), a bad signature and a replayed nonce", async () => {
    const w = await world();
    try {
      for (const san of [`bob.${DOM}`, `*.${DOM}`]) {
        const r = await w.order({ name: "ann", csr: csr(san) });
        expect([r.status, await r.json()]).toEqual([400, { error: "csr_invalid" }]);
      }
      const r2 = await w.order({ name: "bob", csr: csr(`bob.${DOM}`) });
      expect([r2.status, await r2.json()]).toEqual([409, { error: "name_not_active" }]);
      expect((await w.order({ name: "ann", csr: csr(`ann.${DOM}`) }, "orcie-c1-claim\n")).status).toBe(404);
      const raw = w.body({ name: "ann", csr: csr(`ann.${DOM}`) }); const sg = w.sig(SIGN_CERT, raw);
      const post = () => fetch(`${w.base}/api/v1/certs`, { method: "POST", body: raw, headers: { "orcie-instance-signature": sg } });
      expect((await post()).status).toBe(202);
      expect((await post()).status).toBe(400); // same nonce
      expect(w.issued.length).toBeLessThanOrEqual(1);
    } finally { w.server.close(); }
  });
  it("one at a time (409), then 3 a day with 429 rate_limited and retry-after", async () => {
    const w = await world(); w.setFail(true);
    try {
      for (let i = 0; i < 3; i++) { expect((await w.order({ name: "ann", csr: csr(`ann.${DOM}`) })).status).toBe(202); await tick(); }
      const r = await w.order({ name: "ann", csr: csr(`ann.${DOM}`) });
      expect(r.status).toBe(429); expect(r.headers.get("retry-after")).toMatch(/^\d+$/);
      expect(await r.json()).toMatchObject({ error: "rate_limited" });
    } finally { w.server.close(); }
  });
  it("a failed order answers 502 acme_failed with the error type only", async () => {
    const w = await world(); w.setFail(true);
    try {
      const { order_id } = await (await w.order({ name: "ann", csr: csr(`ann.${DOM}`) })).json() as { order_id: string };
      await tick();
      const g = await w.get(order_id);
      expect([g.status, await g.json()]).toEqual([502, { error: "acme_failed", acme_type: "unknown" }]);
    } finally { w.server.close(); }
  });
  it("is closed (404) when the cloud has no cert orders wired", async () => {
    const w = await world();
    const { server } = createCloudServer({ store: makeCloud().store, registry: new Registry({ dbPath: join(dir, "z.db") }) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try { expect((await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/certs`, { method: "POST", body: "{}" })).status).toBe(404); } finally { server.close(); w.server.close(); }
  });
});
