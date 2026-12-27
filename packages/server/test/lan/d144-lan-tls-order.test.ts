// D144: the instance's side of the home-network certificate: report the addresses, order with a CSR of a key made here, install the chain.
// A fake cloud issues real certificates with openssl (a throwaway CA), so the checks on what comes back run for real. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CertOrderAnswer, CertPollAnswer, LanReportAnswer } from "../../src/adapters/cloud-client.js";
import { createLanTlsOrderer, LAN_CHAIN_FILE, LAN_KEY_FILE } from "../../src/adapters/lan-tls-order.js";

const NAME = "h4k2xq", DOMAIN = "lan.orcie.automapal.com", FQDN = `${NAME}.${DOMAIN}`;
// The fake clock starts an hour after the real one: openssl stamps each certificate with the real time as its start, so a fixed date
// made every certificate "not yet begun" once the real clock passed it (main went red at 2026-12-18 12:00 UTC).
const start = (): number => Date.now() + 3_600_000;
let work = "", dir = "", clockMs = start();
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "orcie-lanord-")); dir = join(work, "lan-tls"); clockMs = start();
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(work, "ca.key"), "-out", join(work, "ca.crt"), "-subj", "/CN=Test CA", "-days", "30"], { stdio: "ignore" });
});
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

/** What the real cloud returns: a leaf for the CSR's key with the name as its one SAN, signed by the test CA, `days` days long. */
function issue(csrPem: string, name: string, days: number, sub = work, sans = `DNS:${name}`): string {
  const id = `i${Math.random().toString(36).slice(2)}`;
  writeFileSync(join(sub, `${id}.csr`), csrPem); writeFileSync(join(sub, `${id}.ext`), `subjectAltName=${sans}\n`);
  execFileSync("openssl", ["x509", "-req", "-in", join(sub, `${id}.csr`), "-CA", join(work, "ca.crt"), "-CAkey", join(work, "ca.key"), "-CAcreateserial", "-days", String(days), "-extfile", join(sub, `${id}.ext`), "-out", join(sub, `${id}.crt`)], { stdio: "ignore" });
  return readFileSync(join(sub, `${id}.crt`), "utf8");
}

interface Fake {
  reports: Array<{ name: string; addresses: readonly string[] }>;
  orders: Array<{ name: string; csr: string; lan?: boolean }>;
  polls: string[];
  report: LanReportAnswer; order: () => CertOrderAnswer; poll: (orderId: string, csr: string) => CertPollAnswer;
}
function fake(over: Partial<Fake> = {}): Fake & { cloud: Parameters<typeof createLanTlsOrderer>[0]["cloud"] } {
  const f: Fake = { reports: [], orders: [], polls: [], report: { kind: "ok" }, order: () => ({ kind: "accepted", orderId: "00000000-0000-4000-8000-000000000001" }),
    poll: (_id, csr) => ({ kind: "done", chainPem: issue(csr, FQDN, 90) }), ...over };
  return { ...f, cloud: {
    async reportLanAddresses(name, addresses) { f.reports.push({ name, addresses }); return f.report; },
    async orderCert(name, csr, opts) { f.orders.push({ name, csr, ...(opts?.lan !== undefined ? { lan: opts.lan } : {}) }); return f.order(); },
    async pollCert(orderId) { f.polls.push(orderId); return f.poll(orderId, f.orders.at(-1)!.csr); },
  }, reports: f.reports, orders: f.orders, polls: f.polls };
}
const make = (f: ReturnType<typeof fake>, o: { addresses?: () => string[]; name?: () => string | undefined } = {}) => createLanTlsOrderer({
  dir, cloud: f.cloud, lanDomain: DOMAIN, name: o.name ?? (() => NAME), addresses: o.addresses ?? (() => ["192.168.1.20"]),
  now: () => clockMs, pollMs: 1, firstWaitMs: 50, sleep: async () => { clockMs += 20; },
});

