// C1 names (docs/design/cloud-connect.md, "C1 interface"): the cloud keeps the name -> instance table; the relay keeps none.
//
//   claim     instance -> cloud, signed with the instance key (`orcie-c1-claim\n` + the raw body); takes effect only after the
//             owner approves it on /approve, which calls `approve` here.
//   complete  the same instance key polls for the outcome; any other key gets the same 404 as an unknown request.
//   lookup    relay -> cloud, signed with the relay's key (pinned in the cloud's config), `orcie-c1-lookup\n<name>\n<iat>`.
//   hold      a name an instance gave up (renamed or released) can't go to another instance for 30 days, because browsers still
//             hold the old owner's `__Host-` cookie for it. The same instance may take it back.
import { createHash, randomBytes, verify, type KeyObject } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { checkName, NAME_DOMAIN } from "@orcie/contract";
import { ed25519FromRaw, REQUEST_ID, type Registry } from "./registry.js";

export const SIGN_CLAIM = "orcie-c1-claim\n";
export const SIGN_DELETE = "orcie-c1-delete\n";
export const SIGN_LOOKUP = "orcie-c1-lookup\n";
export const SIGN_SEEN = "orcie-c1-seen\n";
export const SIGN_CERT = "orcie-c1-cert\n";
export const SIGN_CERT_GET = "orcie-c1-cert-get\n";
/** D144: the label of an instance's signed report of its home-network addresses. */
export const SIGN_LAN_ADDRESS = "orcie-d144-lan-address\n";
/** D144: home-network names live under this domain, `<name>.lan.orcie.automapal.com`. */
export const LAN_DOMAIN = "lan.orcie.automapal.com";
/** D144: at most this many addresses in one report, and this many reports an hour per instance. */
export const LAN_MAX_ADDRESSES = 4, LAN_REPORTS_PER_HOUR = 6;
/** #3242: the label of an instance's signed report of its members (the pairwise subs of its cloud-linked people with access). */
export const SIGN_MEMBERS = "orcie-3242-members\n";
/** #3242: at most this many subs in one report, and this many reports an hour per instance. */
export const MEMBERS_MAX = 2000, MEMBERS_REPORTS_PER_HOUR = 30;
const MEMBER_SUB = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * D144: a private IPv4 address a home-network record may point at: 10/8, 172.16/12 or 192.168/16, written plainly (no leading
 * zeros). Never public, loopback, link-local, multicast, unspecified or 100.64/10 (carrier-grade NAT and Tailscale), so a record
 * can't point a name at somebody else's host on the internet.
 */
