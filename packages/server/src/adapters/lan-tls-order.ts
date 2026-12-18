// D144: the instance's side of its home-network certificate. It tells the cloud which private addresses this server has (so
// `<name>.lan.orcie.automapal.com` resolves to them), then orders a certificate for exactly that name with a CSR of a key made here
// (the key never leaves), polls, checks what comes back (the leaf is for exactly the name, matches the key, is valid now) and writes the
// key and chain under <data>/lan-tls, mode 0600, atomically. The TLS listener re-reads them every minute. Renewal starts 30 days before
// expiry with a fresh key. One step per call (`ensure`), safe to call often; a queued order (the week's cap, D144) is polled again on the
// next call. Author: automapal-backend-dev-2.
import { X509Certificate, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CloudSignIn } from "./cloud-client.js";
import { buildCsr } from "./instance-tls-csr.js";

export const LAN_KEY_FILE = "key.pem";
export const LAN_CHAIN_FILE = "chain.pem";
export const LAN_RENEW_BEFORE_MS = 30 * 86_400_000;
export const LAN_HEARTBEAT_MS = 24 * 3_600_000;   // the cloud forgets an address after 30 days of silence: say so daily
export const LAN_RETRY_MS = 3_600_000;
/** Let's Encrypt allows 5 identical certificates a week per name: this server never orders again for a name within 48 h of its last order
 *  (at most 4 a week), whatever restarted, was forgotten or failed meanwhile. The open order is kept on disk and resumed, not repeated. */
export const LAN_MIN_REORDER_MS = 48 * 3_600_000;
export const LAN_ORDER_FILE = "order.json";
export type LanTlsState = {
  state: "none" | "no_address" | "reporting" | "ordering" | "queued" | "active" | "renewing" | "waiting" | "error";
  name?: string; notAfter?: string; readyBy?: number; retryAt?: string; error?: string;
};

