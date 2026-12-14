// D97(a) slice 3: order state against fake DNS and ACME. Author: automapal-backend-dev-2.
import { describe, expect, it } from "vitest";
import { AcmeError, CertOrders, type AcmeClient, type DnsProvider } from "../src/cert-orders.js";

function fakes() {
  const records = new Map<string, { fqdn: string; value: string }>(); let n = 0;
  const removed: string[] = [], revoked: string[] = [];
  const gates: Array<() => void> = []; let mode: "ok" | "hang" | "fail" = "ok";
  const dns: DnsProvider = {
    async addTxt(fqdn, value) { const id = `r${++n}`; records.set(id, { fqdn, value }); return id; },
    async removeRecord(id) { removed.push(id); records.delete(id); },
  };
  const acme: AcmeClient = {
    async order(name, _csr, publish) {
      await publish(`_acme-challenge.${name}`, "tok");
      if (mode === "hang") await new Promise<void>((r) => gates.push(r));
      if (mode === "fail") throw new AcmeError("urn:ietf:params:acme:error:dns");
      return `CHAIN-${name}`;
    },
    async revoke(c) { revoked.push(c); },
  };
  return { dns, acme, records, removed, revoked, gates, set: (m: typeof mode) => { mode = m; } };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const N = (s: string) => `${s}.user.orcie.automapal.com`;

describe("CertOrders", () => {
  it("issues the chain, and removes only its own TXT record afterwards", async () => {
    const f = fakes(); const o = new CertOrders({ dns: f.dns, acme: f.acme });
    const r = o.start("i1", N("ann"), "csr"); if (!r.ok) throw new Error();
    await tick();
    expect(o.get("i1", r.orderId)).toMatchObject({ status: "done", chain: `CHAIN-${N("ann")}` });
    expect(f.removed).toEqual(["r1"]); expect(f.records.size).toBe(0);
    expect(o.get("other", r.orderId)).toBeUndefined();
  });
  it("reports only the ACME error type, and still cleans up", async () => {
    const f = fakes(); f.set("fail"); const o = new CertOrders({ dns: f.dns, acme: f.acme });
    const r = o.start("i1", N("ann"), "csr"); if (!r.ok) throw new Error();
    await tick();
    expect(o.get("i1", r.orderId)).toMatchObject({ status: "error", error: "acme_failed", acmeType: "urn:ietf:params:acme:error:dns" });
    expect(f.removed).toEqual(["r1"]);
  });
  it("allows one order at a time per instance", async () => {
    const f = fakes(); f.set("hang"); const o = new CertOrders({ dns: f.dns, acme: f.acme });
    expect(o.start("i1", N("ann"), "c").ok).toBe(true);
    expect(o.start("i1", N("ann"), "c")).toEqual({ ok: false, why: "order_in_progress" });
    expect(o.start("i2", N("bob"), "c").ok).toBe(true);
  });
  it("a pending order older than 15 minutes ends in acme_timeout and frees the slot; cleanup removes only its own record while another order on the same name is pending", async () => {
    const f = fakes(); f.set("hang"); let t = 0; const o = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t });
    const a = o.start("i1", N("ann"), "c"); if (!a.ok) throw new Error();
    await tick(); t = 16 * 60_000;
    expect(o.get("i1", a.orderId)).toMatchObject({ status: "error", error: "acme_timeout" });
    const b = o.start("i1", N("ann"), "c"); expect(b.ok).toBe(true); // slot freed
    await tick(); expect(f.records.size).toBe(2);
    f.gates[0]!(); await tick(); // the first (timed-out) order's ACME call finally returns
    expect(f.removed).toEqual(["r1"]); expect([...f.records.keys()]).toEqual(["r2"]);
  });
  it("3 orders a day per instance, then 429 with retry_after; the day rolls over", async () => {
    const f = fakes(); f.set("fail"); let t = 0; const o = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t });
    for (let i = 0; i < 3; i++) { expect(o.start("i1", N("ann"), "c").ok).toBe(true); await tick(); t += 1000; }
    const r = o.start("i1", N("ann"), "c");
    expect(r).toMatchObject({ ok: false, why: "rate_limited" }); expect(r.ok === false && r.retryAfter).toBeGreaterThan(80_000);
    t += 86_400_000; expect(o.start("i1", N("ann"), "c").ok).toBe(true);
  });
  it("30 new names a week globally; renewals don't count; a first order after a rename does", async () => {
    const f = fakes(); let t = 0; const o = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t });
    for (let i = 0; i < 30; i++) { expect(o.start(`i${i}`, N(`n${i}`), "c").ok, String(i)).toBe(true); await tick(); }
    expect(o.start("late", N("late"), "c")).toMatchObject({ ok: false, why: "rate_limited" });
    expect(o.start("i0", N("n0"), "c").ok).toBe(true); // renewal of an issued name
    await tick();
    await o.revokeName(N("n1")); // i1 renamed away: its old name is revoked; the new name is a first order
    expect(o.start("i1", N("n1b"), "c")).toMatchObject({ ok: false, why: "rate_limited" });
    t += 8 * 86_400_000; expect(o.start("late", N("late"), "c").ok).toBe(true);
  });
  it("revokeName revokes the issued chain once, with nothing for an unknown name", async () => {
    const f = fakes(); const o = new CertOrders({ dns: f.dns, acme: f.acme });
    o.start("i1", N("ann"), "c"); await tick();
    await o.revokeName(N("ann")); await o.revokeName(N("ann")); await o.revokeName(N("zed"));
    expect(f.revoked).toEqual([`CHAIN-${N("ann")}`]);
  });
  it("with a database: issued chains survive a restart (so revoke still works) and so do the order limits", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
    const d = mkdtempSync(join(tmpdir(), "co-")); const db = join(d, "c.db");
    try {
      const f = fakes(); let t = 1_000_000; const a = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t, dbPath: db });
      expect(a.start("i1", N("ann"), "c").ok).toBe(true); await tick(); a.close();
      const b = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t, dbPath: db });
      await b.revokeName(N("ann")); expect(f.revoked).toEqual([`CHAIN-${N("ann")}`]);
      for (let i = 0; i < 2; i++) { expect(b.start("i1", N("ann"), "c").ok).toBe(true); await tick(); } // 1 before the restart + 2 now = 3 today
      expect(b.start("i1", N("ann"), "c")).toMatchObject({ ok: false, why: "rate_limited" });
      b.close();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
