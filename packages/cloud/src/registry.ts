// The instance registry (C0 registration, docs/design/cloud-connect.md). An instance proves it holds its Ed25519 key by signing
// a challenge; the owner approves on /approve after Google sign-in (a later slice calls `approve`). The cloud stores the
// instance id, its public key and its owner, never the private key.
import { createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { checkName } from "@orcie/contract";

export const SIGN_REGISTER = "orcie-c0-register\n";
/** D84: the signed register. `sig` is the instance key over this label and the fields, one per line. */
export const SIGN_D84_REGISTER = "orcie-d84-register\n";
/** D84: how far the register's `iat` may be from the cloud's clock, in seconds. */
export const D84_IAT_SKEW_S = 10 * 60;
/** D84: the user code's letters: no vowels (no words) and no look-alikes. */
/** D86: wrong codes with one flow token that end the token. */
export const LINK_FLOW_WRONG = 5;
export const USER_CODE_LETTERS = "BCDFGHJKMNPQRSTVWXZ";
/** D84: how long the id_token waits for the instance after approval, if nobody asks for it. */
export const ID_TOKEN_TTL_S = 10 * 60;
/** D84: signed starts one client address may make per hour (each also keeps its nonce, so a nonce is used once). */
export const D84_STARTS_PER_HOUR = 10;
/** D84: the poll interval the instance is told; a poll sooner than this after the last one gets `slow_down`. */
export const D84_INTERVAL_S = 5;
export const CHALLENGE_TTL_S = 10 * 60;
/** How long after the owner approved a registration its first claim of the name shown on that page is approved at once. */
export const FIRST_NAME_S = 30 * 60;
const MAX_PENDING_TOTAL = 5_000;
const MAX_PENDING_PER_CLIENT = 20;
const B64U = /^[A-Za-z0-9_-]+$/;
export const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;

export type StartResult = { ok: true; requestId: string; challenge: string } | { ok: false; code: "malformed" | "rate_limited" };
export type D84StartResult =
  | { ok: true; requestId: string; challenge: string; userCode: string; approveToken: string; linkFlow: string }
  | { ok: false; code: "malformed" | "bad_signature" | "stale" | "rate_limited" };
export type CompleteResult =
  | { status: "registered"; instanceId: string; name?: string; idToken?: string }
  | { status: "waiting" }
  | { status: "denied" }
  | { status: "expired"; d84?: true }
  | { status: "slow_down" }
  | { status: "name_taken" }
  | { status: "unknown" };
export type ApproveResult = { ok: true; instanceId: string } | { ok: false; code: "unknown" | "expired" | "already_decided" | "key_registered" | "name_taken" };

const token = (bytes: number): string => randomBytes(bytes).toString("base64url");
/** 8 letters from USER_CODE_LETTERS, without modulo bias (rejection sampling). */
function makeUserCode(): string {
  let out = "";
  while (out.length < 8) for (const b of randomBytes(16)) if (b < 19 * 13 && out.length < 8) out += USER_CODE_LETTERS[b % 19];
  return out;
}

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
    // D84: the instance's nonce (passed to Google), the user code and approve token, Google's id_token until handed over,
    // and whether it was handed over (every poll after that is "unknown").
    if (!cols.has("link_wrong")) this.db.exec("ALTER TABLE registrations ADD COLUMN link_wrong INTEGER NOT NULL DEFAULT 0");
    for (const c of ["nonce", "user_code", "approve_token", "id_token", "shown_name", "link_flow"]) if (!cols.has(c)) this.db.exec(`ALTER TABLE registrations ADD COLUMN ${c} TEXT`);
    if (!cols.has("handed")) this.db.exec("ALTER TABLE registrations ADD COLUMN handed INTEGER NOT NULL DEFAULT 0");
    if (!cols.has("last_poll")) this.db.exec("ALTER TABLE registrations ADD COLUMN last_poll INTEGER");
    // D84: every signed start, kept an hour: the per-address hourly cap, and each nonce used once even after its request is gone.
    this.db.exec("CREATE TABLE IF NOT EXISTS d84_starts (nonce TEXT PRIMARY KEY, client TEXT NOT NULL, at INTEGER NOT NULL)");
    // #387: when an instance last checked in (a signed call) and when the relay last reported its tunnel open, and its version.
    this.db.exec("CREATE TABLE IF NOT EXISTS instance_status (instance_id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL, tunnel_seen INTEGER, version TEXT NOT NULL DEFAULT '')");
    // #3242: the pairwise sub each exchange handed an instance and the cloud account behind it, and the accounts the instance
    // last reported as members (only subs found in instance_subs). Docs: docs/design/cloud-member-spaces.md.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS instance_subs (instance_id TEXT NOT NULL, sub TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY (instance_id, sub));
      CREATE TABLE IF NOT EXISTS instance_members (instance_id TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY (instance_id, owner));
      CREATE INDEX IF NOT EXISTS instance_members_owner ON instance_members (owner);
      CREATE INDEX IF NOT EXISTS instance_subs_owner ON instance_subs (owner);
    `);
  }
  private readonly touched = new Map<string, number>();

  /**
   * #387: an authenticated check-in (`poll`) or the relay's report of an open tunnel (`tunnel`). Written at most once a minute per
   * instance and kind (a poll costs a map lookup). Unknown or revoked ids are ignored. `version` is only kept if it is well formed.
   */
  touch(instanceId: string, via: "poll" | "tunnel", version?: string): void {
    const now = this.nowS(), k = `${instanceId}|${via}`;
    if (now - (this.touched.get(k) ?? -Infinity) < 60) return;
    if (!this.instance(instanceId)) return;
    const v = typeof version === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}(-[a-z0-9.]{1,16})?$/.test(version) ? version : "";
    this.db.prepare(`INSERT INTO instance_status (instance_id, last_seen, tunnel_seen, version) VALUES (?, ?, ?, ?)
      ON CONFLICT(instance_id) DO UPDATE SET last_seen = MAX(last_seen, excluded.last_seen), tunnel_seen = COALESCE(excluded.tunnel_seen, tunnel_seen), version = CASE WHEN excluded.version <> '' THEN excluded.version ELSE version END`)
      .run(instanceId, now, via === "tunnel" ? now : null, v);
    if (this.touched.size > 100_000) this.touched.clear();
    this.touched.set(k, now);
  }

  /** #644: when a tunnel was last reported open for this instance (epoch seconds), or null: never. */
  tunnelSeen(instanceId: string): number | null {
    const r = this.db.prepare("SELECT tunnel_seen FROM instance_status WHERE instance_id = ?").get(instanceId) as { tunnel_seen: number | null } | undefined;
    return r?.tunnel_seen ?? null;
  }

  /** #387: this account's active instances, oldest first. Only rows whose owner is exactly `owner`. */
  listOwned(owner: string): Array<{ instanceId: string; created: number; lastSeen: number | null; tunnelSeen: number | null; version: string }> {
    const rows = this.db.prepare(`SELECT i.instance_id, i.created, s.last_seen, s.tunnel_seen, s.version FROM instances i LEFT JOIN instance_status s ON s.instance_id = i.instance_id
      WHERE i.owner = ? AND i.revoked = 0 ORDER BY i.created, i.instance_id`).all(owner) as Array<{ instance_id: string; created: number; last_seen: number | null; tunnel_seen: number | null; version: string | null }>;
    return rows.map((r) => ({ instanceId: r.instance_id, created: r.created, lastSeen: r.last_seen, tunnelSeen: r.tunnel_seen, version: r.version ?? "" }));
  }

  /** #3242: the exchange handed `sub` to this instance for cloud account `owner`. Only these subs can be reported as members. */
  recordSub(instanceId: string, sub: string, owner: string): void {
    this.db.prepare("INSERT OR REPLACE INTO instance_subs (instance_id, sub, owner) VALUES (?, ?, ?)").run(instanceId, sub, owner);
  }

  /** #3242: the instance's full member set replaces the last one. Subs the cloud never handed this instance are ignored. Returns how many accounts it resolved. */
  setMembers(instanceId: string, subs: readonly string[]): number {
    const find = this.db.prepare("SELECT owner FROM instance_subs WHERE instance_id = ? AND sub = ?");
    const add = this.db.prepare("INSERT OR IGNORE INTO instance_members (instance_id, owner) VALUES (?, ?)");
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM instance_members WHERE instance_id = ?").run(instanceId);
      let n = 0;
      for (const sub of subs) {
        const r = find.get(instanceId, sub) as { owner: string } | undefined;
        if (r && add.run(instanceId, r.owner).changes > 0) n++;
      }
      this.db.exec("COMMIT");
      return n;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  /** #3242: active instances `owner` is a reported member of and doesn't own, oldest first. */
  listMember(owner: string): Array<{ instanceId: string; tunnelSeen: number | null }> {
    const rows = this.db.prepare(`SELECT i.instance_id, s.tunnel_seen FROM instance_members m JOIN instances i ON i.instance_id = m.instance_id
      LEFT JOIN instance_status s ON s.instance_id = i.instance_id
      WHERE m.owner = ? AND i.owner <> m.owner AND i.revoked = 0 ORDER BY i.created, i.instance_id`).all(owner) as Array<{ instance_id: string; tunnel_seen: number | null }>;
    return rows.map((r) => ({ instanceId: r.instance_id, tunnelSeen: r.tunnel_seen }));
  }

  /** #3242: the instance's recorded subs and members are gone (unlink, release, revoke, delete). */
  dropMembers(instanceId: string): void {
    this.db.prepare("DELETE FROM instance_members WHERE instance_id = ?").run(instanceId);
    this.db.prepare("DELETE FROM instance_subs WHERE instance_id = ?").run(instanceId);
  }

  /** #3242: a deleted cloud account: every sub recorded for it and every membership. Whatever deletes accounts must call this. */
  forgetAccount(owner: string): void {
    this.db.prepare("DELETE FROM instance_members WHERE owner = ?").run(owner);
    this.db.prepare("DELETE FROM instance_subs WHERE owner = ?").run(owner);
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

  /**
   * D84: the signed register. The instance signs `SIGN_D84_REGISTER` + public_key, name, nonce, iat (one per line) with the key
   * it registers, so nobody can change the name or nonce on the way. One pending request per key: a new one replaces it.
   */
  startD84(body: { public_key?: unknown; name?: unknown; nonce?: unknown; iat?: unknown; sig?: unknown }, client: string): D84StartResult {
    const { public_key: pk, name, nonce, iat, sig } = body;
    if (typeof pk !== "string" || typeof name !== "string" || typeof nonce !== "string" || typeof sig !== "string" || typeof iat !== "number" || !Number.isSafeInteger(iat)) return { ok: false, code: "malformed" };
    const pub = ed25519FromRaw(pk);
    if (!pub || checkName(name) !== "ok" || nonce.length !== 43 || !B64U.test(nonce) || !B64U.test(sig)) return { ok: false, code: "malformed" };
    const s = Buffer.from(sig, "base64url");
    if (s.length !== 64 || !verify(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\n${name}\n${nonce}\n${iat}`), pub, s)) return { ok: false, code: "bad_signature" };
    if (Math.abs(this.nowS() - iat) > D84_IAT_SKEW_S) return { ok: false, code: "stale" };
    // A nonce is used once: a replayed register (same nonce) is refused even after its request is gone from the pending set.
    // The starts table keeps nonces an hour, longer than the iat window either side, so an older replay is already stale.
    const now = this.nowS();
    this.db.prepare("DELETE FROM d84_starts WHERE at < ?").run(now - 3600);
    if (this.db.prepare("SELECT 1 FROM d84_starts WHERE nonce = ?").get(nonce) || this.db.prepare("SELECT 1 FROM registrations WHERE nonce = ?").get(nonce)) return { ok: false, code: "stale" };
    const starts = (this.db.prepare("SELECT COUNT(*) AS n FROM d84_starts WHERE client = ?").get(client) as { n: number }).n;
    if (starts >= D84_STARTS_PER_HOUR) return { ok: false, code: "rate_limited" };
    this.db.prepare("INSERT INTO d84_starts (nonce, client, at) VALUES (?, ?, ?)").run(nonce, client, now);
    this.db.prepare("DELETE FROM registrations WHERE public_key = ? AND state = 'pending' AND nonce IS NOT NULL").run(pk);
    const r = this.start(pk, client, name);
    if (!r.ok) return r;
    const userCode = makeUserCode(), approveToken = token(32), linkFlow = token(32);
    this.db.prepare("UPDATE registrations SET nonce = ?, user_code = ?, approve_token = ?, shown_name = ?, link_flow = ?, link_wrong = 0 WHERE request_id = ?").run(nonce, userCode, approveToken, name, linkFlow, r.requestId);
    return { ok: true, requestId: r.requestId, challenge: r.challenge, userCode, approveToken, linkFlow };
  }

  /** D84: the pending request an approve link's own token stands for (never the request id itself). The token works once. */
  takeApproveToken(t: string): string | undefined {
    if (t.length !== 43 || !B64U.test(t)) return undefined;
    const r = this.db.prepare("SELECT request_id, created FROM registrations WHERE approve_token = ? AND state = 'pending'").get(t) as { request_id: string; created: number } | undefined;
    if (!r || r.created + CHALLENGE_TTL_S < this.nowS()) return undefined;
    this.db.prepare("UPDATE registrations SET approve_token = NULL WHERE request_id = ?").run(r.request_id);
    return r.request_id;
  }

  /**
   * D84: the pending request a typed user code stands for; case, spaces and the dash don't matter. The code works once.
   * Undefined for a code that is malformed, unknown, used, or older than CHALLENGE_TTL_S.
   */
  takeUserCode(typed: string): string | undefined {
    const c = typed.toUpperCase().replace(/[\s-]/g, "");
    if (c.length !== 8 || [...c].some((ch) => !USER_CODE_LETTERS.includes(ch))) return undefined;
    const r = this.db.prepare("SELECT request_id, created FROM registrations WHERE user_code = ? AND state = 'pending'").get(c) as { request_id: string; created: number } | undefined;
    if (!r || r.created + CHALLENGE_TTL_S < this.nowS()) return undefined;
    this.db.prepare("UPDATE registrations SET user_code = NULL WHERE request_id = ?").run(r.request_id);
    return r.request_id;
  }

  /**
   * D86: a typed code entered with the flow token (`f`, 256 random bits) of the sign-in that showed it. Returns "unknown" when the
   * token is unknown, used, ended or expired (the caller then treats the entry like one without a token), "wrong" for a wrong code
   * (the fifth wrong code ends the flow's token), else the request id, and the code is used up.
   */
  takeUserCodeForFlow(flow: string, typed: string): "unknown" | "wrong" | string {
    if (flow.length !== 43 || !B64U.test(flow)) return "unknown";
    const r = this.db.prepare("SELECT request_id, created, user_code, link_wrong FROM registrations WHERE link_flow = ? AND state = 'pending'").get(flow) as { request_id: string; created: number; user_code: string | null; link_wrong: number } | undefined;
    if (!r || !r.user_code || r.created + CHALLENGE_TTL_S < this.nowS()) return "unknown";
    const c = typed.toUpperCase().replace(/[\s-]/g, "");
    if (c.length !== 8 || c.length !== r.user_code.length || !timingSafeEqual(Buffer.from(c), Buffer.from(r.user_code))) {
      const n = r.link_wrong + 1;
      this.db.prepare("UPDATE registrations SET link_wrong = ?, link_flow = ? WHERE request_id = ?").run(n, n >= LINK_FLOW_WRONG ? null : flow, r.request_id);
      return "wrong";
    }
    this.db.prepare("UPDATE registrations SET user_code = NULL, link_flow = NULL WHERE request_id = ?").run(r.request_id);
    return r.request_id;
  }

  /** D84: the name and key of a signed request, for the name check at approve; undefined for an older request. */
  d84Name(requestId: string): { name: string; publicKey: string } | undefined {
    const r = this.row(requestId);
    return r?.nonce && r.shown_name ? { name: r.shown_name, publicKey: r.public_key } : undefined;
  }

  /** D84: the instance's nonce for a request, which /approve passes to Google; undefined for an older (unsigned) request. */
  nonceOf(requestId: string): string | undefined {
    return this.row(requestId)?.nonce ?? undefined;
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
  approve(requestId: string, owner: string, idToken?: string): ApproveResult {
    const r = this.row(requestId);
    if (!r) return { ok: false, code: "unknown" };
    if (r.created + CHALLENGE_TTL_S < this.nowS()) return { ok: false, code: "expired" };
    if (r.state !== "pending") return { ok: false, code: "already_decided" };
    const have = this.db.prepare("SELECT instance_id, owner, revoked FROM instances WHERE public_key = ?").get(r.public_key) as { instance_id: string; owner: string; revoked: number } | undefined;
    if (have && (have.owner !== owner || have.revoked)) return { ok: false, code: "key_registered" };
    // D84: two pending requests for one name: only the first approved gets it. A later one, from another key, while the
    // first one's name grant is unused and young, is refused and its instance hears 409 name_taken.
    if (r.nonce && r.shown_name) {
      const first = this.db.prepare("SELECT 1 FROM registrations WHERE state = 'approved' AND name = ? AND public_key <> ? AND approved_at >= ?").get(r.shown_name, r.public_key, this.nowS() - FIRST_NAME_S);
      if (first) { this.nameTaken(requestId); return { ok: false, code: "name_taken" }; }
    }
    const instanceId = have?.instance_id ?? token(16);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!have) this.db.prepare("INSERT INTO instances (instance_id, public_key, owner, created) VALUES (?, ?, ?, ?)").run(instanceId, r.public_key, owner, this.nowS());
      this.db.prepare("UPDATE registrations SET state = 'approved', owner = ?, instance_id = ?, approved_at = ?, id_token = ? WHERE request_id = ?").run(owner, instanceId, this.nowS(), r.nonce && idToken ? idToken : null, requestId);
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
    return { ok: true, instanceId };
  }

  /** D84: the name on a pending request is taken (by another instance, or another request approved first): the request ends. */
  nameTaken(requestId: string): void {
    this.db.prepare("UPDATE registrations SET state = 'name_taken', user_code = NULL, approve_token = NULL WHERE request_id = ? AND state = 'pending'").run(requestId);
  }

  deny(requestId: string): boolean {
    const r = this.row(requestId);
    if (!r || r.state !== "pending") return false;
    this.db.prepare("UPDATE registrations SET state = 'denied', user_code = NULL, approve_token = NULL WHERE request_id = ?").run(requestId);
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
      if (!inst || inst.revoked) return { status: "denied" };
      if (!r.nonce) return { status: "registered", instanceId: r.instance_id }; // an older Mac: no token, asked again as often as it likes
      // D84: the id_token is handed over once. Every poll after that, and a token nobody fetched within ID_TOKEN_TTL_S, is unknown.
      if (r.handed || !r.id_token || (r.approved_at ?? 0) + ID_TOKEN_TTL_S < this.nowS()) {
        this.db.prepare("UPDATE registrations SET id_token = NULL, handed = 1 WHERE request_id = ?").run(requestId);
        return { status: "unknown" };
      }
      this.db.prepare("UPDATE registrations SET id_token = NULL, handed = 1 WHERE request_id = ?").run(requestId);
      return { status: "registered", instanceId: r.instance_id, idToken: r.id_token, ...(r.shown_name ? { name: r.shown_name } : {}) };
    }
    if (r.state === "denied") return { status: "denied" };
    if (r.state === "name_taken") return { status: "name_taken" };
    if (r.created + CHALLENGE_TTL_S < this.nowS()) return r.nonce ? { status: "expired", d84: true } : { status: "expired" };
    if (r.nonce) {
      // D84: polled sooner than the interval since the last poll that counted: slow_down, and this poll doesn't count.
      const now = this.nowS();
      if (r.last_poll !== null && now - r.last_poll < D84_INTERVAL_S) return { status: "slow_down" };
      this.db.prepare("UPDATE registrations SET last_poll = ? WHERE request_id = ?").run(now, requestId);
    }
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
    this.db.prepare("DELETE FROM instance_status WHERE instance_id = ?").run(instanceId);
    this.dropMembers(instanceId);
    const did = this.db.prepare("DELETE FROM instances WHERE instance_id = ?").run(instanceId).changes > 0;
    if (did) try { this.onRemove?.(instanceId); } catch { /* the instance is gone either way */ }
    return did;
  }

  /** D2038: told after an instance is removed (the Chat space map drops its rows). */
  onRemove?: (instanceId: string) => void;

  /** D97(a): told after an instance is revoked (the names table's certificate hook is set here by the cloud's wiring). */
  onRevoke?: (instanceId: string) => void;
  revoke(instanceId: string): boolean {
    const did = this.db.prepare("UPDATE instances SET revoked = 1 WHERE instance_id = ?").run(instanceId).changes > 0;
    if (did) this.dropMembers(instanceId);
    if (did) try { this.onRevoke?.(instanceId); } catch { /* the cert's own retry */ }
    return did;
  }

  private row(requestId: string): { request_id: string; public_key: string; challenge: string; created: number; state: string; owner: string | null; instance_id: string | null; name: string | null; nonce: string | null; id_token: string | null; handed: number; approved_at: number | null; shown_name: string | null; last_poll: number | null } | undefined {
    if (!REQUEST_ID.test(requestId)) return undefined;
    return this.db.prepare("SELECT request_id, public_key, challenge, created, state, owner, instance_id, name, nonce, id_token, handed, approved_at, shown_name, last_poll FROM registrations WHERE request_id = ?").get(requestId) as never;
  }
}