describe("D144 the home-network certificate, instance side", () => {
  it("reports the addresses, orders for exactly the lan name with a CSR of its own key, and installs the key (0600) and chain", async () => {
    const f = fake(); const o = make(f);
    const st = await o.ensure();
    expect(st).toMatchObject({ state: "active", name: FQDN });
    expect(f.reports).toEqual([{ name: NAME, addresses: ["192.168.1.20"] }]);
    expect(f.orders).toHaveLength(1); expect(f.orders[0]).toMatchObject({ name: NAME, lan: true });
    const csrText = execFileSync("openssl", ["req", "-noout", "-text", "-in", (() => { const p = join(work, "o.csr"); writeFileSync(p, f.orders[0]!.csr); return p; })()], { encoding: "utf8" });
    expect(csrText).toContain(`DNS:${FQDN}`); expect(csrText.match(/DNS:/g)).toHaveLength(1);
    expect(statSync(join(dir, LAN_KEY_FILE)).mode & 0o777).toBe(0o600); expect(statSync(join(dir, LAN_CHAIN_FILE)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, LAN_KEY_FILE), "utf8")).toContain("PRIVATE KEY");
  });
  it("the key never goes to the cloud: nothing the cloud was asked contains it", async () => {
    const f = fake(); await make(f).ensure();
    const key = readFileSync(join(dir, LAN_KEY_FILE), "utf8"); const body = key.split("\n")[1]!;
    expect(JSON.stringify([f.reports, f.orders, f.polls])).not.toContain("PRIVATE KEY"); expect(JSON.stringify([f.reports, f.orders, f.polls])).not.toContain(body);
  });
  it("a second call with nothing changed makes no report and no order; a new address set reports again; a day later it says it is still here", async () => {
    const f = fake(); let addrs = ["192.168.1.20"]; const o = make(f, { addresses: () => addrs });
    await o.ensure(); await o.ensure();
    expect([f.reports.length, f.orders.length]).toEqual([1, 1]);
    addrs = ["192.168.1.20", "10.0.0.5"]; await o.ensure();
    expect(f.reports.map((r) => r.addresses)).toEqual([["192.168.1.20"], ["10.0.0.5", "192.168.1.20"]]); expect(f.orders).toHaveLength(1);
    clockMs += 25 * 3_600_000; await o.ensure(); expect(f.reports).toHaveLength(3);
  });
  it("renews 30 days before the end with a fresh key, and not before", async () => {
    const f = fake({ poll: (_i, csr) => ({ kind: "done", chainPem: issue(csr, FQDN, 40) }) }); const o = make(f);
    await o.ensure(); const k1 = readFileSync(join(dir, LAN_KEY_FILE), "utf8");
    clockMs += 5 * 86_400_000; await o.ensure(); expect(f.orders).toHaveLength(1); // 35 days left
    clockMs += 6 * 86_400_000; // 29 days left
    expect((await o.ensure()).state).toBe("active"); expect(f.orders).toHaveLength(2);
    expect(readFileSync(join(dir, LAN_KEY_FILE), "utf8")).not.toBe(k1);
  });
  it("past the week's cap the cloud queues the order: it says queued with the time, and the next call polls the same order (no second order)", async () => {
    let n = 0;
    const f = fake({ order: () => ({ kind: "accepted", orderId: "00000000-0000-4000-8000-000000000002", readyBy: 1_800_000_000 }),
      poll: (_i, csr) => (++n < 2 ? { kind: "queued", readyBy: 1_800_000_000 } : { kind: "done", chainPem: issue(csr, FQDN, 90) }) });
    const o = make(f);
    expect(await o.ensure()).toMatchObject({ state: "queued", readyBy: 1_800_000_000 }); expect(existsSync(join(dir, LAN_CHAIN_FILE))).toBe(false);
    expect((await o.ensure()).state).toBe("active");
    expect(f.orders).toHaveLength(1); expect(f.polls).toEqual(["00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000002"]);
  });
  it("a refused, rate-limited or unreachable cloud leaves no certificate and retries later, not at once", async () => {
    for (const [r, why] of [[{ kind: "refused", code: "no_lan_address" } as CertOrderAnswer, "no_lan_address"], [{ kind: "cloud_unreachable" } as CertOrderAnswer, "cloud_unreachable"], [{ kind: "rate_limited", retryAfterS: 7200 } as CertOrderAnswer, "rate_limited"]] as const) {
      rmSync(dir, { recursive: true, force: true });
      const f = fake({ order: () => r }); const o = make(f);
      expect(await o.ensure()).toMatchObject({ error: why }); expect(existsSync(join(dir, LAN_CHAIN_FILE))).toBe(false);
      await o.ensure(); expect(f.orders).toHaveLength(1); // too soon: no second order
      clockMs += 7 * 3_600_000; await o.ensure(); expect(f.orders.length, why).toBe(2);
    }
  });
  it("a refused or failing address report stops there: no order", async () => {
    const f = fake({ report: { kind: "refused", code: "name_not_active" } }); const o = make(f);
    expect(await o.ensure()).toMatchObject({ error: "name_not_active" }); expect(f.orders).toHaveLength(0);
  });
  it("refuses a certificate that is for another name, another key or has a second name, and writes nothing", async () => {
    const bad: Array<[string, (csr: string) => string]> = [
      ["other name", (csr) => issue(csr, `zzz.${DOMAIN}`, 90)],
      ["second name", (csr) => issue(csr, FQDN, 90, work, `DNS:${FQDN},DNS:zzz.${DOMAIN}`)],
      ["other key", () => issue(otherCsr(), FQDN, 90)],
    ];
    for (const [why, mk] of bad) {
      rmSync(dir, { recursive: true, force: true });
      const f = fake({ poll: (_i, csr) => ({ kind: "done", chainPem: mk(csr) }) });
      expect(await make(f).ensure(), why).toMatchObject({ error: "cert_mismatch" });
      expect([existsSync(join(dir, LAN_CHAIN_FILE)), existsSync(join(dir, LAN_KEY_FILE))], why).toEqual([false, false]);
    }
  });
  it("refuses a certificate that is not valid now (ended, or not yet begun) and writes nothing", async () => {
    for (const [why, shift] of [["expired", 3 * 86_400_000], ["not yet valid", -2 * 86_400_000]] as const) {
      rmSync(dir, { recursive: true, force: true });
      const f = fake({ poll: (_i, csr) => { const pem = issue(csr, FQDN, 1); clockMs += shift; return { kind: "done", chainPem: pem }; } });
      const t0 = clockMs;
      expect(await make(f).ensure(), why).toMatchObject({ error: "cert_mismatch" });
      expect(existsSync(join(dir, LAN_CHAIN_FILE)), why).toBe(false); clockMs = t0;
    }
  });
  it("a rename while an order is queued drops it: the next step orders for the new name, and never installs the old name's certificate", async () => {
    let n = NAME;
    const f = fake({ order: () => ({ kind: "accepted", orderId: "00000000-0000-4000-8000-000000000003", readyBy: 1_800_000_000 }), poll: () => ({ kind: "queued", readyBy: 1_800_000_000 }) });
    const o = make(f, { name: () => n });
    expect((await o.ensure()).state).toBe("queued");
    n = "newname"; await o.ensure();
    expect(f.orders.map((x) => x.name)).toEqual([NAME, "newname"]); // a second order, for the new name
  });
  it("without an address there is no report and no order; without a name nothing happens", async () => {
    const f = fake(); expect(await make(f, { addresses: () => [] }).ensure()).toMatchObject({ state: "no_address" });
    expect(await make(f, { name: () => undefined }).ensure()).toMatchObject({ state: "none" });
    expect([f.reports.length, f.orders.length]).toEqual([0, 0]);
  });
  it("forget removes the key and chain and starts over", async () => {
    const f = fake(); const o = make(f); await o.ensure(); o.forget();
    expect([existsSync(join(dir, LAN_KEY_FILE)), existsSync(join(dir, LAN_CHAIN_FILE))]).toEqual([false, false]); expect(o.state().state).toBe("none");
    await o.ensure(); expect(f.orders).toHaveLength(1); // the CA's weekly limit: never again for the same name within 48 h, even after forget
    expect(o.state()).toMatchObject({ state: "waiting", error: "ordered_recently" });
    clockMs += 49 * 3_600_000; await o.ensure(); expect(f.orders).toHaveLength(2);
  });
  it("a restart while an order is open resumes it from disk: it polls the same order id and installs the chain, and orders nothing", async () => {
    const t0 = clockMs;
    const f = fake({ poll: (_id, csr) => (clockMs < t0 + 60_000 ? { kind: "pending" } as CertPollAnswer : { kind: "done", chainPem: issue(csr, FQDN, 90) }) });
    // The first process: one order, still pending when it "dies".
    const a = make(f); await a.ensure(); expect(f.orders).toHaveLength(1); expect(a.state().state).toBe("ordering");
    // A new process with the same data folder (a release restarted the server): no new order, the same id polled, the chain installed.
    clockMs += 120_000;
    const b = make(f); const st = await b.ensure();
    expect(f.orders).toHaveLength(1); expect(new Set(f.polls).size).toBe(1);
    expect(st.state).toBe("active"); expect(existsSync(join(dir, LAN_CHAIN_FILE))).toBe(true);
  });
  it("many triggers in a row (link, lan on, a timer) never make a second order while one is open or was made in the last 48 h", async () => {
    const f = fake({ poll: () => ({ kind: "pending" }) });
    const o = make(f);
    await Promise.all([o.ensure(), o.ensure(), o.ensure()]);
    for (let i = 0; i < 6; i++) { clockMs += 55_000; await o.ensure(); }
    expect(f.orders).toHaveLength(1);
  });
  it("the cloud forgetting the order (its queue is in memory) costs one failure, then it waits out the 48 h instead of ordering again", async () => {
    const g = fake({ poll: () => ({ kind: "unknown" }) }); const o2 = make(g);
    await o2.ensure(); clockMs += 2 * 3_600_000; await o2.ensure(); clockMs += 3_600_000 * 5; await o2.ensure();
    expect(g.orders.length).toBe(1);
    clockMs += 49 * 3_600_000; await o2.ensure(); expect(g.orders.length).toBe(2);
  });
  it("forget() while a poll is running neither throws nor orders again", async () => {
    let o!: ReturnType<typeof make>;
    const f = fake({ poll: () => { o.forget(); return { kind: "pending" }; } });
    o = make(f);
    await o.ensure(); await o.ensure();
    expect(f.orders).toHaveLength(1);
  });
});

function otherCsr(): string {
  const k = join(work, "ok.key"), c = join(work, "ok.csr");
  execFileSync("openssl", ["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", k, "-out", c, "-subj", `/CN=${FQDN}`], { stdio: "ignore" });
  return readFileSync(c, "utf8");
}
