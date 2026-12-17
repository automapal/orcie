// D97(a) slice 3: order state against fake DNS and ACME. Author: automapal-backend-dev-2.
import { describe, expect, it } from "vitest";
import { AcmeError, CertOrders, MAX_QUEUED, type AcmeClient, type DnsProvider } from "../src/cert-orders.js";

function fakes() {
  const records = new Map<string, { fqdn: string; value: string }>(); let n = 0;
  const removed: string[] = [], revoked: string[] = [];
  const gates: Array<() => void> = []; let mode: "ok" | "hang" | "fail" = "ok";
  let revokeFails = false; let seq = 0;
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
    async revoke(c) { if (revokeFails) throw new Error("ca down"); revoked.push(c); },
  };
  return { dns, acme, records, removed, revoked, gates, set: (m: typeof mode) => { mode = m; }, revokeFails: (v: boolean) => { revokeFails = v; }, next: () => ++seq };
}
const WEEK = 7 * 86_400_000;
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
  it("40 new names a week globally (D144: public and home-network together), one alert line at 35; renewals don't count; a first order after a rename does", async () => {
    const f = fakes(); let t = 0; const logs: string[] = []; const o = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t, log: (l) => logs.push(l) });
    for (let i = 0; i < 40; i++) {
      if (i === 34) expect(logs).toEqual([]);
      if (i === 35) expect(logs).toHaveLength(1);
      t = i * 1000; const r = o.start(`i${i}`, N(`n${i}`), "c"); expect([i, r.ok, r.ok && r.readyBy]).toEqual([i, true, undefined]); await tick();
    }
    expect(logs).toHaveLength(1); expect(logs[0]).toContain("35 first certificates"); expect(logs[0]).toContain("cap 40");
    // D144: the 41st first order is queued, not refused: its slot is the one the week's oldest first order frees.
    t = 50_000;
    const late = o.start("late", N("late"), "c");
    expect(late).toEqual({ ok: true, orderId: expect.any(String), readyBy: 0 + WEEK });
    const lateId = late.ok ? late.orderId : "";
    expect(o.get("late", lateId)).toMatchObject({ status: "queued", readyBy: WEEK });
    expect(o.start("late", N("late"), "c")).toMatchObject({ ok: false, why: "order_in_progress" }); // one order at a time, queued or not
    const renew = o.start("i0", N("n0"), "c"); expect(renew.ok && renew.readyBy).toBeUndefined(); // a renewal never waits
    await tick();
    await o.revokeName(N("n1")); // i1 renamed away: its old name is revoked; the new name is a first order, second in line
    const b = o.start("i1", N("n1b"), "c"); expect(b).toMatchObject({ ok: true, readyBy: 1000 + WEEK });
    // A queued order whose name goes is dropped, never sent to the CA.
    const g = o.start("gone", N("gone"), "c"); const gId = g.ok ? g.orderId : "";
    await o.revokeName(N("gone"));
    expect(o.get("gone", gId)).toMatchObject({ status: "error", error: "name_gone" });
    // At most MAX_QUEUED wait; past that, rate_limited.
    for (let i = 0; i < MAX_QUEUED - 2; i++) expect(o.start(`q${i}`, N(`q${i}`), "c").ok, String(i)).toBe(true);
    expect(o.start("over", N("over"), "c")).toMatchObject({ ok: false, why: "rate_limited" });
    // A week after the oldest first order, its slot goes to the head of the queue only.
    t = WEEK + 500;
    expect(o.get("late", lateId)?.status).toBe("pending");
    expect(o.get("i1", b.ok ? b.orderId : "")?.status).toBe("queued");
    await tick();
    expect(o.get("late", lateId)).toMatchObject({ status: "done", chain: `CHAIN-${N("late")}` });
    expect(f.removed.length).toBe(42); // 40 + the renewal + late: n1b and the dropped "gone" never reached the CA
    t = WEEK + 1500; o.pump(); await tick();
    expect(o.get("i1", b.ok ? b.orderId : "")?.status).toBe("done");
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
  it("QA 1: a renewal adds a chain, it doesn't replace; releasing the name revokes every unexpired one (an expired one is not asked for)", async () => {
    const f = fakes(); let t = 0; const o = new CertOrders({ dns: f.dns, acme: { ...f.acme, order: async (n) => `CHAIN-${n}-${f.next()}` }, now: () => t });
    for (let i = 0; i < 2; i++) { expect(o.start("i1", N("ann"), "c").ok).toBe(true); await tick(); t += 1000; }
    await o.revokeName(N("ann"));
    expect(f.revoked.sort()).toEqual([`CHAIN-${N("ann")}-1`, `CHAIN-${N("ann")}-2`]);
  });
  it("QA 2: an order that finishes after its name went is revoked and ends as an error the instance can't install from", async () => {
    const f = fakes(); f.set("hang"); const o = new CertOrders({ dns: f.dns, acme: f.acme });
    const r = o.start("i1", N("ann"), "c"); if (!r.ok) throw new Error();
    await tick(); await o.revokeName(N("ann")); // released while the CA is still working
    f.gates[0]!(); await tick();
    expect(o.get("i1", r.orderId)).toMatchObject({ status: "error", error: "name_gone" }); expect(o.get("i1", r.orderId)?.chain).toBeUndefined();
    expect(f.revoked).toEqual([`CHAIN-${N("ann")}`]);
  });
  it("QA 2b: an order that timed out and then finished at the CA is revoked too", async () => {
    const f = fakes(); f.set("hang"); let t = 0; const o = new CertOrders({ dns: f.dns, acme: f.acme, now: () => t });
    o.start("i1", N("ann"), "c"); await tick(); t = 16 * 60_000; o.get("i1", "x"); f.gates[0]!(); await tick();
    expect(f.revoked).toEqual([`CHAIN-${N("ann")}`]);
  });
  it("QA 3: a failed revoke keeps the chain and retryRevokes tries again until it works; with a database it survives a restart", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
    const d = mkdtempSync(join(tmpdir(), "co2-")), db = join(d, "c.db");
    try {
      const f = fakes(); const a = new CertOrders({ dns: f.dns, acme: f.acme, dbPath: db });
      a.start("i1", N("ann"), "c"); await tick();
      f.revokeFails(true); await a.revokeName(N("ann")); expect(f.revoked).toEqual([]);
      await a.retryRevokes(); expect(f.revoked).toEqual([]); a.close();
      const b = new CertOrders({ dns: f.dns, acme: f.acme, dbPath: db }); // restart: still queued
      f.revokeFails(false); await b.retryRevokes(); expect(f.revoked).toEqual([`CHAIN-${N("ann")}`]);
      await b.retryRevokes(); expect(f.revoked).toHaveLength(1); b.close(); // done: not asked again
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
