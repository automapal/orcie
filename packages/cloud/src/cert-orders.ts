// D97(a) slice 3: certificate order state for instance names. Pure logic behind two small interfaces (a DNS provider and an ACME client), so
// tests use fakes and nothing here talks to Cloudflare or Let's Encrypt. Off unless the cloud is wired with both. Author: automapal-backend-dev-2.
import { X509Certificate, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export interface DnsProvider {
  /** Adds a TXT record; returns the provider's id for exactly that record. */
  addTxt(fqdn: string, value: string): Promise<string>;
  /** Removes one record by the id addTxt returned, never by name. */
  removeRecord(id: string): Promise<void>;
}
export interface AcmeClient {
  /** Runs DNS-01 for `name`: calls `publish(fqdn, value)` to set the challenge, validates, issues for the CSR; returns the chain PEM. Throws AcmeError. */
  order(name: string, csrPem: string, publish: (fqdn: string, value: string) => Promise<void>): Promise<string>;
  revoke(chainPem: string, reason: "cessationOfOperation"): Promise<void>;
}
export class AcmeError extends Error { constructor(readonly type: string) { super(type); } }

export const ORDER_TIMEOUT_MS = 15 * 60_000;
export const PER_INSTANCE_PER_DAY = 3;
/** First certificates a week across the fleet, public and (D144) home-network names together: every name sits under
 *  automapal.com, so one CA limit covers them all (Let's Encrypt: about 50 a week). A log line at NEW_NAMES_ALERT. */
export const NEW_NAMES_PER_WEEK = 40, NEW_NAMES_ALERT = 35;
/** D144: past the weekly cap a first order waits in a queue (FIFO) and goes out when the week has room; at most this many wait.
 *  The queue is memory only: after a restart a queued order's poll is a 404 and the instance orders again. */
export const MAX_QUEUED = NEW_NAMES_PER_WEEK;
const DAY = 86_400_000, WEEK = 7 * DAY;

export type OrderState = { id: string; instanceId: string; name: string; status: "queued" | "pending" | "done" | "error"; /** queued: when its slot opens (ms), at the latest */ readyBy?: number; chain?: string; error?: "acme_failed" | "acme_timeout" | "name_gone"; acmeType?: string; startedAt: number };
export type StartResult = { ok: true; orderId: string; readyBy?: number } | { ok: false; why: "order_in_progress" | "rate_limited"; retryAfter?: number };

export class CertOrders {
  private orders = new Map<string, OrderState>();
  private starts = new Map<string, number[]>();   // instanceId -> order start times (per-instance daily limit)
  private newNames: number[] = [];                  // start times of orders that were a name's first (weekly global limit)
  private issuedNames = new Set<string>();          // names that have had a cert; a renewal doesn't count globally
  /** Every unexpired chain issued for a name that has not been revoked yet: a renewal adds one, it never replaces. Kept until its revoke succeeds. */
  private chains = new Map<string, Array<{ chain: string; notAfter: number; gone: boolean }>>();
  private cancelled = new Set<string>();             // order ids whose name went while they ran
  private queue: Array<{ st: OrderState; csr: string }> = []; // D144: first orders waiting for room in the week, oldest first
  private db?: DatabaseSync;
  /** `dbPath`: keeps the issued chains (so a restart can still revoke them) and the order starts (so a restart doesn't reset the limits). No private key is ever here. */
  constructor(private o: { dns: DnsProvider; acme: AcmeClient; now?: () => number; timeoutMs?: number; dbPath?: string; log?: (line: string) => void }) {
    if (!o.dbPath) return;
    const db = this.db = new DatabaseSync(o.dbPath);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    db.exec("CREATE TABLE IF NOT EXISTS cert_chains2 (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, chain TEXT NOT NULL, not_after INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS cert_starts (instance_id TEXT NOT NULL, at INTEGER NOT NULL, is_new INTEGER NOT NULL)");
    const t = this.now();
    db.prepare("DELETE FROM cert_starts WHERE at < ?").run(t - WEEK);
    db.prepare("DELETE FROM cert_chains2 WHERE not_after < ?").run(t);
    for (const r of db.prepare("SELECT name, chain, not_after, gone FROM cert_chains2 ORDER BY id").all() as Array<{ name: string; chain: string; not_after: number; gone: number }>) { this.addChain(r.name, r.chain, r.not_after, r.gone === 1, false); if (r.gone !== 1) this.issuedNames.add(r.name); }
    for (const r of db.prepare("SELECT instance_id, at, is_new FROM cert_starts ORDER BY at").all() as Array<{ instance_id: string; at: number; is_new: number }>) {
      this.starts.set(r.instance_id, [...(this.starts.get(r.instance_id) ?? []), r.at]); if (r.is_new) this.newNames.push(r.at);
    }
  }
  close(): void { this.db?.close(); }
  private addChain(name: string, chain: string, notAfter: number, gone: boolean, save = true): void {
    this.chains.set(name, [...(this.chains.get(name) ?? []), { chain, notAfter, gone }]);
    if (save) this.db?.prepare("INSERT INTO cert_chains2 (name, chain, not_after, gone) VALUES (?, ?, ?, ?)").run(name, chain, notAfter, gone ? 1 : 0);
  }
  private notAfterOf(chain: string): number {
    try { return new Date(new X509Certificate(chain.slice(chain.indexOf("-----BEGIN CERTIFICATE-----"))).validTo).getTime(); } catch { return this.now() + 100 * DAY; } // unreadable: keep it long enough to retry
  }
  private now() { return (this.o.now ?? Date.now)(); }

  start(instanceId: string, name: string, csrPem: string): StartResult {
    const t = this.now();
    this.expire();
    for (const s of this.orders.values()) if (s.instanceId === instanceId && (s.status === "pending" || s.status === "queued")) return { ok: false, why: "order_in_progress" };
    const mine = (this.starts.get(instanceId) ?? []).filter((x) => t - x < DAY);
    if (mine.length >= PER_INSTANCE_PER_DAY) return { ok: false, why: "rate_limited", retryAfter: Math.ceil((mine[0]! + DAY - t) / 1000) };
    const isNew = !this.issuedNames.has(name);
    this.newNames = this.newNames.filter((x) => t - x < WEEK);
    if (isNew && (this.queue.length > 0 || this.newNames.length >= NEW_NAMES_PER_WEEK)) {
      // D144: the week is full. Queued behind the others; its slot is the one the i-th oldest first order of the week frees.
      if (this.queue.length >= MAX_QUEUED) return { ok: false, why: "rate_limited", retryAfter: Math.ceil((this.newNames[0]! + WEEK - t) / 1000) };
      const i = this.queue.length, len = this.newNames.length;
      const readyBy = len ? this.newNames[i % len]! + WEEK * (Math.floor(i / len) + 1) : t;
      mine.push(t); this.starts.set(instanceId, mine);
      const st: OrderState = { id: randomUUID(), instanceId, name, status: "queued", readyBy, startedAt: t };
      this.orders.set(st.id, st); this.queue.push({ st, csr: csrPem });
      return { ok: true, orderId: st.id, readyBy };
    }
    mine.push(t); this.starts.set(instanceId, mine);
    const st: OrderState = { id: randomUUID(), instanceId, name, status: "pending", startedAt: t };
    this.launch(st, csrPem, isNew);
    return { ok: true, orderId: st.id };
  }
  private launch(st: OrderState, csr: string, isNew: boolean): void {
    const t = this.now();
    if (isNew) {
      this.newNames.push(t);
      if (this.newNames.length === NEW_NAMES_ALERT) (this.o.log ?? ((l: string) => process.stderr.write(`${l}\n`)))(`orcie-cloud: ${NEW_NAMES_ALERT} first certificates in 7 days (cap ${NEW_NAMES_PER_WEEK}); ask the CA for a higher limit`);
    }
    this.db?.prepare("INSERT INTO cert_starts (instance_id, at, is_new) VALUES (?, ?, ?)").run(st.instanceId, t, isNew ? 1 : 0);
    st.status = "pending"; st.startedAt = t; delete st.readyBy;
    this.orders.set(st.id, st);
    void this.run(st, csr);
  }
  /** D144: sends queued first orders, oldest first, while the week has room. Runs on every start, poll and revoke retry. */
  pump(): void {
    const t = this.now();
    this.newNames = this.newNames.filter((x) => t - x < WEEK);
    while (this.queue.length && this.newNames.length < NEW_NAMES_PER_WEEK) {
      const q = this.queue.shift()!;
      this.launch(q.st, q.csr, !this.issuedNames.has(q.st.name));
    }
  }

  private async run(st: OrderState, csr: string): Promise<void> {
    let recordId: string | undefined;
    try {
      const chain = await this.o.acme.order(st.name, csr, async (fqdn, value) => { recordId = await this.o.dns.addTxt(fqdn, value); });
      if (st.status === "pending" && !this.cancelled.has(st.id)) { st.status = "done"; st.chain = chain; this.issuedNames.add(st.name); this.addChain(st.name, chain, this.notAfterOf(chain), false); }
      else {
        // The name went (or the order timed out) while the CA was working: the certificate exists, so it is revoked, and the order ends as an error.
        if (st.status === "pending") { st.status = "error"; st.error = "name_gone"; }
        this.addChain(st.name, chain, this.notAfterOf(chain), true); await this.revokeChains(st.name);
      }
    } catch (e) {
      if (st.status === "pending") { st.status = "error"; st.error = "acme_failed"; st.acmeType = e instanceof AcmeError ? e.type : "unknown"; }
    } finally {
      if (recordId) await this.o.dns.removeRecord(recordId).catch(() => {}); // only this order's own record
    }
  }

  /** Pending orders older than the timeout end in error/acme_timeout, freeing the instance's slot. */
  private expire(): void {
    this.pump();
    const t = this.now(), lim = this.o.timeoutMs ?? ORDER_TIMEOUT_MS;
    for (const s of this.orders.values()) if (s.status === "pending" && t - s.startedAt > lim) { s.status = "error"; s.error = "acme_timeout"; }
  }

  /** The order, only for the instance that made it. */
  get(instanceId: string, orderId: string): OrderState | undefined {
    this.expire();
    const s = this.orders.get(orderId);
    return s && s.instanceId === instanceId ? s : undefined;
  }

  /** The name stopped being the instance's (rename, release, delete, instance revoke): every unexpired certificate issued for it is revoked, orders
   *  still running for it end when they finish (and their certificate is revoked too). A revoke that fails stays queued for `retryRevokes`. */
  async revokeName(name: string): Promise<void> {
    this.issuedNames.delete(name);
    for (const o of this.orders.values()) if (o.name === name && o.status === "pending") this.cancelled.add(o.id);
    for (const q of this.queue) if (q.st.name === name) { q.st.status = "error"; q.st.error = "name_gone"; delete q.st.readyBy; } // never sent
    this.queue = this.queue.filter((q) => q.st.status === "queued");
    for (const c of this.chains.get(name) ?? []) c.gone = true;
    this.db?.prepare("UPDATE cert_chains2 SET gone = 1 WHERE name = ?").run(name);
    await this.revokeChains(name);
  }
  private async revokeChains(name: string): Promise<void> {
    const t = this.now();
    const keep: Array<{ chain: string; notAfter: number; gone: boolean }> = [];
    for (const c of this.chains.get(name) ?? []) {
      if (c.notAfter <= t) { this.db?.prepare("DELETE FROM cert_chains2 WHERE name = ? AND chain = ?").run(name, c.chain); continue; } // expired: nothing left to revoke
      if (!c.gone) { keep.push(c); continue; }
      try { await this.o.acme.revoke(c.chain, "cessationOfOperation"); this.db?.prepare("DELETE FROM cert_chains2 WHERE name = ? AND chain = ?").run(name, c.chain); }
      catch { keep.push(c); } // kept: retryRevokes tries again
    }
    if (keep.length) this.chains.set(name, keep); else this.chains.delete(name);
  }
  /** Tries again every certificate whose name is gone and whose revoke failed. Called on a timer. */
  async retryRevokes(): Promise<void> { this.pump(); for (const name of [...this.chains.keys()]) await this.revokeChains(name); }
}