export function createLanTlsOrderer(o: {
  dir: string;
  cloud: Pick<CloudSignIn, "orderCert" | "pollCert" | "reportLanAddresses">;
  /** The short name (the cloud name), or undefined when this server isn't linked. */
  name: () => string | undefined;
  lanDomain: string;
  /** This machine's private addresses the LAN listener is bound to. */
  addresses: () => readonly string[];
  now?: () => number;
  pollMs?: number;
  /** How long one `ensure` waits for a fresh order before returning (the order goes on at the next call). Setup waits about this long. */
  firstWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = o.now ?? Date.now, pollMs = o.pollMs ?? 3_000, firstWaitMs = o.firstWaitMs ?? 90_000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  const keyPath = join(o.dir, LAN_KEY_FILE), chainPath = join(o.dir, LAN_CHAIN_FILE), orderPath = join(o.dir, LAN_ORDER_FILE);
  const fqdn = (n: string) => `${n}.${o.lanDomain}`;
  let running = false, failures = 0, retryAt = 0, last: LanTlsState = { state: "none" };
  let reported: { key: string; at: number } | undefined;
  let pending: { orderId: string; key: KeyObject; name: string } | undefined;
  /** What survives a restart: the open order (id and its key, 0600) and when this name was last ordered. */
  type Saved = { name: string; lastOrderAt: number; orderId?: string; keyPem?: string };
  const readSaved = (n: string): Saved | undefined => {
    try { const j = JSON.parse(readFileSync(orderPath, "utf8")) as Saved; return j.name === n && Number.isFinite(j.lastOrderAt) ? j : undefined; } catch { return undefined; }
  };
  const writeSaved = (v: Saved): void => {
    try { mkdirSync(o.dir, { recursive: true, mode: 0o700 }); const t = `${orderPath}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(v), { mode: 0o600 }); chmodSync(t, 0o600); renameSync(t, orderPath); } catch { /* the guard then falls back to memory */ }
  };
  let lastOrderMem: { name: string; at: number } | undefined;

  const current = (n: string): X509Certificate | undefined => {
    try {
      const x = new X509Certificate(readFileSync(chainPath, "utf8"));
      return x.checkHost(fqdn(n)) && x.checkPrivateKey(createPrivateKey(readFileSync(keyPath, "utf8"))) ? x : undefined;
    } catch { return undefined; }
  };
  const due = (x: X509Certificate | undefined): boolean => !x || new Date(x.validTo).getTime() - now() <= LAN_RENEW_BEFORE_MS;
  const fail = (why: string, waitMs?: number): LanTlsState => {
    failures++;
    const wait = waitMs ?? Math.min(LAN_RETRY_MS * 2 ** Math.min(failures - 1, 3), 6 * LAN_RETRY_MS);
    retryAt = now() + wait;
    return (last = { state: waitMs !== undefined ? "waiting" : "error", error: why, retryAt: new Date(retryAt).toISOString() });
  };
  const install = (key: KeyObject, chainPem: string, n: string): LanTlsState | undefined => {
    const x = new X509Certificate(chainPem); // the first PEM block is the leaf
    const mine = createPublicKey(key).export({ type: "spki", format: "der" });
    const t = now();
    if (!x.checkHost(fqdn(n)) || x.subjectAltName?.split(",").length !== 1 || !x.publicKey.export({ type: "spki", format: "der" }).equals(mine)
      || t < new Date(x.validFrom).getTime() || t >= new Date(x.validTo).getTime()) return undefined;
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    const kt = `${keyPath}.${process.pid}.tmp`, ct = `${chainPath}.${process.pid}.tmp`;
    writeFileSync(kt, key.export({ type: "pkcs8", format: "pem" }) as string, { mode: 0o600 }); chmodSync(kt, 0o600);
    writeFileSync(ct, chainPem, { mode: 0o600 }); chmodSync(ct, 0o600);
    renameSync(kt, keyPath); renameSync(ct, chainPath); // the key first: a reader that sees the new chain finds its key
    return (last = { state: "active", name: fqdn(n), notAfter: new Date(x.validTo).toISOString() });
  };

  /** One step: report the addresses if they changed (or daily), then order, poll or renew when due. Never throws. */
  async function ensure(): Promise<LanTlsState> {
    const n = o.name();
    if (!n) { pending = undefined; return (last = { state: "none" }); }
    if (running) return last;
    running = true;
    try {
      const have = current(n);
      const addrs = [...o.addresses()].sort();
      if (addrs.length === 0 && !have) return (last = { state: "no_address", name: fqdn(n) });
      if (now() < retryAt) return last;
      const rk = `${n}|${addrs.join(",")}`;
      if (addrs.length > 0 && (!reported || reported.key !== rk || now() - reported.at >= LAN_HEARTBEAT_MS)) {
        const r = await o.cloud.reportLanAddresses(n, addrs);
        if (r.kind === "cloud_unreachable") return fail("cloud_unreachable");
        if (r.kind === "rate_limited") return fail("rate_limited", r.retryAfterS * 1000);
        if (r.kind === "refused") return fail(r.code);
        reported = { key: rk, at: now() };
      }
      if (pending && pending.name !== n) pending = undefined; // renamed meanwhile: that order is not ours any more
      if (!pending) {
        const sv = readSaved(n);
        if (sv?.orderId && sv.keyPem && now() - sv.lastOrderAt < LAN_MIN_REORDER_MS) {
          try { pending = { orderId: sv.orderId, key: createPrivateKey(sv.keyPem), name: n }; } catch { /* unreadable key: it can't install, the guard below still holds */ }
        }
      }
      if (!pending) {
        if (!due(have)) { failures = 0; return (last = { state: "active", name: fqdn(n), notAfter: new Date(have!.validTo).toISOString() }); }
        if (!reported) return (last = { state: "no_address", name: fqdn(n) });
        const prev = Math.max(readSaved(n)?.lastOrderAt ?? 0, lastOrderMem?.name === n ? lastOrderMem.at : 0);
        if (prev > 0 && now() - prev < LAN_MIN_REORDER_MS) {
          // Ordered recently and nothing to resume: wait, never order again (the CA's weekly limit is not ours to spend).
          return fail("ordered_recently", Math.max(60_000, prev + LAN_MIN_REORDER_MS - now()));
        }
        last = { state: have ? "renewing" : "ordering", name: fqdn(n) };
        const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const r = await o.cloud.orderCert(n, buildCsr(privateKey, fqdn(n)), { lan: true });
        if (r.kind === "cloud_unreachable") return fail("cloud_unreachable");
        if (r.kind === "rate_limited") return fail("rate_limited", r.retryAfterS * 1000);
        if (r.kind === "busy") return fail("order_in_progress", 60_000);
        if (r.kind === "refused") return fail(r.code);
        pending = { orderId: r.orderId, key: privateKey, name: n };
        lastOrderMem = { name: n, at: now() };
        writeSaved({ name: n, lastOrderAt: now(), orderId: r.orderId, keyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string });
        if (r.readyBy !== undefined) last = { state: "queued", name: fqdn(n), readyBy: r.readyBy };
      }
      const started = now();
      const settle = (): void => { pending = undefined; writeSaved({ name: n, lastOrderAt: readSaved(n)?.lastOrderAt ?? lastOrderMem?.at ?? now() }); };
      for (;;) {
        const open = pending;
        if (!open) return fail("order_forgotten", 60_000); // forget() ran mid-poll: the next step resumes from disk or waits, never re-orders
        const p = await o.cloud.pollCert(open.orderId);
        if (p.kind === "done") {
          const key = open.key; settle();
          const s = install(key, p.chainPem, n);
          if (!s) return fail("cert_mismatch");
          failures = 0; retryAt = 0;
          return s;
        }
        if (p.kind === "failed") { settle(); return fail(p.code); }
        if (p.kind === "unknown") { settle(); return fail("order_unknown"); }
        if (p.kind === "cloud_unreachable") return fail("cloud_unreachable");
        if (p.kind === "queued") return (last = { state: "queued", name: fqdn(n), readyBy: p.readyBy }); // a queue can take days: the next call polls again
        last = { state: have ? "renewing" : "ordering", name: fqdn(n) };
        if (now() - started >= firstWaitMs) return last; // still ordering: the next call polls again
        await sleep(pollMs);
      }
    } catch (e) { return fail(e instanceof Error ? e.message.slice(0, 40) : "error"); }
    finally { running = false; }
  }
  /** The name changed or the server was unlinked: its certificate and key go, and nothing is reported or ordered for it again. */
  function forget(): void { for (const f of [chainPath, keyPath]) { try { rmSync(f, { force: true }); } catch { /* gone */ } } last = { state: "none" }; failures = 0; retryAt = 0; reported = undefined; pending = undefined; }
  return { ensure, forget, state: (): LanTlsState => last };
}
