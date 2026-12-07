// The instance registry (C0 registration, docs/design/cloud-connect.md). An instance proves it holds its Ed25519 key by signing
// a challenge; the owner approves on /approve after Google sign-in (a later slice calls `approve`). The cloud stores the
// instance id, its public key and its owner, never the private key.
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { checkName } from "@orcie/contract";

export const SIGN_REGISTER = "orcie-c0-register\n";
export const CHALLENGE_TTL_S = 10 * 60;
/** How long after the owner approved a registration its first claim of the name shown on that page is approved at once. */
export const FIRST_NAME_S = 30 * 60;
const MAX_PENDING_TOTAL = 5_000;
const MAX_PENDING_PER_CLIENT = 20;
const B64U = /^[A-Za-z0-9_-]+$/;
export const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;

export type StartResult = { ok: true; requestId: string; challenge: string } | { ok: false; code: "malformed" | "rate_limited" };
export type CompleteResult =
  | { status: "registered"; instanceId: string }
  | { status: "waiting" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "unknown" };
export type ApproveResult = { ok: true; instanceId: string } | { ok: false; code: "unknown" | "expired" | "already_decided" | "key_registered" };

const token = (bytes: number): string => randomBytes(bytes).toString("base64url");

export function ed25519FromRaw(x: string) {
  if (!B64U.test(x) || Buffer.from(x, "base64url").length !== 32 || x.length !== 43) return undefined;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; }
}

export class Registry {
  private readonly db: DatabaseSync;

