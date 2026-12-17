// D97(a) slice 3: POST/GET /api/v1/certs over HTTP, against fake DNS and ACME. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CertOrders } from "../src/cert-orders.js";
import { LAN_STALE_S, lanDns, lanSweep } from "../src/lan-dns.js";
import { LAN_DOMAIN, Names, privateV4, SIGN_CERT, SIGN_CERT_GET, SIGN_LAN_ADDRESS } from "../src/names.js";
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
async function world(o: { lan?: boolean; weekFull?: boolean } = {}) {
  const clock = { s: TEST_NOW };
  const db = join(dir, `n${randomBytes(3).toString("hex")}.db`);
  const registry = new Registry({ dbPath: db, nowMs: () => clock.s * 1000 });
  const names = new Names({ dbPath: db, registry, nowMs: () => clock.s * 1000, relayPublic: generateKeyPairSync("ed25519").publicKey });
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
  // D144: `weekFull` starts with the week's 40 first certificates already spent (an hour ago), so a first order is queued.
  const certDb = o.weekFull ? join(dir, `c${randomBytes(3).toString("hex")}.db`) : undefined;
  if (certDb) {
    const pre = new CertOrders({ dbPath: certDb, dns: { addTxt: async () => "r", removeRecord: async () => {} }, acme: { order: async () => "", revoke: async () => {} } }); pre.close();
    const { DatabaseSync } = await import("node:sqlite"); const d = new DatabaseSync(certDb);
    for (let i = 0; i < 40; i++) d.prepare("INSERT INTO cert_starts (instance_id, at, is_new) VALUES (?, ?, 1)").run(`x${i}`, (clock.s - 3600) * 1000);
    d.close();
  }
  const certs = new CertOrders({
    ...(certDb ? { dbPath: certDb } : {}),
    now: () => clock.s * 1000,
    dns: { addTxt: async () => "rec", removeRecord: async () => {} },
    acme: { order: async (n) => { if (fail) throw new Error("x"); issued.push(n); return `CHAIN ${n}`; }, revoke: async () => {} },
  });
  // D144: a fake zone for the home-network A records.
  const zone: Array<{ id: string; name: string; ip: string }> = []; let seq = 0, dnsFail = false, onAdd: (() => void) | undefined;
  const lan = lanDns({
    listA: async (n) => { if (dnsFail) throw new Error("x"); return zone.filter((r) => r.name === n).map((r) => ({ id: r.id, ip: r.ip })); },
    addA: async (n, ip) => { onAdd?.(); const id = `a${++seq}`; zone.push({ id, name: n, ip }); return id; },
    removeRecord: async (id) => { const i = zone.findIndex((r) => r.id === id); if (i >= 0) zone.splice(i, 1); },
  });
  const { server } = createCloudServer({ store: makeCloud().store, registry, names, certs, ...(o.lan ? { lanDns: lan } : {}), nowMs: () => clock.s * 1000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const order = (o: object, label = SIGN_CERT) => { const raw = body(o); return fetch(`${base}/api/v1/certs`, { method: "POST", body: raw, headers: { "orcie-instance-signature": sig(label, raw) } }); };
  const get = (orderId: string, label = SIGN_CERT_GET, who = id) => {
    const iat = String(clock.s);
    const s2 = sign(null, Buffer.from(`${label}${who}\n${orderId}\n${iat}`), priv).toString("base64url");
    return fetch(`${base}/api/v1/certs/${orderId}`, { headers: { "orcie-instance-id": who, "orcie-instance-iat": iat, "orcie-instance-signature": s2 } });
  };
  const report = (b: object, label = SIGN_LAN_ADDRESS) => { const raw = body(b); return fetch(`${base}/api/v1/names/lan-address`, { method: "POST", body: raw, headers: { "orcie-instance-signature": sig(label, raw) } }); };
  return { server, base, order, get, id, issued, clock, names, setFail: (v: boolean) => { fail = v; }, body, sig, report, zone, lan, setDnsFail: (v: boolean) => { dnsFail = v; }, setOnAdd: (f: (() => void) | undefined) => { onAdd = f; } };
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

// D144 sections 3 to 5: the signed home-network address report, its A records and the home-network certificate. Author: automapal-backend-dev.
describe("privateV4", () => {
  it("takes only 10/8, 172.16/12 and 192.168/16, written plainly", () => {
    for (const ok of ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.254", "192.168.1.20"]) expect([ok, privateV4(ok)]).toEqual([ok, true]);
    for (const bad of ["8.8.8.8", "127.0.0.1", "169.254.1.1", "100.64.0.1", "172.15.0.1", "172.32.0.1", "192.169.0.1", "0.0.0.0", "224.0.0.1",
      "10.0.0.256", "010.0.0.1", "10.0.0", "10.0.0.1.2", " 10.0.0.1", "10.0.0.1\n", "::1", "fd00::1", 167772161, null]) expect([bad, privateV4(bad)]).toEqual([bad, false]);
  });
});
describe.skipIf(!hasOpenssl)("home-network address report and certificate (D144)", () => {
  const FQ = `ann.${LAN_DOMAIN}`;
  it("is closed (404) when the cloud has no home-network DNS; a GET is the name lookup, never the report", async () => {
    const w = await world();
    try { expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(404); } finally { w.server.close(); }
    const w2 = await world({ lan: true });
    try {
      // A relay lookup of a name "lan-address" reaches the lookup (a wrong relay signature is its 401), never the report.
      const g = await fetch(`${w2.base}/api/v1/names/lan-address`, { headers: { "orcie-relay-iat": String(w2.clock.s), "orcie-relay-signature": "AAAA" } });
      expect([g.status, await g.json()]).toEqual([401, { error: "relay_auth" }]); expect(w2.zone).toEqual([]);
    } finally { w2.server.close(); }
  });
  it("writes the A records for the active name, sorted and de-duplicated, and only changes what changed", async () => {
    const w = await world({ lan: true });
    try {
      const r = await w.report({ name: "ann", addresses: ["192.168.1.20", "10.0.0.5", "192.168.1.20"] });
      expect([r.status, await r.json()]).toEqual([200, { name: FQ, addresses: ["10.0.0.5", "192.168.1.20"] }]);
      expect(w.zone.map((z) => [z.name, z.ip]).sort()).toEqual([[FQ, "10.0.0.5"], [FQ, "192.168.1.20"]]);
      const ids = w.zone.map((z) => z.id);
      w.zone.push({ id: "other", name: `bob.${LAN_DOMAIN}`, ip: "10.9.9.9" }); // somebody else's record is never touched
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20", "172.16.4.4"] })).status).toBe(200);
      expect(w.zone.filter((z) => z.name === FQ).map((z) => z.ip).sort()).toEqual(["172.16.4.4", "192.168.1.20"]);
      expect(w.zone.some((z) => z.id === ids[1] && z.ip === "192.168.1.20") || w.zone.some((z) => z.id === ids[0] && z.ip === "192.168.1.20")).toBe(true); // kept, not rewritten
      expect(w.zone.some((z) => z.id === "other")).toBe(true);
      // An unchanged set writes nothing: a provider outage then doesn't matter.
      w.setDnsFail(true);
      expect((await w.report({ name: "ann", addresses: ["172.16.4.4", "192.168.1.20"] })).status).toBe(200);
      const f = await w.report({ name: "ann", addresses: ["10.1.1.1"] });
      expect([f.status, await f.json()]).toEqual([502, { error: "dns_failed" }]);
      // QA: a failed write stores nothing, so the same report again writes the records.
      w.setDnsFail(false);
      const again = await w.report({ name: "ann", addresses: ["10.1.1.1"] });
      expect([again.status, w.zone.filter((z) => z.name === FQ).map((z) => z.ip)]).toEqual([200, ["10.1.1.1"]]);
      expect(w.names.lanAddresses(w.id)?.addresses).toEqual(["10.1.1.1"]);
    } finally { w.server.close(); }
  });
  it("refuses a public or too-long list, another name, a bad label, a replayed nonce and a stale report", async () => {
    const w = await world({ lan: true });
    try {
      for (const addresses of [["8.8.8.8"], ["192.168.1.2", "100.64.0.1"], "10.0.0.1", ["10.0.0.1", 42]]) {
        const r = await w.report({ name: "ann", addresses });
        expect([JSON.stringify(addresses), r.status]).toEqual([JSON.stringify(addresses), 400]);
      }
      const five = await w.report({ name: "ann", addresses: ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"] });
      expect([five.status, await five.json()]).toEqual([400, { error: "too_many_addresses" }]);
      const r2 = await w.report({ name: "bob", addresses: ["10.0.0.1"] });
      expect([r2.status, await r2.json()]).toEqual([409, { error: "name_not_active" }]);
      expect((await w.report({ name: "ann", addresses: ["10.0.0.1"] }, SIGN_CERT)).status).toBe(404);
      const raw = w.body({ name: "ann", addresses: ["10.0.0.1"] }); const sg = w.sig(SIGN_LAN_ADDRESS, raw);
      const send = () => fetch(`${w.base}/api/v1/names/lan-address`, { method: "POST", body: raw, headers: { "orcie-instance-signature": sg } });
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(400);
      const old = w.body({ name: "ann", addresses: ["10.0.0.2"], iat: w.clock.s - 3600 });
      expect((await fetch(`${w.base}/api/v1/names/lan-address`, { method: "POST", body: old, headers: { "orcie-instance-signature": w.sig(SIGN_LAN_ADDRESS, old) } })).status).toBe(400);
      expect(w.zone.map((z) => z.ip)).toEqual(["10.0.0.1"]); // only the one good report was written
      // An empty list (the instance left every home network) clears the records.
      const e = await w.report({ name: "ann", addresses: [] });
      expect([e.status, await e.json(), w.zone]).toEqual([200, { name: FQ, addresses: [] }, []]);
    } finally { w.server.close(); }
  });
  it("allows six reports an hour per instance, then 429 with Retry-After", async () => {
    const w = await world({ lan: true });
    try {
      for (let i = 0; i < 6; i++) expect((await w.report({ name: "ann", addresses: [`10.0.0.${i + 1}`] })).status).toBe(200);
      const r = await w.report({ name: "ann", addresses: ["10.0.0.9"] });
      expect([r.status, r.headers.get("retry-after")]).toEqual([429, "600"]);
      w.clock.s += 3601;
      expect((await w.report({ name: "ann", addresses: ["10.0.0.9"] })).status).toBe(200);
    } finally { w.server.close(); }
  });
  it("orders the home-network certificate only after an address report, and only for <name>.lan", async () => {
    const w = await world({ lan: true });
    try {
      const r0 = await w.order({ name: "ann", lan: true, csr: csr(FQ) });
      expect([r0.status, await r0.json()]).toEqual([409, { error: "no_lan_address" }]);
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200);
      const bad = await w.order({ name: "ann", lan: true, csr: csr(`ann.${DOM}`) }); // the public name is not the home-network one
      expect([bad.status, await bad.json()]).toEqual([400, { error: "csr_invalid" }]);
      const r = await w.order({ name: "ann", lan: true, csr: csr(FQ) });
      expect(r.status).toBe(202);
      await tick();
      expect(w.issued).toEqual([FQ]);
      // Releasing the name forgets the report: a new claim must report again before ordering.
      expect(w.names.release(w.id)).toBe("ann");
      expect(w.names.lanAddresses(w.id)).toBeUndefined();
      // Taking the same name back (its hold is this instance's): the old report is gone too, so the next one is written again.
      const raw = w.body({ name: "ann" }); const c = w.names.claim(raw, w.sig("orcie-c1-claim\n", raw)); expect(c.status).toBe(200);
      expect(w.names.approve(c.body["request_id"] as string, "o1").ok).toBe(true); // a second name waits for the owner
      const pr = w.body({ request_id: c.body["request_id"] }); expect(w.names.complete(c.body["request_id"] as string, pr, w.sig("orcie-c1-claim\n", pr)).status).toBe(200);
      expect(w.names.activeName(w.id)).toBe("ann");
      expect(w.names.lanAddresses(w.id)).toBeUndefined();
      expect((await w.order({ name: "ann", lan: true, csr: csr(FQ) })).status).toBe(409);
    } finally { w.server.close(); }
  });
  it("refuses the home-network certificate when the cloud has no home-network DNS", async () => {
    const w = await world();
    try { expect((await w.order({ name: "ann", lan: true, csr: csr(FQ) })).status).toBe(409); } finally { w.server.close(); }
  });
  it("the A-record helper refuses a public address and clears every record for the name on an empty set", async () => {
    const w = await world({ lan: true });
    try {
      await expect(w.lan.set(FQ, ["8.8.8.8"])).rejects.toThrow();
      await w.lan.set(FQ, ["10.0.0.1", "10.0.0.2"]); await w.lan.set(FQ, []);
      expect(w.zone).toEqual([]);
    } finally { w.server.close(); }
  });
});
describe.skipIf(!hasOpenssl)("a full week queues the order (D144)", () => {
  it("answers 202 queued with ready_by, the poll says queued until the week has room, then the order goes out", async () => {
    const w = await world({ weekFull: true });
    try {
      const r = await w.order({ name: "ann", csr: csr(`ann.${DOM}`) });
      const body = await r.json() as { order_id: string };
      const readyBy = w.clock.s - 3600 + 7 * 86_400; // the oldest first certificate of the week ages out
      expect([r.status, body]).toEqual([202, { order_id: expect.any(String), status: "queued", ready_by: readyBy }]);
      const again = await w.order({ name: "ann", csr: csr(`ann.${DOM}`) });
      expect([again.status, await again.json()]).toEqual([409, { error: "order_in_progress" }]);
      const p1 = await w.get(body.order_id);
      expect([p1.status, await p1.json()]).toEqual([202, { status: "queued", ready_by: readyBy }]);
      expect(w.issued).toEqual([]);
      w.clock.s = readyBy + 1;
      const p2 = await w.get(body.order_id);
      expect([p2.status, await p2.json()]).toEqual([202, { status: "pending" }]);
      await tick();
      const p3 = await w.get(body.order_id);
      expect([p3.status, await p3.json()]).toEqual([200, { chain_pem: `CHAIN ann.${DOM}` }]);
    } finally { w.server.close(); }
  });
});
describe.skipIf(!hasOpenssl)("home-network records go when the name goes or after 30 days (D144)", () => {
  const FQ = `ann.${LAN_DOMAIN}`;
  it("a released name's records are cleared by the sweep; a failed clear is logged and retried", async () => {
    const w = await world({ lan: true });
    try {
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200);
      w.zone.push({ id: "other", name: `bob.${LAN_DOMAIN}`, ip: "10.9.9.9" });
      expect(w.names.release(w.id)).toBe("ann");
      const logs: string[] = [];
      w.setDnsFail(true);
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, (l) => logs.push(l))).toEqual([]);
      expect(logs).toEqual(["orcie-cloud: could not clear the home-network records of ann; trying again on the next sweep"]);
      expect(w.zone.some((z) => z.name === FQ)).toBe(true);
      w.setDnsFail(false);
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, (l) => logs.push(l))).toEqual(["ann"]);
      expect(w.zone.map((z) => z.id)).toEqual(["other"]); // only that name's records
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, (l) => logs.push(l))).toEqual([]); // done once
    } finally { w.server.close(); }
  });
  it("30 days without a report clears the records; a report in time keeps them", async () => {
    const w = await world({ lan: true });
    try {
      expect(LAN_STALE_S).toBe(30 * 86_400); // the design's 30 days
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200);
      w.clock.s += LAN_STALE_S - 60;
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200); // unchanged, but it counts as seen
      w.clock.s += 120;
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, () => {})).toEqual([]);
      w.clock.s += LAN_STALE_S;
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, () => {})).toEqual(["ann"]);
      expect(w.zone).toEqual([]);
      expect(w.names.lanAddresses(w.id)).toBeUndefined(); // so the next report writes them again
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200);
      expect(w.zone.map((z) => z.ip)).toEqual(["192.168.1.20"]);
    } finally { w.server.close(); }
  });
  it("a gone name that its instance takes back and reports for again is not cleared", async () => {
    const w = await world({ lan: true });
    try {
      expect(w.names.release(w.id)).toBe("ann");
      const raw = w.body({ name: "ann" }); const c = w.names.claim(raw, w.sig("orcie-c1-claim\n", raw));
      expect(w.names.approve(c.body["request_id"] as string, "o1").ok).toBe(true);
      expect((await w.report({ name: "ann", addresses: ["10.0.0.7"] })).status).toBe(200);
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, () => {})).toEqual([]);
      expect(w.zone.map((z) => z.ip)).toEqual(["10.0.0.7"]);
    } finally { w.server.close(); }
  });
});
describe.skipIf(!hasOpenssl)("a name that goes during the DNS write (D144, QA-sec)", () => {
  it("stores nothing for it, so the sweep still clears the records just written", async () => {
    const w = await world({ lan: true });
    try {
      w.setOnAdd(() => { w.setOnAdd(undefined); expect(w.names.release(w.id)).toBe("ann"); }); // released while the record is written
      expect((await w.report({ name: "ann", addresses: ["192.168.1.20"] })).status).toBe(200);
      expect(w.zone.map((z) => z.name)).toEqual([`ann.${LAN_DOMAIN}`]);
      expect(await lanSweep(w.names, w.lan, LAN_DOMAIN, () => {})).toEqual(["ann"]);
      expect(w.zone).toEqual([]);
    } finally { w.server.close(); }
  });
});

