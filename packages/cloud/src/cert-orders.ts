// D97(a) slice 3: certificate order state for instance names. Pure logic behind two small interfaces (a DNS provider and an ACME client), so
// tests use fakes and nothing here talks to Cloudflare or Let's Encrypt. Off unless the cloud is wired with both. Author: automapal-backend-dev-2.
import { randomUUID } from "node:crypto";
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
export const NEW_NAMES_PER_WEEK = 30;
const DAY = 86_400_000, WEEK = 7 * DAY;

export type OrderState = { id: string; instanceId: string; name: string; status: "pending" | "done" | "error"; chain?: string; error?: "acme_failed" | "acme_timeout"; acmeType?: string; startedAt: number };
export type StartResult = { ok: true; orderId: string } | { ok: false; why: "order_in_progress" | "rate_limited"; retryAfter?: number };

export class CertOrders {
  private orders = new Map<string, OrderState>();
  private starts = new Map<string, number[]>();   // instanceId -> order start times (per-instance daily limit)
  private newNames: number[] = [];                  // start times of orders that were a name's first (weekly global limit)
  private issuedNames = new Set<string>();          // names that have had a cert; a renewal doesn't count globally
  private chains = new Map<string, string>();       // name -> issued chain, for revoking
  private db?: DatabaseSync;
  /** `dbPath`: keeps the issued chains (so a restart can still revoke them) and the order starts (so a restart doesn't reset the limits). No private key is ever here. */
  constructor(private o: { dns: DnsProvider; acme: AcmeClient; now?: () => number; timeoutMs?: number; dbPath?: string }) {
    if (!o.dbPath) return;
    const db = this.db = new DatabaseSync(o.dbPath);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    db.exec("CREATE TABLE IF NOT EXISTS cert_chains (name TEXT PRIMARY KEY, chain TEXT NOT NULL); CREATE TABLE IF NOT EXISTS cert_starts (instance_id TEXT NOT NULL, at INTEGER NOT NULL, is_new INTEGER NOT NULL)");
    const t = this.now();
    db.prepare("DELETE FROM cert_starts WHERE at < ?").run(t - WEEK);
    for (const r of db.prepare("SELECT name, chain FROM cert_chains").all() as Array<{ name: string; chain: string }>) { this.chains.set(r.name, r.chain); this.issuedNames.add(r.name); }
    for (const r of db.prepare("SELECT instance_id, at, is_new FROM cert_starts ORDER BY at").all() as Array<{ instance_id: string; at: number; is_new: number }>) {
      this.starts.set(r.instance_id, [...(this.starts.get(r.instance_id) ?? []), r.at]); if (r.is_new) this.newNames.push(r.at);
    }
  }
  close(): void { this.db?.close(); }
  private now() { return (this.o.now ?? Date.now)(); }

  start(instanceId: string, name: string, csrPem: string): StartResult {
    const t = this.now();
    this.expire();
    for (const s of this.orders.values()) if (s.instanceId === instanceId && s.status === "pending") return { ok: false, why: "order_in_progress" };
    const mine = (this.starts.get(instanceId) ?? []).filter((x) => t - x < DAY);
    if (mine.length >= PER_INSTANCE_PER_DAY) return { ok: false, why: "rate_limited", retryAfter: Math.ceil((mine[0]! + DAY - t) / 1000) };
    const isNew = !this.issuedNames.has(name);
    this.newNames = this.newNames.filter((x) => t - x < WEEK);
    if (isNew && this.newNames.length >= NEW_NAMES_PER_WEEK) return { ok: false, why: "rate_limited", retryAfter: Math.ceil((this.newNames[0]! + WEEK - t) / 1000) };
    mine.push(t); this.starts.set(instanceId, mine);
    if (isNew) this.newNames.push(t);
    this.db?.prepare("INSERT INTO cert_starts (instance_id, at, is_new) VALUES (?, ?, ?)").run(instanceId, t, isNew ? 1 : 0);
    const st: OrderState = { id: randomUUID(), instanceId, name, status: "pending", startedAt: t };
    this.orders.set(st.id, st);
    void this.run(st, csrPem);
    return { ok: true, orderId: st.id };
  }

  private async run(st: OrderState, csr: string): Promise<void> {
    let recordId: string | undefined;
    try {
      const chain = await this.o.acme.order(st.name, csr, async (fqdn, value) => { recordId = await this.o.dns.addTxt(fqdn, value); });
      if (st.status === "pending") { st.status = "done"; st.chain = chain; this.issuedNames.add(st.name); this.chains.set(st.name, chain); this.db?.prepare("INSERT OR REPLACE INTO cert_chains (name, chain) VALUES (?, ?)").run(st.name, chain); }
    } catch (e) {
      if (st.status === "pending") { st.status = "error"; st.error = "acme_failed"; st.acmeType = e instanceof AcmeError ? e.type : "unknown"; }
    } finally {
      if (recordId) await this.o.dns.removeRecord(recordId).catch(() => {}); // only this order's own record
    }
  }

  /** Pending orders older than the timeout end in error/acme_timeout, freeing the instance's slot. */
  private expire(): void {
    const t = this.now(), lim = this.o.timeoutMs ?? ORDER_TIMEOUT_MS;
    for (const s of this.orders.values()) if (s.status === "pending" && t - s.startedAt > lim) { s.status = "error"; s.error = "acme_timeout"; }
  }

  /** The order, only for the instance that made it. */
  get(instanceId: string, orderId: string): OrderState | undefined {
    this.expire();
    const s = this.orders.get(orderId);
    return s && s.instanceId === instanceId ? s : undefined;
  }

  /** Revokes the cert issued for `name` (rename, release, delete, instance revoke). No-op without one. */
  async revokeName(name: string): Promise<void> {
    const chain = this.chains.get(name);
    this.chains.delete(name); this.issuedNames.delete(name);
    if (chain) { await this.o.acme.revoke(chain, "cessationOfOperation").catch(() => {}); this.db?.prepare("DELETE FROM cert_chains WHERE name = ?").run(name); }
  }
}