  constructor(o: { dbPath: string; nowMs?: () => number }) {
    this.nowMs = o.nowMs ?? Date.now;
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS instances (instance_id TEXT PRIMARY KEY, public_key TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, created INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS registrations (
        request_id TEXT PRIMARY KEY, public_key TEXT NOT NULL, challenge TEXT NOT NULL, created INTEGER NOT NULL, client TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', owner TEXT, instance_id TEXT
      );
    `);
    // The name typed at Connect, shown on the approve page, and when that page was approved (the first-name grant).
    const cols = new Set((this.db.prepare("PRAGMA table_info(registrations)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!cols.has("name")) this.db.exec("ALTER TABLE registrations ADD COLUMN name TEXT");
    if (!cols.has("approved_at")) this.db.exec("ALTER TABLE registrations ADD COLUMN approved_at INTEGER");
  }
  private readonly nowMs: () => number;

  close(): void { this.db.close(); }
  private nowS(): number { return Math.floor(this.nowMs() / 1000); }

  /** Step 1: a new request. `client` is the rate-limit address, only used to cap how many pending requests one address holds. */
  start(publicKey: unknown, client: string, name?: unknown): StartResult {
    if (typeof publicKey !== "string" || !ed25519FromRaw(publicKey)) return { ok: false, code: "malformed" };
    if (name !== undefined && checkName(name) !== "ok") return { ok: false, code: "malformed" };
    const now = this.nowS();
    this.db.prepare("DELETE FROM registrations WHERE created < ?").run(now - 3600); // keep an hour of history, then forget
    const total = (this.db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE state = 'pending' AND created >= ?").get(now - CHALLENGE_TTL_S) as { n: number }).n;
    const mine = (this.db.prepare("SELECT COUNT(*) AS n FROM registrations WHERE state = 'pending' AND created >= ? AND client = ?").get(now - CHALLENGE_TTL_S, client) as { n: number }).n;
    if (total >= MAX_PENDING_TOTAL || mine >= MAX_PENDING_PER_CLIENT) return { ok: false, code: "rate_limited" };
    const requestId = token(16), challenge = token(32);
    this.db.prepare("INSERT INTO registrations (request_id, public_key, challenge, created, client, name) VALUES (?, ?, ?, ?, ?, ?)").run(requestId, publicKey, challenge, now, client, typeof name === "string" ? name : null);
    return { ok: true, requestId, challenge };
  }

  /** What /approve shows the owner: only the request's age and a short fingerprint of the key. Undefined when unknown or expired. */
  pending(requestId: string): { fingerprint: string; name?: string } | undefined {
    const r = this.row(requestId);
    if (!r || r.state !== "pending" || r.created + CHALLENGE_TTL_S < this.nowS()) return undefined;
    return { fingerprint: r.public_key.slice(0, 8), ...(r.name ? { name: r.name } : {}) };
  }

  /**
   * The first-name grant, used up by the instance's first name claim whatever it asks for: true only when that claim is for
   * exactly the name the owner saw on the approve page, within FIRST_NAME_S of approving it. Any later claim gets false.
   */
  takeFirstName(instanceId: string, name: string): boolean {
    const r = this.db.prepare("SELECT request_id, name, approved_at FROM registrations WHERE instance_id = ? AND state = 'approved' AND name IS NOT NULL ORDER BY approved_at DESC LIMIT 1").get(instanceId) as { request_id: string; name: string; approved_at: number | null } | undefined;
    this.db.prepare("UPDATE registrations SET name = NULL WHERE instance_id = ?").run(instanceId);
    return !!r && r.name === name && r.approved_at !== null && this.nowS() - r.approved_at <= FIRST_NAME_S;
  }

  /** The owner approved (called by /approve after Google sign-in). A key already registered to another owner is never taken over. */
  approve(requestId: string, owner: string): ApproveResult {
    const r = this.row(requestId);
    if (!r) return { ok: false, code: "unknown" };
    if (r.created + CHALLENGE_TTL_S < this.nowS()) return { ok: false, code: "expired" };
    if (r.state !== "pending") return { ok: false, code: "already_decided" };
    const have = this.db.prepare("SELECT instance_id, owner, revoked FROM instances WHERE public_key = ?").get(r.public_key) as { instance_id: string; owner: string; revoked: number } | undefined;
    if (have && (have.owner !== owner || have.revoked)) return { ok: false, code: "key_registered" };
    const instanceId = have?.instance_id ?? token(16);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!have) this.db.prepare("INSERT INTO instances (instance_id, public_key, owner, created) VALUES (?, ?, ?, ?)").run(instanceId, r.public_key, owner, this.nowS());
      this.db.prepare("UPDATE registrations SET state = 'approved', owner = ?, instance_id = ?, approved_at = ? WHERE request_id = ?").run(owner, instanceId, this.nowS(), requestId);
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
    return { ok: true, instanceId };
  }

  deny(requestId: string): boolean {
    const r = this.row(requestId);
    if (!r || r.state !== "pending") return false;
    this.db.prepare("UPDATE registrations SET state = 'denied' WHERE request_id = ?").run(requestId);
    return true;
  }

  /**
   * Step 3: the instance proves its key. A signature that doesn't verify is "unknown", the same answer as for a request that
   * doesn't exist, so only the holder of the key learns the state. Asking again after approval returns the same id.
   */
  complete(requestId: string, signature: unknown): CompleteResult {
    if (!REQUEST_ID.test(requestId) || typeof signature !== "string" || !B64U.test(signature)) return { status: "unknown" };
    const r = this.row(requestId);
    const sig = Buffer.from(signature, "base64url");
    const pub = r ? ed25519FromRaw(r.public_key) : undefined;
    if (!r || !pub || sig.length !== 64 || !verify(null, Buffer.from(SIGN_REGISTER + r.challenge), pub, sig)) return { status: "unknown" };
    if (r.state === "approved" && r.instance_id) {
      const inst = this.db.prepare("SELECT revoked FROM instances WHERE instance_id = ?").get(r.instance_id) as { revoked: number } | undefined;
      return inst && !inst.revoked ? { status: "registered", instanceId: r.instance_id } : { status: "denied" };
    }
    if (r.state === "denied") return { status: "denied" };
    if (r.created + CHALLENGE_TTL_S < this.nowS()) return { status: "expired" };
    return { status: "waiting" };
  }

  /** For the owner lookup and the exchange later: an active instance by id. */
  instance(instanceId: string): { publicKey: string; owner: string } | undefined {
    const r = this.db.prepare("SELECT public_key, owner FROM instances WHERE instance_id = ? AND revoked = 0").get(instanceId) as { public_key: string; owner: string } | undefined;
    return r ? { publicKey: r.public_key, owner: r.owner } : undefined;
  }

  /** An instance by id, revoked or not (the name routes need to tell a revoked one from an unknown one). */
  instanceAny(instanceId: string): { publicKey: string; owner: string; revoked: boolean } | undefined {
    const r = this.db.prepare("SELECT public_key, owner, revoked FROM instances WHERE instance_id = ?").get(instanceId) as { public_key: string; owner: string; revoked: number } | undefined;
    return r ? { publicKey: r.public_key, owner: r.owner, revoked: r.revoked === 1 } : undefined;
  }

  /** Disconnect (the instance's own signed request): the instance and its registration rows are gone, so the same key can register again. */
  remove(instanceId: string): boolean {
    this.db.prepare("DELETE FROM registrations WHERE instance_id = ?").run(instanceId);
    return this.db.prepare("DELETE FROM instances WHERE instance_id = ?").run(instanceId).changes > 0;
  }

  revoke(instanceId: string): boolean {
    return this.db.prepare("UPDATE instances SET revoked = 1 WHERE instance_id = ?").run(instanceId).changes > 0;
  }

  private row(requestId: string): { request_id: string; public_key: string; challenge: string; created: number; state: string; owner: string | null; instance_id: string | null; name: string | null } | undefined {
    if (!REQUEST_ID.test(requestId)) return undefined;
    return this.db.prepare("SELECT request_id, public_key, challenge, created, state, owner, instance_id, name FROM registrations WHERE request_id = ?").get(requestId) as never;
  }
}