export function privateV4(s: unknown): s is string {
  if (typeof s !== "string" || !/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(s)) return false;
  const [a, b] = s.split(".").map(Number) as [number, number, number, number];
  if (s.split(".").some((x) => Number(x) > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
export const HOLD_S = 30 * 24 * 3600;
/** After a Disconnect the name is held like a rename's: 30 days against every other key; the same key can reconnect at once. */
export const DISCONNECT_HOLD_S = HOLD_S;
export const CLAIM_TTL_S = 10 * 60;
export const SKEW_S = 30;
/** Disconnect tolerates a Mac clock further off than a claim does, and is not replayable: the instance row is gone after it. */
export const DELETE_SKEW_S = 5 * 60;
const NONCE_KEEP_S = 2 * DELETE_SKEW_S + 60;
const MAX_PENDING_PER_INSTANCE = 3;
const MAX_PENDING_TOTAL = 5_000;
const B64U = /^[A-Za-z0-9_-]+$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const INSTANCE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface Reply { readonly status: number; readonly body: Record<string, unknown> }
const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });
const NOT_FOUND = reply(404, { error: "not_found" });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const token = (n: number): string => randomBytes(n).toString("base64url");

export type ApproveNameResult = { ok: true; name: string } | { ok: false; code: "unknown" | "expired" | "already_decided" | "not_owner" | "revoked" | "name_taken" | "name_held" };

interface Claim { request_id: string; instance_id: string; name: string; created: number; state: string; error: string | null; changed: number; delivered: number }

export class Names {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(private readonly o: { dbPath: string; registry: Registry; /** The cloud's own origin, for the /approve link. */ origin?: string; /** The domain names live under (the cloud's configured name domain); default NAME_DOMAIN. */ nameDomain?: string; relayPublic?: KeyObject; nowMs?: () => number; /** D97(a): called after a name stops being an instance's (rename, release, Disconnect, revoke), so its certificate can be revoked. */ onNameGone?: (name: string) => void }) {
    this.nowMs = o.nowMs ?? Date.now;
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS names (name TEXT PRIMARY KEY, instance_id TEXT NOT NULL UNIQUE, approved INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS name_holds (name TEXT PRIMARY KEY, instance_id TEXT NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS name_claims (
        request_id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', error TEXT, changed INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS name_nonces (instance_id TEXT NOT NULL, nonce TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (instance_id, nonce));
      CREATE TABLE IF NOT EXISTS name_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, instance_id TEXT NOT NULL, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS named_instances (instance_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS lan_addresses (instance_id TEXT PRIMARY KEY, name TEXT NOT NULL, addrs TEXT NOT NULL, at INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS lan_gone (name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS lan_reports (instance_id TEXT NOT NULL, t INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS member_reports (instance_id TEXT NOT NULL, t INTEGER NOT NULL);
    `);
    // D99: a hold left by an unlink is the Google account's as well as the key's, so another account linked to the same key
    // can't take the name while it is held.
    if (!(this.db.prepare("PRAGMA table_info(name_holds)").all() as Array<{ name: string }>).some((c) => c.name === "owner")) this.db.exec("ALTER TABLE name_holds ADD COLUMN owner TEXT");
    // D99 (QA): every registration that has ever held an approved name. Seeded from today's names on first start; a name
    // released before this table existed is not known, and that registration would get one more automatic first name.
    this.db.exec("INSERT OR IGNORE INTO named_instances (instance_id) SELECT instance_id FROM names");
  }

  close(): void { this.db.close(); }
  private nowS(): number { return Math.floor(this.nowMs() / 1000); }

  /** The instance named in a signed body, if its key signed exactly these bytes. Anything else is undefined (a plain 404). */
  private signed(raw: Buffer, sigHeader: unknown, domain = SIGN_CLAIM): { body: Record<string, unknown>; instanceId: string; owner: string } | undefined {
    if (typeof sigHeader !== "string" || !B64U.test(sigHeader)) return undefined;
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); } catch { return undefined; }
    if (!isObj(body) || typeof body["instance_id"] !== "string" || !INSTANCE_ID.test(body["instance_id"])) return undefined;
    const inst = this.o.registry.instanceAny(body["instance_id"]);
    const pub = inst ? ed25519FromRaw(inst.publicKey) : undefined;
    const sig = Buffer.from(sigHeader, "base64url");
    if (!inst || inst.revoked || !pub || sig.length !== 64 || !verify(null, Buffer.concat([Buffer.from(domain), raw]), pub, sig)) return undefined;
    return { body, instanceId: body["instance_id"], owner: inst.owner };
  }

  /** Fresh `iat` and an unused nonce; the nonce is recorded only when both hold. */
  private fresh(instanceId: string, body: Record<string, unknown>, skew = SKEW_S): "ok" | "request_expired" | "refused" {
    const now = this.nowS();
    const iat = body["iat"], nonce = body["nonce"];
    if (typeof iat !== "number" || !Number.isSafeInteger(iat) || Math.abs(now - iat) > skew) return "request_expired";
    if (typeof nonce !== "string" || !NONCE.test(nonce)) return "refused";
    this.db.prepare("DELETE FROM name_nonces WHERE t < ?").run(now - NONCE_KEEP_S);
    try { this.db.prepare("INSERT INTO name_nonces (instance_id, nonce, t) VALUES (?, ?, ?)").run(instanceId, nonce, now); } catch { return "refused"; }
    return "ok";
  }

  private conflict(name: string, instanceId: string): "name_taken" | "name_held" | undefined {
    const have = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    if (have && have.instance_id !== instanceId) return "name_taken";
    const hold = this.db.prepare("SELECT instance_id, until, owner FROM name_holds WHERE name = ?").get(name) as { instance_id: string; until: number; owner: string | null } | undefined;
    if (hold && hold.instance_id !== instanceId && hold.until > this.nowS()) {
      // A hold left by Disconnect belongs to the key, not to the instance id the key had (it gets a new id when it registers again),
      // and (D99) to the account that held the name: the same key linked to another account doesn't get it.
      const inst = this.o.registry.instanceAny(instanceId);
      if (inst === undefined || hold.instance_id !== `key:${inst.publicKey}`) return "name_held";
      if (hold.owner !== null && hold.owner !== inst.owner) return "name_held";
    }
    return undefined;
  }

  /**
   * D84: whether `name` is free for the key `publicKey`, which may not be registered yet: not another instance's name, and not
   * held for another key or instance. Its own name (the same key registering again) is free.
   */
  freeFor(name: string, publicKey: string, owner?: string): boolean {
    const have = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    if (have && this.o.registry.instanceAny(have.instance_id)?.publicKey !== publicKey) return false;
    const hold = this.db.prepare("SELECT instance_id, until, owner FROM name_holds WHERE name = ?").get(name) as { instance_id: string; until: number; owner: string | null } | undefined;
    if (hold && hold.until > this.nowS() && hold.instance_id !== `key:${publicKey}` && this.o.registry.instanceAny(hold.instance_id)?.publicKey !== publicKey) return false;
    // D99: an unlink's hold is the account's too; another account approving the same key's registration doesn't get the name.
    if (hold && hold.until > this.nowS() && hold.owner !== null && owner !== undefined && hold.owner !== owner) return false;
    return true;
  }

  /**
   * D94: the inline check on the Connect screen, before anything is signed or registered. `publicKey` is the asking instance's
   * own key, so its own name (or its own hold) counts as free; an unknown or missing key just sees what everyone sees. Says only
   * taken, held, reserved or invalid: never whose name it is.
   */
  availability(name: string, publicKey?: string): { available: true } | { available: false; reason: "taken" | "held" | "reserved" | "invalid" } {
    const c = checkName(name);
    if (c !== "ok") return { available: false, reason: c === "name_reserved" ? "reserved" : "invalid" };
    const have = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    const mine = (instanceId: string) => publicKey !== undefined && this.o.registry.instanceAny(instanceId)?.publicKey === publicKey;
    if (have && !mine(have.instance_id)) return { available: false, reason: "taken" };
    const hold = this.db.prepare("SELECT instance_id, until FROM name_holds WHERE name = ?").get(name) as { instance_id: string; until: number } | undefined;
    if (hold && hold.until > this.nowS() && !(publicKey !== undefined && hold.instance_id === `key:${publicKey}`) && !mine(hold.instance_id)) return { available: false, reason: "held" };
    // A name a pending D84 Connect asked for is not reserved by it: the first approved request gets it (d84-connect.md).
    return { available: true };
  }

  /** `POST /api/v1/names`: the raw body and the `orcie-instance-signature` header. */
  claim(raw: Buffer, sigHeader: unknown): Reply {
    const s = this.signed(raw, sigHeader);
    if (!s) return NOT_FOUND;
    const f = this.fresh(s.instanceId, s.body);
    if (f !== "ok") return reply(400, { error: f });
    const name = s.body["name"];
    const rule = checkName(name);
    if (rule !== "ok") return reply(400, { error: rule });
    const c = this.conflict(name as string, s.instanceId);
    if (c) return reply(409, { error: c });
    const now = this.nowS();
    this.db.prepare("DELETE FROM name_claims WHERE created < ?").run(now - 3600);
    const mine = (this.db.prepare("SELECT COUNT(*) AS n FROM name_claims WHERE instance_id = ? AND state = 'pending' AND created >= ?").get(s.instanceId, now - CLAIM_TTL_S) as { n: number }).n;
    const all = (this.db.prepare("SELECT COUNT(*) AS n FROM name_claims WHERE state = 'pending' AND created >= ?").get(now - CLAIM_TTL_S) as { n: number }).n;
    if (mine >= MAX_PENDING_PER_INSTANCE || all >= MAX_PENDING_TOTAL) return reply(429, { error: "rate_limited" });
    const requestId = token(16);
    this.db.prepare("INSERT INTO name_claims (request_id, instance_id, name, created) VALUES (?, ?, ?, ?)").run(requestId, s.instanceId, name as string, now);
    // D99 (QA): an instance's first name needs no second approval, at any time: the registration is approved and not revoked
    // (instance() skips revoked ones), the signature matched its key above, and it has never held an approved name (not just
    // "no row in `names` now": a stolen key could release X and then claim Y, a rename with no approval). A rename, from an
    // instance that already holds a name, waits for the owner on /approve. Every refusal above still applied; approve() checks
    // the name once more. The D84 page grant is spent by any first claim, as before.
    const firstOwner = this.db.prepare("SELECT 1 AS x FROM named_instances WHERE instance_id = ?").get(s.instanceId) ? undefined : this.o.registry.instance(s.instanceId)?.owner;
    this.o.registry.takeFirstName(s.instanceId, name as string);
    if (firstOwner !== undefined) {
      const a = this.approve(requestId, firstOwner);
      if (a.ok) this.db.prepare("INSERT INTO name_audit (at, kind, instance_id, name) VALUES (?, 'claim.auto_approved', ?, ?)").run(now, s.instanceId, a.name);
    }
    return reply(200, { request_id: requestId, approve_url: `${this.o.origin ?? "https://orcie.automapal.com"}/approve?request=${requestId}&purpose=name` });
  }

  private claimRow(requestId: string): Claim | undefined {
    if (!REQUEST_ID.test(requestId)) return undefined;
    return this.db.prepare("SELECT request_id, instance_id, name, created, state, error, changed, delivered FROM name_claims WHERE request_id = ?").get(requestId) as Claim | undefined;
  }

  /** `POST /api/v1/names/{request_id}/complete`. The body carries `request_id` too, so a signed poll can't be used for another. */
  complete(requestId: string, raw: Buffer, sigHeader: unknown): Reply {
    const s = this.signed(raw, sigHeader);
    const row = this.claimRow(requestId);
    if (!s || !row || row.instance_id !== s.instanceId || s.body["request_id"] !== requestId) return NOT_FOUND;
    const f = this.fresh(s.instanceId, s.body);
    if (f !== "ok") return reply(400, { error: f });
    switch (row.state) {
      case "denied": return reply(403, { error: "refused" });
      case "refused": return reply(409, { error: row.error ?? "name_taken" });
      case "approved": {
        const still = this.db.prepare("SELECT 1 AS ok FROM names WHERE name = ? AND instance_id = ?").get(row.name, row.instance_id);
        if (!still) return reply(403, { error: "refused" }); // renamed or released since
        const changed = row.changed === 1 && row.delivered === 0;
        this.db.prepare("UPDATE name_claims SET delivered = 1 WHERE request_id = ?").run(requestId);
        return reply(200, { name: row.name, name_changed: changed });
      }
      default:
        return row.created + CLAIM_TTL_S < this.nowS() ? reply(410, { error: "request_expired" }) : reply(202, { status: "waiting" });
    }
  }

  /** The audit lines (claim.auto_approved), newest first. */
  audit(limit = 100): Array<{ at: number; kind: string; instanceId: string; name: string }> {
    return (this.db.prepare("SELECT at, kind, instance_id, name FROM name_audit ORDER BY id DESC LIMIT ?").all(limit) as Array<{ at: number; kind: string; instance_id: string; name: string }>).map((r) => ({ at: r.at, kind: r.kind, instanceId: r.instance_id, name: r.name }));
  }

  /** What /approve shows the owner for a name claim: the full address and the instance asking. */
  pending(requestId: string): { name: string; address: string; instanceId: string } | undefined {
    const r = this.claimRow(requestId);
    if (!r || r.state !== "pending" || r.created + CLAIM_TTL_S < this.nowS()) return undefined;
    return { name: r.name, address: `${r.name}.${this.o.nameDomain ?? NAME_DOMAIN}`, instanceId: r.instance_id };
  }

  /**
   * The owner approved (called by /approve after Google sign-in, with the signed-in account). Re-checks the name: another
   * instance may have taken it, or it may be on hold, since the claim was made. The previous name, if any, goes on hold.
   */
  approve(requestId: string, owner: string): ApproveNameResult {
    const r = this.claimRow(requestId);
    if (!r) return { ok: false, code: "unknown" };
    if (r.state !== "pending") return { ok: false, code: "already_decided" };
    if (r.created + CLAIM_TTL_S < this.nowS()) return { ok: false, code: "expired" };
    const inst = this.o.registry.instanceAny(r.instance_id);
    if (!inst || inst.revoked) return { ok: false, code: "revoked" };
    if (inst.owner !== owner) return { ok: false, code: "not_owner" };
    const now = this.nowS();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const c = this.conflict(r.name, r.instance_id);
      if (c) {
        this.db.prepare("UPDATE name_claims SET state = 'refused', error = ? WHERE request_id = ?").run(c, requestId);
        this.db.exec("COMMIT");
        return { ok: false, code: c };
      }
      const prev = this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(r.instance_id) as { name: string } | undefined;
      const changed = prev !== undefined && prev.name !== r.name;
      if (prev && prev.name !== r.name) {
        this.db.prepare("INSERT OR REPLACE INTO name_holds (name, instance_id, until) VALUES (?, ?, ?)").run(prev.name, r.instance_id, now + HOLD_S);
        this.db.prepare("DELETE FROM names WHERE instance_id = ?").run(r.instance_id);
      }
      if (!prev || prev.name !== r.name) this.db.prepare("INSERT INTO names (name, instance_id, approved) VALUES (?, ?, ?)").run(r.name, r.instance_id, now);
      this.db.prepare("INSERT OR IGNORE INTO named_instances (instance_id) VALUES (?)").run(r.instance_id);
      this.db.prepare("DELETE FROM name_holds WHERE name = ? AND instance_id = ?").run(r.name, r.instance_id);
      this.db.prepare("UPDATE name_claims SET state = 'approved', changed = ? WHERE request_id = ?").run(changed ? 1 : 0, requestId);
      this.db.exec("COMMIT");
      if (prev && prev.name !== r.name) this.gone(prev.name);
      return { ok: true, name: r.name };
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
  }

  deny(requestId: string): boolean {
    const r = this.claimRow(requestId);
    if (!r || r.state !== "pending") return false;
    this.db.prepare("UPDATE name_claims SET state = 'denied' WHERE request_id = ?").run(requestId);
    return true;
  }

  /** Giving the name up: it goes on hold for 30 days. Returns the name released, if there was one. */
  release(instanceId: string, holdOwner?: string): string | undefined {
    const have = this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(instanceId) as { name: string } | undefined;
    if (!have) return undefined;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT OR REPLACE INTO name_holds (name, instance_id, until, owner) VALUES (?, ?, ?, ?)").run(have.name, instanceId, this.nowS() + HOLD_S, holdOwner ?? null);
      this.db.prepare("DELETE FROM names WHERE instance_id = ?").run(instanceId);
      this.db.exec("COMMIT");
      this.o.registry.dropMembers(instanceId); // #3242: no name, no space on anyone's cloud home
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
    this.gone(have.name);
    return have.name;
  }

  /**
   * #387: the signed-in account releases the name of one of its own instances (held 30 days for the same key, and not for another account).
   * `not_found` for an instance that isn't this account's (the same answer as an unknown one), `no_name` if it holds none.
   */
  releaseFor(owner: string, instanceId: string): { ok: true; name: string } | { ok: false; code: "not_found" | "no_name" } {
    const inst = this.o.registry.instanceAny(instanceId);
    if (!inst || inst.revoked || inst.owner !== owner) return { ok: false, code: "not_found" };
    const name = this.release(instanceId, owner);
    return name ? { ok: true, name } : { ok: false, code: "no_name" };
  }

  /** #387: the signed-in account unlinks one of its own instances: the same end state as the instance's signed Disconnect. */
  unlinkFor(owner: string, instanceId: string): { ok: true; name?: string } | { ok: false; code: "not_found" } {
    const inst = this.o.registry.instanceAny(instanceId);
    if (!inst || inst.revoked || inst.owner !== owner) return { ok: false, code: "not_found" };
    this.db.exec("BEGIN IMMEDIATE");
    let gone: string | undefined;
    try {
      gone = (this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(instanceId) as { name: string } | undefined)?.name;
      this.db.prepare("DELETE FROM names WHERE instance_id = ?").run(instanceId);
      this.db.prepare("DELETE FROM name_holds WHERE instance_id = ?").run(instanceId);
      if (gone) this.db.prepare("INSERT OR REPLACE INTO name_holds (name, instance_id, until, owner) VALUES (?, ?, ?, ?)").run(gone, `key:${inst.publicKey}`, this.nowS() + DISCONNECT_HOLD_S, owner);
      this.db.prepare("DELETE FROM name_claims WHERE instance_id = ?").run(instanceId);
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
    this.o.registry.remove(instanceId);
    if (gone) this.gone(gone);
    return gone ? { ok: true, name: gone } : { ok: true };
  }

  /**
   * `POST /api/v1/instances/delete` (Disconnect): signed by the instance's own key over `orcie-c1-delete\n` + the raw body
   * `{instance_id, iat, nonce}`; the time must be within 5 minutes. The name, its hold and the instance row go, so the name is held for 10 minutes for the same key only and a lookup answers exactly as for a name that never existed (the relay then
   * closes any open tunnel on its next check). Anything unsigned, stale or for another key is the bare 404, and so is a repeat.
   */
  deleteInstance(raw: Buffer, sigHeader: unknown): Reply {
    // An instance the cloud doesn't have (never registered, already deleted, revoked) gets its own answer, so the Mac can tell
    // "nothing left to delete" from a cloud that doesn't know this route (a plain 404). Ids are random; this probes nothing useful.
    let asked: unknown; try { asked = (JSON.parse(raw.toString("utf8")) as Record<string, unknown> | null)?.["instance_id"]; } catch { asked = undefined; }
    if (typeof asked === "string" && INSTANCE_ID.test(asked)) {
      const have = this.o.registry.instanceAny(asked);
      if (!have || have.revoked) return reply(404, { error: "unknown_instance" });
    }
    const s = this.signed(raw, sigHeader, SIGN_DELETE);
    if (!s) return NOT_FOUND;
    const f = this.fresh(s.instanceId, s.body, DELETE_SKEW_S);
    if (f !== "ok") return reply(400, { error: f });
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const have = this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(s.instanceId) as { name: string } | undefined;
      this.deletedName = have?.name;
      const inst = this.o.registry.instanceAny(s.instanceId);
      const key = inst?.publicKey;
      this.db.prepare("DELETE FROM names WHERE instance_id = ?").run(s.instanceId);
      this.db.prepare("DELETE FROM name_holds WHERE instance_id = ?").run(s.instanceId);
      // `free_name` (orcie reset): the key is deleted with the data, so a hold for "the same key" could never be used; the name goes free.
      if (have && key && s.body["free_name"] !== true) this.db.prepare("INSERT OR REPLACE INTO name_holds (name, instance_id, until, owner) VALUES (?, ?, ?, ?)").run(have.name, `key:${key}`, this.nowS() + DISCONNECT_HOLD_S, inst?.owner ?? null);
      this.db.prepare("DELETE FROM name_claims WHERE instance_id = ?").run(s.instanceId);
      this.db.exec("COMMIT");
    } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* ended */ } throw e; }
    // After the commit: the registry has its own connection, and a retry after a failure here finds the instance and finishes.
    this.o.registry.remove(s.instanceId);
    const gone = this.deletedName; this.deletedName = undefined;
    if (gone) this.gone(gone);
    return reply(200, { deleted: true });
  }

  /** D97(a) slice 3: a signed cert order. The instance's signature over `orcie-c1-cert\n` + the raw body, a fresh `iat`, an unused nonce.
   *  Anything unsigned or unknown is the bare 404; the name is the instance's active approved one, or 409 `name_not_active`. */
  certAuth(raw: Buffer, sigHeader: unknown): { ok: true; instanceId: string; name: string; body: Record<string, unknown> } | { ok: false; reply: Reply } {
    const s = this.signed(raw, sigHeader, SIGN_CERT);
    if (!s) return { ok: false, reply: NOT_FOUND };
    const f = this.fresh(s.instanceId, s.body);
    if (f !== "ok") return { ok: false, reply: reply(400, { error: f }) };
    const active = this.activeName(s.instanceId);
    if (typeof s.body["name"] !== "string" || active !== s.body["name"] || !this.approvedName(s.instanceId)) return { ok: false, reply: reply(409, { error: "name_not_active" }) };
    return { ok: true, instanceId: s.instanceId, name: active, body: s.body };
  }
  /**
   * D144: an instance reports its home-network addresses for its active name (signed, fresh nonce). Answers the record to write
   * (`changed` only when the set differs from the stored one), or why not. At most LAN_REPORTS_PER_HOUR reports an hour. A changed
   * set is stored only by lanWritten, after its DNS write succeeded, so a failed write is tried again on the next report.
   */
  lanReport(raw: Buffer, sigHeader: unknown): { ok: true; instanceId: string; name: string; addresses: string[]; changed: boolean } | { ok: false; reply: Reply } {
    const s = this.signed(raw, sigHeader, SIGN_LAN_ADDRESS);
    if (!s) return { ok: false, reply: NOT_FOUND };
    const now = this.nowS();
    this.db.prepare("DELETE FROM lan_reports WHERE t < ?").run(now - 3600);
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM lan_reports WHERE instance_id = ?").get(s.instanceId) as { n: number }).n;
    if (n >= LAN_REPORTS_PER_HOUR) return { ok: false, reply: reply(429, { error: "rate_limited", retry_after: 600 }) };
    const f = this.fresh(s.instanceId, s.body);
    if (f !== "ok") return { ok: false, reply: reply(400, { error: f }) };
    const active = this.activeName(s.instanceId);
    if (typeof s.body["name"] !== "string" || active !== s.body["name"] || !this.approvedName(s.instanceId)) return { ok: false, reply: reply(409, { error: "name_not_active" }) };
    const list = s.body["addresses"];
    if (!Array.isArray(list) || list.length > LAN_MAX_ADDRESSES * 2 || !list.every(privateV4)) return { ok: false, reply: reply(400, { error: "address_not_private" }) };
    const addresses = [...new Set(list as string[])].sort();
    if (addresses.length > LAN_MAX_ADDRESSES) return { ok: false, reply: reply(400, { error: "too_many_addresses" }) };
    this.db.prepare("INSERT INTO lan_reports (instance_id, t) VALUES (?, ?)").run(s.instanceId, now);
    const had = this.lanAddresses(s.instanceId);
    const changed = !had || had.name !== active || had.addresses.join(",") !== addresses.join(",");
    if (!changed) this.db.prepare("UPDATE lan_addresses SET at = ? WHERE instance_id = ?").run(now, s.instanceId); // still there: not stale
    return { ok: true, instanceId: s.instanceId, name: active, addresses, changed };
  }
  /**
   * #3242: an instance reports its full member set (signed, fresh nonce, with an active name). It replaces the last set; subs the
   * cloud never handed this instance at exchange are ignored. At most MEMBERS_REPORTS_PER_HOUR reports an hour.
   */
  membersReport(raw: Buffer, sigHeader: unknown): Reply {
    const s = this.signed(raw, sigHeader, SIGN_MEMBERS);
    if (!s) return NOT_FOUND;
    const now = this.nowS();
    this.db.prepare("DELETE FROM member_reports WHERE t < ?").run(now - 3600);
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM member_reports WHERE instance_id = ?").get(s.instanceId) as { n: number }).n;
    if (n >= MEMBERS_REPORTS_PER_HOUR) return reply(429, { error: "rate_limited", retry_after: 600 });
    const f = this.fresh(s.instanceId, s.body);
    if (f !== "ok") return reply(400, { error: f });
    this.db.prepare("INSERT INTO member_reports (instance_id, t) VALUES (?, ?)").run(s.instanceId, now);
    if (!this.activeName(s.instanceId) || !this.approvedName(s.instanceId)) return reply(409, { error: "name_not_active" });
    const subs = s.body["subs"];
    if (!Array.isArray(subs) || subs.length > MEMBERS_MAX || !subs.every((x) => typeof x === "string" && MEMBER_SUB.test(x))) return reply(400, { error: "bad_subs" });
    return reply(200, { members: this.o.registry.setMembers(s.instanceId, subs as string[]) });
  }
  /** D144: the A records for this set are written: store it (and when it was reported). */
  lanWritten(instanceId: string, name: string, addresses: readonly string[]): void {
    // QA-sec: the name may have gone during the DNS write. Then nothing is stored: the name is on lan_gone, and the sweep clears
    // the records just written (a row here would mark it "reported" and keep them forever).
    if (this.activeName(instanceId) !== name) return;
    this.db.prepare("INSERT INTO lan_addresses (instance_id, name, addrs, at) VALUES (?, ?, ?, ?) ON CONFLICT(instance_id) DO UPDATE SET name = excluded.name, addrs = excluded.addrs, at = excluded.at").run(instanceId, name, addresses.join(","), this.nowS());
  }
  /**
   * D144: the names whose A records must go: every name that stopped being its instance's (until lanCleared), and every name
   * with no report for `staleS` seconds. A gone name that another instance now reports for is skipped (its records are the new
   * owner's), and only cleared from the list.
   */
  lanToClear(staleS: number): string[] {
    const reported = new Set((this.db.prepare("SELECT name FROM lan_addresses WHERE at >= ?").all(this.nowS() - staleS) as Array<{ name: string }>).map((r) => r.name));
    for (const r of this.db.prepare("SELECT name FROM lan_gone").all() as Array<{ name: string }>) if (reported.has(r.name)) this.db.prepare("DELETE FROM lan_gone WHERE name = ?").run(r.name);
    const gone = (this.db.prepare("SELECT name FROM lan_gone").all() as Array<{ name: string }>).map((r) => r.name);
    const stale = (this.db.prepare("SELECT name FROM lan_addresses WHERE at < ?").all(this.nowS() - staleS) as Array<{ name: string }>).map((r) => r.name);
    return [...new Set([...gone, ...stale])];
  }
  /** D144: the name's A records are gone. */
  lanCleared(name: string, staleS: number): void {
    this.db.prepare("DELETE FROM lan_gone WHERE name = ?").run(name);
    this.db.prepare("DELETE FROM lan_addresses WHERE name = ? AND at < ?").run(name, this.nowS() - staleS); // only a stale row; a fresh one stays
  }
  /** D144: the addresses last reported for the instance's active name, if any (a row for an older name doesn't count). */
  lanAddresses(instanceId: string): { name: string; addresses: string[] } | undefined {
    const r = this.db.prepare("SELECT name, addrs FROM lan_addresses WHERE instance_id = ?").get(instanceId) as { name: string; addrs: string } | undefined;
    if (!r || r.name !== this.activeName(instanceId)) return undefined;
    return { name: r.name, addresses: r.addrs ? r.addrs.split(",") : [] };
  }
  /** A signed poll: `orcie-c1-cert-get\n{instance_id}\n{order_id}\n{iat}`. Reads only, so no nonce. */
  certPollAuth(instanceId: unknown, orderId: string, iat: unknown, sigHeader: unknown): boolean {
    if (typeof instanceId !== "string" || !INSTANCE_ID.test(instanceId) || typeof iat !== "string" || !/^\d{1,12}$/.test(iat) || typeof sigHeader !== "string" || !B64U.test(sigHeader)) return false;
    if (Math.abs(this.nowS() - Number(iat)) > SKEW_S) return false;
    const inst = this.o.registry.instanceAny(instanceId), pub = inst ? ed25519FromRaw(inst.publicKey) : undefined, sig = Buffer.from(sigHeader, "base64url");
    return !!inst && !inst.revoked && !!pub && sig.length === 64 && verify(null, Buffer.from(`${SIGN_CERT_GET}${instanceId}\n${orderId}\n${iat}`), pub, sig);
  }
  private approvedName(instanceId: string): boolean {
    return ((this.db.prepare("SELECT approved FROM names WHERE instance_id = ?").get(instanceId) as { approved: number } | undefined)?.approved ?? 0) > 0;
  }

  private deletedName: string | undefined;
  private gone(name: string): void { this.db.prepare("DELETE FROM lan_addresses WHERE name = ?").run(name); this.db.prepare("INSERT OR IGNORE INTO lan_gone (name) VALUES (?)").run(name); /* D144: its A records go on the next sweep, retried until they do (even a half-done write) */ try { this.o.onNameGone?.(name); } catch { /* a failed revoke is the cert's own retry, never the name's */ } }
  /** The instance was revoked: its active name's certificate goes too. */
  instanceRevoked(instanceId: string): void { const n = this.activeName(instanceId); if (n) this.gone(n); }

  activeName(instanceId: string): string | undefined {
    return (this.db.prepare("SELECT name FROM names WHERE instance_id = ?").get(instanceId) as { name: string } | undefined)?.name;
  }

  /**
   * `GET /api/v1/names/{name}` for the relay. Signed by the relay's pinned key; every failure is the same bare 404 (so a probe
   * learns nothing), and with no relay key configured the route is closed.
   */
  /** How many Ed25519 verifies the lookup path has done (tests check that junk is refused before this). */
  verifyCalls = 0;

  /** D135: the relay's signed report of open tunnels: fresh issue time, and its signature over the issue time and the body's SHA-256. */
  relaySeenOk(iatHeader: unknown, sigHeader: unknown, body: Buffer): boolean {
    const key = this.o.relayPublic;
    if (!key || typeof iatHeader !== "string" || !/^\d{1,12}$/.test(iatHeader) || typeof sigHeader !== "string" || sigHeader.length !== 86 || !B64U.test(sigHeader)) return false;
    if (Math.abs(this.nowS() - Number(iatHeader)) > SKEW_S) return false;
    const sig = Buffer.from(sigHeader, "base64url");
    return sig.length === 64 && verify(null, Buffer.from(`${SIGN_SEEN}${iatHeader}\n${createHash("sha256").update(body).digest("hex")}`), key, sig);
  }

  /**
   * What a lookup request's relay headers amount to. `none`: not a relay request (key unset, a header missing, or not a name that
   * could exist) and gets the bare 404. `bad`: it claims to be the relay but fails (malformed, stale or future `iat`, wrong
   * signature) and gets 401 `relay_auth`: only the relay can send a valid signature, so that tells a stranger nothing about
   * names, and the relay can tell a wrong key or clock from a name that is gone. Cheap tests run before the signature check.
   */
  relayCheck(name: string, iatHeader: unknown, sigHeader: unknown): "ok" | "bad" | "none" {
    const key = this.o.relayPublic;
    if (!key || iatHeader === undefined || sigHeader === undefined || checkName(name) !== "ok") return "none";
    if (typeof iatHeader !== "string" || !/^\d{1,12}$/.test(iatHeader) || typeof sigHeader !== "string" || sigHeader.length !== 86 || !B64U.test(sigHeader)) return "bad";
    if (Math.abs(this.nowS() - Number(iatHeader)) > SKEW_S) return "bad";
    const sig = Buffer.from(sigHeader, "base64url");
    if (sig.length !== 64) return "bad";
    this.verifyCalls++;
    return verify(null, Buffer.from(`${SIGN_LOOKUP}${name}\n${iatHeader}`), key, sig) ? "ok" : "bad";
  }

  /**
   * D101 (c4-rooms.md §3.2): what the name statement says, for an active name whose instance isn't revoked; undefined for a
   * name that isn't valid, isn't held, or whose instance is revoked (the route answers all three with the same 404).
   */
  statementFor(name: string): { instanceId: string; publicKey: string } | undefined {
    if (checkName(name) !== "ok") return undefined;
    const row = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    const inst = row ? this.o.registry.instance(row.instance_id) : undefined;
    return row && inst ? { instanceId: row.instance_id, publicKey: inst.publicKey } : undefined;
  }

  lookup(name: string, iatHeader: unknown, sigHeader: unknown, checked = this.relayCheck(name, iatHeader, sigHeader)): Reply {
    if (checked === "bad") return reply(401, { error: "relay_auth" });
    if (checked !== "ok") return NOT_FOUND;
    const row = this.db.prepare("SELECT instance_id FROM names WHERE name = ?").get(name) as { instance_id: string } | undefined;
    const inst = row ? this.o.registry.instanceAny(row.instance_id) : undefined;
    if (!row || !inst) return NOT_FOUND;
    return reply(200, { name, instance_id: row.instance_id, public_key: inst.publicKey, revoked: inst.revoked, tunnel_seen: this.o.registry.tunnelSeen(row.instance_id) });
  }
}
