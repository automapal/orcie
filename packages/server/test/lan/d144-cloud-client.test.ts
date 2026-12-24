// D144: the instance's signed calls for the home-network name: the address report, the lan certificate order and the queued answers.
// Author: automapal-backend-dev-2.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn, SIGN_CERT, SIGN_LAN_ADDRESS } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const ID = "inst_abc";
function world(reply: (url: string, init: RequestInit) => Response, registered = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d144cc-")); dirs.push(dir);
  const inst = generateKeyPairSync("ed25519"), root = generateKeyPairSync("ed25519");
  const calls: Array<{ url: string; body: string; sig: string; method: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? ""), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "", method: String(init.method) });
    return reply(url, init);
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(dir);
  if (registered) store.setRegistration({ instanceId: ID, registeredAt: "2026-12-06T00:00:00Z" });
  const client = createCloudSignIn({ store, root: root.publicKey, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000, fetch: fetchFn, base: "https://cloud.test" });
  return { client, calls, inst, store };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("D144 reportLanAddresses", () => {
  it("posts the name and addresses to /api/v1/names/lan-address, signed with the lan label over the exact body", async () => {
    const w = world(() => json(200, { name: "x.lan.orcie.automapal.com", addresses: ["192.168.1.20"] }));
    expect(await w.client.reportLanAddresses("x", ["192.168.1.20"])).toEqual({ kind: "ok" });
    const c = w.calls[0]!;
    expect(c.url).toBe("https://cloud.test/api/v1/names/lan-address"); expect(c.method).toBe("POST");
    expect(JSON.parse(c.body)).toMatchObject({ instance_id: ID, name: "x", addresses: ["192.168.1.20"], iat: 1_800_000_000 });
    expect(verify(null, Buffer.from(SIGN_LAN_ADDRESS + c.body), w.inst.publicKey, Buffer.from(c.sig, "base64url"))).toBe(true);
    expect(verify(null, Buffer.from(SIGN_CERT + c.body), w.inst.publicKey, Buffer.from(c.sig, "base64url"))).toBe(false); // the label is part of what is signed
  });
  it("maps the cloud's answers: 429 to a wait, a refusal to its code, a failure to unreachable, and no registration to refused", async () => {
    expect(await world(() => json(429, { error: "rate_limited", retry_after: 600 })).client.reportLanAddresses("x", ["10.0.0.5"])).toEqual({ kind: "rate_limited", retryAfterS: 600 });
    expect(await world(() => json(400, { error: "address_not_private" })).client.reportLanAddresses("x", ["8.8.8.8"])).toEqual({ kind: "refused", code: "address_not_private" });
    expect(await world(() => json(502, { error: "dns_failed" })).client.reportLanAddresses("x", ["10.0.0.5"])).toEqual({ kind: "cloud_unreachable" });
    const none = world(() => json(200, {}), false);
    expect(await none.client.reportLanAddresses("x", ["10.0.0.5"])).toEqual({ kind: "refused", code: "not_registered" }); expect(none.calls).toHaveLength(0);
  });
});

describe("D144 lan certificate orders", () => {
  it("lan:true is in the signed body only when asked", async () => {
    const w = world(() => json(202, { order_id: "00000000-0000-4000-8000-000000000001" }));
    await w.client.orderCert("x", "CSR", { lan: true }); await w.client.orderCert("x", "CSR");
    expect(JSON.parse(w.calls[0]!.body).lan).toBe(true); expect("lan" in JSON.parse(w.calls[1]!.body)).toBe(false);
    expect(verify(null, Buffer.from(SIGN_CERT + w.calls[0]!.body), w.inst.publicKey, Buffer.from(w.calls[0]!.sig, "base64url"))).toBe(true);
  });
  it("a queued order says when it is expected; the poll says queued with the time, and plain pending stays pending", async () => {
    const o = world(() => json(202, { order_id: "00000000-0000-4000-8000-000000000001", status: "queued", ready_by: 1_800_100_000 }));
    expect(await o.client.orderCert("x", "CSR", { lan: true })).toEqual({ kind: "accepted", orderId: "00000000-0000-4000-8000-000000000001", readyBy: 1_800_100_000 });
    const plain = world(() => json(202, { order_id: "00000000-0000-4000-8000-000000000001" }));
    expect(await plain.client.orderCert("x", "CSR", { lan: true })).toEqual({ kind: "accepted", orderId: "00000000-0000-4000-8000-000000000001" });
    const id = "00000000-0000-4000-8000-000000000001";
    expect(await world(() => json(202, { status: "queued", ready_by: 1_800_100_000 })).client.pollCert(id)).toEqual({ kind: "queued", readyBy: 1_800_100_000 });
    expect(await world(() => json(202, { status: "pending" })).client.pollCert(id)).toEqual({ kind: "pending" });
    expect(await world(() => json(409, { error: "no_lan_address" })).client.orderCert("x", "CSR", { lan: true })).toEqual({ kind: "refused", code: "no_lan_address" });
  });
});
