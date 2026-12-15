// D97(a) slice 3: the instance's side of a certificate order. When the active name has no usable certificate, or one with a third of its
// life left, it sends a CSR (its own P-256 key; the key never leaves), polls the cloud, checks what comes back (the leaf matches our key and
// is for exactly our name, and is valid now) and writes `instance-tls.crt` atomically. The tunnel's 5-second watcher and the cert source
// (instance-tls-cert.ts) pick it up for new connections; open streams are not touched. Off by default. Author: automapal-backend-dev-2.
import { X509Certificate, createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { renameWithRetry } from "./platform.js";
import { join } from "node:path";
import type { CloudSignIn } from "./cloud-client.js";
import { buildCsr } from "./instance-tls-csr.js";
import { TLS_KEY_FILE } from "./instance-tls-key.js";
import { TLS_CERT_FILE, defaultTlsDir } from "./instance-tls-cert.js";

export const GIVE_UP_MS = 20 * 60_000;          // the cloud's own limit is 15 minutes; without an answer in 20 the instance ends the wait too
export const RETRY_MS = 3_600_000;               // hourly retry after a failure, doubling to 6 hours
export type CertState = { state: "none" | "ordering" | "active" | "renewing" | "waiting" | "error"; fingerprint?: string; notAfter?: string; retryAt?: string; error?: string };

export const spkiFingerprint = (certPem: string): string => createHash("sha256").update(new X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" })).digest("hex");

/** The certificate on disk beside the server key, for `orcie status` (no server needed): its SPKI fingerprint and end date, or undefined. */
export function readInstanceCert(dir: string = defaultTlsDir()): { fingerprint: string; notAfter: string } | undefined {
  try { const pem = readFileSync(join(dir, TLS_CERT_FILE), "utf8"); return { fingerprint: spkiFingerprint(pem), notAfter: new Date(new X509Certificate(pem).validTo).toISOString() }; } catch { return undefined; }
}

export function createCertOrderer(o: {
  dir: string;
  cloud: Pick<CloudSignIn, "orderCert" | "pollCert">;
  name: () => string | undefined;                // the active approved name, or undefined
  nameDomain: string;
  now?: () => number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = o.now ?? Date.now, pollMs = o.pollMs ?? 5_000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  const certPath = join(o.dir, TLS_CERT_FILE), keyPath = join(o.dir, TLS_KEY_FILE);
  let running = false, failures = 0, retryAt = 0, last: CertState = { state: "none" };
  const fqdn = (n: string) => `${n}.${o.nameDomain}`;

  const current = (n: string): { x: X509Certificate; pem: string } | undefined => {
    try {
      const pem = readFileSync(certPath, "utf8"), x = new X509Certificate(pem);
      if (!x.checkHost(fqdn(n)) || !x.checkPrivateKey(createPrivateKey(readFileSync(keyPath, "utf8")))) return undefined;
      return { x, pem };
    } catch { return undefined; }
  };
  /** Needs an order: none, expired, or a third of the lifetime or less left. */
  const due = (c: { x: X509Certificate } | undefined): boolean => {
    if (!c) return true;
    const a = new Date(c.x.validFrom).getTime(), b = new Date(c.x.validTo).getTime(), t = now();
    return t >= b || b - t <= (b - a) / 3;
  };
  const describe = (c: { x: X509Certificate; pem: string }): Pick<CertState, "fingerprint" | "notAfter"> => ({ fingerprint: spkiFingerprint(c.pem), notAfter: new Date(c.x.validTo).toISOString() });

  const fail = (why: string, waitMs?: number): CertState => {
    failures++; const wait = waitMs ?? Math.min(RETRY_MS * 2 ** Math.min(failures - 1, 3), 6 * RETRY_MS);
    retryAt = now() + wait;
    return (last = { state: waitMs !== undefined ? "waiting" : "error", error: why, retryAt: new Date(retryAt).toISOString() });
  };

  /** Orders when one is due (and not too soon after a failure); resolves with the state. Never throws. Safe to call often. */
  async function ensure(): Promise<CertState> {
    const n = o.name();
    if (!n) return (last = { state: "none" });
    const have = current(n);
    if (!due(have)) { failures = 0; return (last = { state: "active", ...describe(have!) }); }
    if (running) return last;
    if (now() < retryAt) return last;
    running = true;
    try {
      last = { state: have ? "renewing" : "ordering", ...(have ? describe(have) : {}) };
      const key = createPrivateKey(readFileSync(keyPath, "utf8"));
      const r = await o.cloud.orderCert(n, buildCsr(key, fqdn(n)));
      if (r.kind === "cloud_unreachable") return fail("cloud_unreachable");
      if (r.kind === "rate_limited") return fail("rate_limited", r.retryAfterS * 1000);
      if (r.kind === "busy") return fail("order_in_progress", 60_000);
      if (r.kind === "refused") return fail(r.code);
      const started = now();
      for (;;) {
        if (o.name() !== n) return (last = { state: "none" });                // renamed or released meanwhile: this order is not ours any more
        const p = await o.cloud.pollCert(r.orderId);
        if (p.kind === "done") {
          const x = new X509Certificate(p.chainPem);                           // the first PEM block is the leaf
          const mine = createPublicKey(createPrivateKey(readFileSync(keyPath, "utf8"))).export({ type: "spki", format: "der" });
          const t = now();
          if (!x.checkHost(fqdn(n)) || x.subjectAltName?.split(",").length !== 1 || !x.publicKey.export({ type: "spki", format: "der" }).equals(mine)
            || t < new Date(x.validFrom).getTime() || t >= new Date(x.validTo).getTime()) return fail("cert_mismatch");
          const tmp = `${certPath}.${process.pid}.tmp`;
          writeFileSync(tmp, p.chainPem, { mode: 0o600 }); chmodSync(tmp, 0o600); renameWithRetry(tmp, certPath);
          failures = 0; retryAt = 0;
          return (last = { state: "active", ...describe({ x, pem: p.chainPem }) });
        }
        if (p.kind === "failed") return fail(p.code);
        if (p.kind === "unknown") return fail("order_unknown");
        if (now() - started > GIVE_UP_MS) return fail("acme_timeout");
        await sleep(pollMs);
      }
    } catch (e) { return fail(e instanceof Error ? e.message.slice(0, 40) : "error"); }
    finally { running = false; }
  }
  /** The old name's certificate and key go (rename, release, Disconnect). The next order makes a fresh key on its own. */
  function forget(): void { for (const f of [certPath, keyPath]) { try { if (existsSync(f)) rmSync(f); } catch { /* gone */ } } last = { state: "none" }; failures = 0; retryAt = 0; }
  return { ensure, forget, state: (): CertState => last };
}
