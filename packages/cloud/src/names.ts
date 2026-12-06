// C1 names at the cloud (cloud-connect.md, "C1 interface"). One name per instance, first come first served, taken only after
// the owner approves it on /approve. A released name is held 30 days for its owner: browsers still hold that owner's __Host-
// cookie for it. Instances come from C0's registry; until C0's endpoints exist, `addInstance` is how they get here (tests, ops).
import { randomBytes, type KeyObject } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { checkName } from "@orcie/contract";

export const HOLD_S = 30 * 24 * 3600;
export const REQUEST_TTL_S = 15 * 60;
export const NONCE_TTL_S = 120;

export type ClaimResult = { ok: true; requestId: string } | { ok: false; code: "name_invalid" | "name_reserved" | "name_taken" | "nonce_reused" | "unknown_instance" };
export type CompleteResult = { kind: "waiting" } | { kind: "approved"; name: string; changed: boolean } | { kind: "refused" } | { kind: "not_found" } | { kind: "error"; code: "name_taken" | "name_held" | "name_invalid" | "name_reserved" };
export interface NameView { name: string; instanceId: string; publicKey: string; revoked: boolean }

export class NameStore {
  private readonly db: DatabaseSync;
  constructor(private readonly o: { dbPath: string; nowS?: () => number }) {
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS instances (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, owner TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS names (name TEXT PRIMARY KEY, instance_id TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS held (name TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, name TEXT NOT NULL, state TEXT NOT NULL, until INTEGER NOT NULL, changed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS nonces (instance_id TEXT NOT NULL, nonce TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (instance_id, nonce));`);
  }
  private now() { return (this.o.nowS ?? (() => Math.floor(Date.now() / 1000)))(); }
  close() { this.db.close(); }

  /** C0's registry fills this; `publicKey` is the raw Ed25519 key in base64url. */
  addInstance(id: string, publicKey: string, owner: string): void {
    this.db.prepare("INSERT INTO instances (id, public_key, owner) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET public_key = excluded.public_key, owner = excluded.owner").run(id, publicKey, owner);
  }
  instance(id: string): { publicKey: string; owner: string; revoked: boolean } | undefined {
    const r = this.db.prepare("SELECT public_key, owner, revoked FROM instances WHERE id = ?").get(id) as { public_key: string; owner: string; revoked: number } | undefined;
    return r && { publicKey: r.public_key, owner: r.owner, revoked: r.revoked === 1 };
  }
  /** Each nonce once per instance (kept past the 30 s drift window). False: seen before. */
  useNonce(instanceId: string, nonce: string): boolean {
    const now = this.now();
    this.db.prepare("DELETE FROM nonces WHERE until < ?").run(now);
    try { this.db.prepare("INSERT INTO nonces (instance_id, nonce, until) VALUES (?, ?, ?)").run(instanceId, nonce, now + NONCE_TTL_S); return true; } catch { return false; }
  }
  /** Whether `name` can go to `owner` now: not someone else's name, not held for someone else. */
  private blocked(name: string, instanceId: string, owner: string): "name_taken" | "name_held" | undefined {
    const n = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    if (n && n.instance_id !== instanceId) return "name_taken";
    const h = this.db.prepare("SELECT owner FROM held WHERE name = ? AND until > ?").get(name, this.now()) as { owner: string } | undefined;
    if (h && h.owner !== owner) return "name_held";
    return undefined;
  }
  claim(instanceId: string, name: string): ClaimResult {
    const inst = this.instance(instanceId);
    if (!inst || inst.revoked) return { ok: false, code: "unknown_instance" };
    const c = checkName(name);
    if (c !== "ok") return { ok: false, code: c };
    // A held name reads as taken to anyone else: the claim can't tell a stranger whose it was.
    if (this.blocked(name, instanceId, inst.owner)) return { ok: false, code: "name_taken" };
    const id = `nr_${randomBytes(18).toString("base64url")}`;
    this.db.prepare("DELETE FROM requests WHERE until < ?").run(this.now());
    this.db.prepare("INSERT INTO requests (id, instance_id, name, state, until) VALUES (?, ?, ?, 'pending', ?)").run(id, instanceId, name, this.now() + REQUEST_TTL_S);
    return { ok: true, requestId: id };
  }
  request(id: string): { instanceId: string; name: string; state: string; changed: boolean } | undefined {
    const r = this.db.prepare("SELECT instance_id, name, state, changed FROM requests WHERE id = ? AND until > ?").get(id, this.now()) as { instance_id: string; name: string; state: string; changed: number } | undefined;
    return r && { instanceId: r.instance_id, name: r.name, state: r.state, changed: r.changed === 1 };
  }
  /** The owner's answer on /approve (purpose `name`). */
  decide(id: string, approve: boolean): boolean {
    return Number(this.db.prepare("UPDATE requests SET state = ? WHERE id = ? AND state = 'pending' AND until > ?").run(approve ? "approved" : "refused", id, this.now()).changes) === 1;
  }
  /**
   * The instance asks how its claim went. Only the instance that made it gets an answer (anyone else: not_found). An approved
   * claim is checked again here (the hold can refuse a claim the owner already approved), then takes effect: the instance's old
   * name, if any, is released and held 30 days for its owner, and `changed` tells the instance to end every session (QA).
   */
  complete(id: string, instanceId: string): CompleteResult {
    const r = this.request(id);
    if (!r || r.instanceId !== instanceId) return { kind: "not_found" };
    if (r.state === "pending") return { kind: "waiting" };
    if (r.state === "refused") return { kind: "refused" };
    if (r.state === "done") return { kind: "approved", name: r.name, changed: r.changed };
    const inst = this.instance(instanceId);
    if (!inst || inst.revoked) return { kind: "not_found" };
    const c = checkName(r.name);
    if (c !== "ok") return { kind: "error", code: c };
    const b = this.blocked(r.name, instanceId, inst.owner);
    if (b) return { kind: "error", code: b };
    const now = this.now();
    let changed = false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const old = this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(instanceId) as { name: string } | undefined;
      if (old && old.name !== r.name) {
        this.db.prepare("DELETE FROM names WHERE name = ?").run(old.name);
        this.db.prepare("INSERT INTO held (name, owner, until) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, until = excluded.until").run(old.name, inst.owner, now + HOLD_S);
      }
      this.db.prepare("INSERT INTO names (name, instance_id, owner, at) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING").run(r.name, instanceId, inst.owner, now);
      this.db.prepare("DELETE FROM held WHERE name = ?").run(r.name);
      changed = old !== undefined && old.name !== r.name;
      this.db.prepare("UPDATE requests SET state = 'done', changed = ? WHERE id = ?").run(changed ? 1 : 0, id);
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    return { kind: "approved", name: r.name, changed };
  }
  /** Releasing (by the owner, or a takedown): the name stops resolving at once and is held 30 days for its owner. */
  release(name: string): boolean {
    const n = this.db.prepare("SELECT owner FROM names WHERE name = ?").get(name) as { owner: string } | undefined;
    if (!n) return false;
    this.db.prepare("DELETE FROM names WHERE name = ?").run(name);
    this.db.prepare("INSERT INTO held (name, owner, until) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, until = excluded.until").run(name, n.owner, this.now() + HOLD_S);
    return true;
  }
  revoke(name: string): void { this.db.prepare("UPDATE names SET revoked = 1 WHERE name = ?").run(name); }
  revokeInstance(id: string): void { this.db.prepare("UPDATE instances SET revoked = 1 WHERE id = ?").run(id); }
  /** What the relay's lookup gets: the name's instance and its current key. A revoked instance reads as revoked. */
  lookup(name: string): NameView | undefined {
    const r = this.db.prepare("SELECT n.name, n.instance_id, n.revoked, i.public_key, i.revoked AS irev FROM names n JOIN instances i ON i.id = n.instance_id WHERE n.name = ?").get(name) as { name: string; instance_id: string; revoked: number; public_key: string; irev: number } | undefined;
    return r && { name: r.name, instanceId: r.instance_id, publicKey: r.public_key, revoked: r.revoked === 1 || r.irev === 1 };
  }
}
