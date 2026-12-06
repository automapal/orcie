import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { verifyKeyList } from "../../server/src/domain/cloud-signin.js";
import { createCloudServer } from "../src/server.js";
import { macKey, makeCloud, TEST_NOW } from "./helpers.js";

const DAY = 86_400;
async function boot(o: { ratePerMinute?: number; now?: number } = {}) {
  const c = makeCloud();
  const { server, bytesOut } = createCloudServer({ store: c.store, nowMs: () => (o.now ?? TEST_NOW) * 1000, ...(o.ratePerMinute ? { ratePerMinute: o.ratePerMinute } : {}) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { c, base, bytesOut, close: () => { server.close(); c.store.close(); } };
}
const upload = (c: ReturnType<typeof makeCloud>, keys: ReturnType<typeof macKey>[], lists: string[]) => JSON.stringify({ wrapping_key_id: c.wrap.id, keys, lists });

describe("cloud server, slice 1", () => {
  it("serves the key list as text the instance's verifier accepts, and only the one whose iat has come", async () => {
    const t = await boot();
    try {
      expect((await fetch(`${t.base}/api/v1/keys`)).status).toBe(503); // nothing uploaded yet
      const k = macKey(t.c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
      const lists = [0, 1].map((d) => t.c.root.signList({ version: TEST_NOW * 100 + d, iat: TEST_NOW + d * DAY, keys: [{ kid: "k1", x: k.x, exp: k.exp }] }));
      const put = await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: upload(t.c, [k], lists) });
      expect(put.status).toBe(200);
      const r = await fetch(`${t.base}/api/v1/keys`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("application/jose");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      const token = await r.text();
      const v = verifyKeyList(token, t.c.root.publicKey, TEST_NOW);
      expect(v.ok && v.value.version).toBe(TEST_NOW * 100); // tomorrow's list is not served today
    } finally { t.close(); }
  });

  it("refuses a bad upload with a code and changes nothing; the wrapping key is public, the private half never is", async () => {
    const t = await boot();
    try {
      const k = macKey(t.c.wrappingPub, "k1", TEST_NOW + 6 * DAY);
      const list = t.c.root.signList({ version: 5, iat: TEST_NOW, keys: [{ kid: "k1", x: k.x, exp: k.exp }] });
      const bad = await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: JSON.stringify({ wrapping_key_id: "nope", keys: [k], lists: [list] }) });
      expect([bad.status, (await bad.json()).error]).toEqual([400, "wrapping_key_retired"]);
      expect((await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: "{not json" })).status).toBe(400);
      expect((await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: "x".repeat(300_000) })).status).toBe(413);
      expect((await fetch(`${t.base}/api/v1/keys/lists`, { method: "POST", body: "{}" })).status).toBe(405);
      expect((await fetch(`${t.base}/api/v1/keys`)).status).toBe(503);
      expect((await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: upload(t.c, [k], [list]) })).status).toBe(200);
      const again = await fetch(`${t.base}/api/v1/keys/lists`, { method: "PUT", body: upload(t.c, [k], [list]) });
      expect([again.status, (await again.json()).error]).toEqual([409, "version_not_higher"]);
      const w = await (await fetch(`${t.base}/api/v1/wrapping-key`)).json();
      expect(w).toEqual({ id: t.c.wrap.id, x: t.c.wrap.publicRaw });
      for (const p of ["/api/v1/keys/pending", "/", "/api/v1/wrapping-key/private"]) expect((await fetch(`${t.base}${p}`)).status).toBe(404);
    } finally { t.close(); }
  });

  it("limits requests per address with 429 and Retry-After, and counts response bytes on /healthz", async () => {
    const t = await boot({ ratePerMinute: 5 });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) codes.push((await fetch(`${t.base}/healthz`)).status);
      expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
      const r = await fetch(`${t.base}/healthz`);
      expect(r.status).toBe(429);
      expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      expect(await r.json()).toEqual({ error: "rate_limited" });
      expect(t.bytesOut()).toBeGreaterThan(0);
    } finally { t.close(); }
  });

  it("healthz carries no data beyond ok and a byte count", async () => {
    const t = await boot();
    try {
      const j = await (await fetch(`${t.base}/healthz`)).json();
      expect(Object.keys(j).sort()).toEqual(["bytes_out", "ok"]);
    } finally { t.close(); }
  });
});
