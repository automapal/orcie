// D97(a) slice 3: the Cloudflare provider against a fake API server. Author: automapal-backend-dev-2.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { cloudflareDns } from "../src/cloudflare-dns.js";

async function fake(answer: (m: string, url: string) => { status: number; body: unknown }) {
  const seen: Array<{ m: string; url: string; auth?: string; body: string }> = [];
  const srv = createServer((req, res) => { const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
    seen.push({ m: req.method!, url: req.url!, ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body: Buffer.concat(chunks).toString() });
    const a = answer(req.method!, req.url!); res.writeHead(a.status, { "content-type": "application/json" }); res.end(JSON.stringify(a.body)); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { seen, base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/client/v4`, close: () => srv.close() };
}
describe("cloudflareDns", () => {
  it("adds a TXT record and returns its id; removes by that id only", async () => {
    const f = await fake((m) => m === "POST" ? { status: 200, body: { success: true, result: { id: "rec123" } } } : { status: 200, body: { success: true } });
    try {
      const d = cloudflareDns({ token: "tok-secret", zoneId: "zone1", base: f.base });
      expect(await d.addTxt("_acme-challenge.ann.user.orcie.automapal.com", "v")).toBe("rec123");
      await d.removeRecord("rec123");
      expect(f.seen.map((s) => `${s.m} ${s.url}`)).toEqual(["POST /client/v4/zones/zone1/dns_records", "DELETE /client/v4/zones/zone1/dns_records/rec123"]);
      expect(JSON.parse(f.seen[0]!.body)).toEqual({ type: "TXT", name: "_acme-challenge.ann.user.orcie.automapal.com", content: "v", ttl: 60 });
      expect(f.seen[0]!.auth).toBe("Bearer tok-secret");
    } finally { f.close(); }
  });
  it("refuses odd ids (no path tricks) and never puts the token or the body in an error", async () => {
    const f = await fake(() => ({ status: 403, body: { errors: [{ message: "Bearer tok-secret rejected" }] } }));
    try {
      expect(() => cloudflareDns({ token: "t", zoneId: "../x", base: f.base })).toThrow();
      const d = cloudflareDns({ token: "tok-secret", zoneId: "zone1", base: f.base });
      await expect(d.removeRecord("../../zones")).rejects.toThrow("not valid");
      const e = await d.addTxt("x", "y").catch((x: Error) => x);
      expect(String((e as Error).message)).toBe("dns provider answered 403");
      expect(f.seen).toHaveLength(1);
    } finally { f.close(); }
  });
  it("a success answer without a record id is an error", async () => {
    const f = await fake(() => ({ status: 200, body: { success: true, result: {} } }));
    try { await expect(cloudflareDns({ token: "t", zoneId: "z", base: f.base }).addTxt("x", "y")).rejects.toThrow("no record id"); } finally { f.close(); }
  });
  // D144: the home-network A records. Author: automapal-backend-dev.
  it("lists only A records for exactly that name, adds an unproxied A with TTL 300", async () => {
    const FQ = "ann.lan.orcie.automapal.com";
    const f = await fake((m) => m === "GET"
      ? { status: 200, body: { success: true, result: [
        { id: "r1", type: "A", name: FQ, content: "192.168.1.20" },
        { id: "r2", type: "TXT", name: FQ, content: "v" },
        { id: "r3", type: "A", name: `x.${FQ}`, content: "10.0.0.1" },
        { id: "../r4", type: "A", name: FQ, content: "10.0.0.2" },
      ] } }
      : { status: 200, body: { success: true, result: { id: "r9" } } });
    try {
      const d = cloudflareDns({ token: "tok-secret", zoneId: "zone1", base: f.base });
      expect(await d.listA(FQ)).toEqual([{ id: "r1", ip: "192.168.1.20" }]);
      expect(await d.addA(FQ, "10.0.0.5")).toBe("r9");
      expect(f.seen.map((s) => `${s.m} ${s.url}`)).toEqual([`GET /client/v4/zones/zone1/dns_records?type=A&name=${encodeURIComponent(FQ)}&per_page=50`, "POST /client/v4/zones/zone1/dns_records"]);
      expect(JSON.parse(f.seen[1]!.body)).toEqual({ type: "A", name: FQ, content: "10.0.0.5", ttl: 300, proxied: false });
    } finally { f.close(); }
  });
  it("a list answer that isn't a success with a list is an error", async () => {
    const f = await fake(() => ({ status: 200, body: { success: false, result: [] } }));
    try { await expect(cloudflareDns({ token: "t", zoneId: "z", base: f.base }).listA("x")).rejects.toThrow("no record list"); } finally { f.close(); }
  });
});
