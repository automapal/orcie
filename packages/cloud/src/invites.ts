// D98 cloud half: the mailbox that carries the pairing frames between two Orcies before they have a pinned channel, and the limits
// the cloud enforces on it. The cloud never reads a payload (an opaque object, at most 2 KB) and never learns the 6-digit code.
//
//   frame     POST /api/v1/invites {to, kind, inviteId, payload}      invite reveal ack: from the sender (A); respond confirm ready: from the receiver (B)
//   read      GET  /api/v1/mailbox                                    the caller's own frames, oldest first, plus the invites that ended
//   received  POST /api/v1/mailbox/received {ids}                     the instance has stored these frames; the cloud drops them
//   decline   POST /api/v1/invites/:id/decline                        B only; counted, never reported to A
//   cancel    DELETE /api/v1/invites/:id                              A only; ends the invite for both, counts as no decline
//
// Every request is signed by the instance key: `orcie-d98-invites\n<METHOD>\n<path>\n<iat>\n<nonce>\n` + the raw body, with the id,
// iat, nonce and signature in headers. The sender's name is the instance's own active name, never taken from the body.
import { verify } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { checkName, INVITE_REQUEST_SKEW_S, INVITE_SIGN_DOMAIN, inviteRequestMessage } from "@orcie/contract";
import { ed25519FromRaw, type Registry } from "./registry.js";
import type { Names } from "./names.js";
import type { Activity } from "./activity.js";

export const SIGN_INVITES = INVITE_SIGN_DOMAIN;
export const FRAME_KINDS = ["invite", "respond", "reveal", "confirm", "ack", "ready"] as const;
export type FrameKind = (typeof FRAME_KINDS)[number];
/** Which side may send each kind: A is the inviting instance, B the invited one. */
const FROM: Record<FrameKind, "A" | "B"> = { invite: "A", respond: "B", reveal: "A", confirm: "B", ack: "A", ready: "B" };
export const INVITE_TTL_S = 7 * 24 * 3600;
export const INVITES_PER_DAY = 20;
export const DECLINES_TO_BLOCK = 3;
export const BLOCK_S = 30 * 24 * 3600;
export const MAX_PAYLOAD_BYTES = 2048;
/** Frames waiting for one receiver. At the cap a new frame is refused; nothing already stored is dropped. */
export const MAILBOX_CAP = 200;
export const SKEW_S = INVITE_REQUEST_SKEW_S;
const MAX_READ = 100;
const INVITE_ID = /^[A-Za-z0-9_-]{16,64}$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const INSTANCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const B64U = /^[A-Za-z0-9_-]+$/;

export interface Reply { readonly status: number; readonly body: Record<string, unknown> }
const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });
const err = (status: number, error: string): Reply => reply(status, { error });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface InviteRequest { readonly method: string; readonly path: string; readonly raw: Buffer; readonly headers: Record<string, string | string[] | undefined> }

interface InviteRow { id: string; a_inst: string; b_inst: string; a_name: string; b_name: string; state: string; last_kind: string; created: number; expires: number; b_told: number }

export class Invites {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(private readonly o: { dbPath: string; registry: Registry; names: Names; /** D135: told which instance checked in, once its signature and rate limit passed. */ activity?: Activity; nowMs?: () => number }) {
    this.nowMs = o.nowMs ?? Date.now;
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY, a_inst TEXT NOT NULL, b_inst TEXT NOT NULL, a_name TEXT NOT NULL, b_name TEXT NOT NULL,
        state TEXT NOT NULL, last_kind TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, b_told INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS invites_pair ON invites (a_name, b_name);
      CREATE TABLE IF NOT EXISTS invite_frames (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, invite_id TEXT NOT NULL, to_inst TEXT NOT NULL, kind TEXT NOT NULL,
        from_name TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS invite_frames_to ON invite_frames (to_inst, seq);
      CREATE TABLE IF NOT EXISTS invite_attempts (inst TEXT NOT NULL, t INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS invite_attempts_inst ON invite_attempts (inst, t);
      CREATE TABLE IF NOT EXISTS invite_declines (a_name TEXT NOT NULL, b_name TEXT NOT NULL, t INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS invite_declines_pair ON invite_declines (a_name, b_name, t);
      CREATE TABLE IF NOT EXISTS invite_nonces (inst TEXT NOT NULL, nonce TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (inst, nonce));
    `);
  }

  close(): void { this.db.close(); }
  private nowS(): number { return Math.floor(this.nowMs() / 1000); }

  /** The calling instance and its active name, if the request is signed by a live instance key with a fresh iat and an unused nonce. */
  private auth(r: InviteRequest): { inst: string; name: string | undefined } | Reply {
    const h = (k: string): string | undefined => { const v = r.headers[k]; return typeof v === "string" ? v : undefined; };
    const inst = h("orcie-instance-id"), iat = h("orcie-iat"), nonce = h("orcie-nonce"), sig = h("orcie-instance-signature");
    if (!inst || !INSTANCE_ID.test(inst) || !iat || !/^\d{1,12}$/.test(iat) || !nonce || !NONCE.test(nonce) || !sig || !B64U.test(sig)) return err(401, "auth");
    const row = this.o.registry.instanceAny(inst);
    const pub = row && !row.revoked ? ed25519FromRaw(row.publicKey) : undefined;
    const bytes = Buffer.from(sig, "base64url");
    const msg = inviteRequestMessage({ method: r.method, path: r.path, iat, nonce, body: r.raw });
    if (!pub || bytes.length !== 64 || !verify(null, msg, pub, bytes)) return err(401, "auth");
    const now = this.nowS();
    if (Math.abs(now - Number(iat)) > SKEW_S) return err(400, "request_expired");
    this.db.prepare("DELETE FROM invite_nonces WHERE t < ?").run(now - 2 * SKEW_S - 60);
    try { this.db.prepare("INSERT INTO invite_nonces (inst, nonce, t) VALUES (?, ?, ?)").run(inst, nonce, now); } catch { return err(401, "auth"); }
    return { inst, name: this.o.names.activeName(inst) };
  }

  /** Expired invites and their frames go; this runs on every call, so storage follows the 7 days. */
  private sweep(): void {
    const now = this.nowS();
    this.db.prepare("DELETE FROM invite_frames WHERE invite_id IN (SELECT id FROM invites WHERE expires <= ?)").run(now);
    this.db.prepare("DELETE FROM invites WHERE expires <= ?").run(now);
    this.db.prepare("DELETE FROM invite_attempts WHERE t < ?").run(now - 24 * 3600);
    this.db.prepare("DELETE FROM invite_declines WHERE t < ?").run(now - BLOCK_S);
  }

  private invite(id: string): InviteRow | undefined { return this.db.prepare("SELECT * FROM invites WHERE id = ?").get(id) as InviteRow | undefined; }

  /** The side of an invite this instance is, or undefined (the caller then gets the same 404 as for an unknown id). */
  private side(row: InviteRow | undefined, inst: string): "A" | "B" | undefined {
    if (!row) return undefined;
    return row.a_inst === inst ? "A" : row.b_inst === inst ? "B" : undefined;
  }

  /**
   * `charge` is the per-instance rate limit: it runs only after the signature checked out (so unsigned requests naming an
   * instance cannot use up its budget) and returns the seconds to wait, 0 to go on. Its 429 is `rate_limited` with `retry_after`; the daily
   * cap's is `daily_cap`, so the two never look alike.
   */
  handle(r: InviteRequest, charge?: (inst: string) => number): Reply {
    const a = this.auth(r);
    if ("status" in a) return a;
    const wait = charge?.(a.inst) ?? 0;
    if (wait > 0) return { status: 429, body: { error: "rate_limited", retry_after: wait } };
    this.sweep();
    const hdr = (k: string) => { const v = r.headers[k]; return typeof v === "string" ? v : undefined; };
    try { this.o.activity?.note(a.inst, "poll", { version: hdr("orcie-version"), os: hdr("orcie-os") }); } catch { /* counting never fails a call */ }
    try { this.o.registry.touch(a.inst, "poll", hdr("orcie-version")); } catch { /* the account page's last-seen never fails a call */ }
    if (r.method === "POST" && r.path === "/api/v1/invites") return this.frame(a, r.raw);
    if (r.method === "GET" && r.path === "/api/v1/mailbox") return this.read(a);
    if (r.method === "POST" && r.path === "/api/v1/mailbox/received") return this.received(a, r.raw);
    const m = /^\/api\/v1\/invites\/([A-Za-z0-9_-]{1,64})(\/decline)?$/.exec(r.path);
    if (m && r.method === "POST" && m[2]) return this.decline(a, m[1]!);
    if (m && r.method === "DELETE" && !m[2]) return this.cancel(a, m[1]!);
    return err(404, "not_found");
  }

  private frame(a: { inst: string; name: string | undefined }, raw: Buffer): Reply {
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); } catch { return err(400, "malformed"); }
    if (!isObj(body)) return err(400, "malformed");
    const { kind, inviteId, payload, to } = body as Record<string, unknown>;
    if (typeof kind !== "string" || !(FRAME_KINDS as readonly string[]).includes(kind) || typeof inviteId !== "string" || !INVITE_ID.test(inviteId) || !isObj(payload)) return err(400, "malformed");
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) return err(413, "too_large");
    if (!a.name) return err(403, "no_name");
    return kind === "invite" ? this.open(a.inst, a.name, inviteId, to, text) : this.next(a.inst, kind as FrameKind, inviteId, text);
  }

  private open(inst: string, name: string, id: string, to: unknown, text: string): Reply {
    const now = this.nowS();
    // The daily budget counts every attempt, refused or not, and before the receiver's name is looked up.
    const used = (this.db.prepare("SELECT COUNT(*) AS n FROM invite_attempts WHERE inst = ? AND t > ?").get(inst, now - 24 * 3600) as { n: number }).n;
    if (used >= INVITES_PER_DAY) return err(429, "daily_cap");
    this.db.prepare("INSERT INTO invite_attempts (inst, t) VALUES (?, ?)").run(inst, now);
    if (typeof to !== "string" || checkName(to) !== "ok") return err(404, "name_unknown");
    if (to === name) return err(400, "self_invite");
    const target = this.o.names.statementFor(to);
    if (!target) return err(404, "name_unknown");
    if (target.instanceId === inst) return err(400, "self_invite");
    const declines = this.db.prepare("SELECT t FROM invite_declines WHERE a_name = ? AND b_name = ? AND t > ? ORDER BY t DESC").all(name, to, now - BLOCK_S) as Array<{ t: number }>;
    if (declines.length >= DECLINES_TO_BLOCK && declines[DECLINES_TO_BLOCK - 1]!.t + BLOCK_S > now) return err(409, "invite_blocked");
    // One open invite per pair, in either direction. A declined one still counts until its 7 days are up, so a sender can't tell.
    const open = this.db.prepare("SELECT 1 FROM invites WHERE state IN ('open','declined') AND ((a_name = ? AND b_name = ?) OR (a_name = ? AND b_name = ?))").get(name, to, to, name);
    if (open) return err(409, "already_open");
    if (this.invite(id)) return err(409, "invite_exists");
    if (this.pending(target.instanceId) >= MAILBOX_CAP) return err(429, "mailbox_full");
    this.db.prepare("INSERT INTO invites (id, a_inst, b_inst, a_name, b_name, state, last_kind, created, expires) VALUES (?, ?, ?, ?, ?, 'open', 'invite', ?, ?)").run(id, inst, target.instanceId, name, to, now, now + INVITE_TTL_S);
    this.store(id, target.instanceId, "invite", name, text);
    return reply(202, { status: "accepted", expires_at: now + INVITE_TTL_S });
  }

  private pending(inst: string): number { return (this.db.prepare("SELECT COUNT(*) AS n FROM invite_frames WHERE to_inst = ?").get(inst) as { n: number }).n; }
  private store(id: string, to: string, kind: string, from: string, text: string): void {
    this.db.prepare("INSERT INTO invite_frames (invite_id, to_inst, kind, from_name, payload, created) VALUES (?, ?, ?, ?, ?, ?)").run(id, to, kind, from, text, this.nowS());
  }

  private next(inst: string, kind: FrameKind, id: string, text: string): Reply {
    const row = this.invite(id);
    const side = this.side(row, inst);
    if (!row || !side) return err(404, "not_found");
    if (FROM[kind] !== side) return err(403, "wrong_side");
    if (row.state === "cancelled" || row.state === "done") return err(409, "invite_ended");
    // A declined invite answers A exactly as a live one that B left alone would: the same order and mailbox checks, and the
    // position moves on, but nothing is stored. B (who knows it declined) is told the invite ended.
    if (row.state === "declined" && side === "B") return err(409, "invite_ended");
    if (FRAME_KINDS.indexOf(kind) !== FRAME_KINDS.indexOf(row.last_kind as FrameKind) + 1) return err(409, "out_of_order");
    const to = side === "A" ? row.b_inst : row.a_inst;
    if (this.pending(to) >= MAILBOX_CAP) return err(429, "mailbox_full");
    if (row.state === "declined") this.db.prepare("UPDATE invites SET last_kind = ? WHERE id = ?").run(kind, id);
    else {
      this.store(id, to, kind, side === "A" ? row.a_name : row.b_name, text);
      this.db.prepare("UPDATE invites SET last_kind = ?, state = ? WHERE id = ?").run(kind, kind === "ready" ? "done" : "open", id);
    }
    return reply(202, { status: "accepted" });
  }

  private read(a: { inst: string }): Reply {
    const frames = this.db.prepare("SELECT seq, invite_id, kind, from_name, payload FROM invite_frames WHERE to_inst = ? ORDER BY seq LIMIT ?").all(a.inst, MAX_READ) as Array<{ seq: number; invite_id: string; kind: string; from_name: string; payload: string }>;
    // B hears of a cancel here (a decline is never reported to A, and a cancel never counts as one).
    const ended = this.db.prepare("SELECT id FROM invites WHERE b_inst = ? AND state = 'cancelled' AND b_told = 0").all(a.inst) as Array<{ id: string }>;
    if (ended.length) this.db.prepare("UPDATE invites SET b_told = 1 WHERE b_inst = ? AND state = 'cancelled'").run(a.inst);
    return reply(200, { frames: frames.map((f) => ({ id: f.seq, inviteId: f.invite_id, kind: f.kind, from: f.from_name, payload: JSON.parse(f.payload) as unknown })), ended: ended.map((e) => e.id) });
  }

  private received(a: { inst: string }, raw: Buffer): Reply {
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); } catch { return err(400, "malformed"); }
    const ids = isObj(body) ? body["ids"] : undefined;
    if (!Array.isArray(ids) || ids.length > MAX_READ || !ids.every((i) => Number.isSafeInteger(i))) return err(400, "malformed");
    const del = this.db.prepare("DELETE FROM invite_frames WHERE seq = ? AND to_inst = ?");
    for (const i of ids as number[]) del.run(i, a.inst);
    return reply(200, { ok: true });
  }

  private decline(a: { inst: string }, id: string): Reply {
    const row = this.invite(id);
    const side = this.side(row, a.inst);
    if (!row || side !== "B") return err(404, "not_found");
    if (row.state !== "open") return err(409, "invite_ended");
    this.db.prepare("UPDATE invites SET state = 'declined' WHERE id = ?").run(id);
    this.db.prepare("INSERT INTO invite_declines (a_name, b_name, t) VALUES (?, ?, ?)").run(row.a_name, row.b_name, this.nowS());
    // Frames already queued for B stay out of its way; none ever goes to A.
    this.db.prepare("DELETE FROM invite_frames WHERE invite_id = ?").run(id);
    return reply(200, { ok: true });
  }

  private cancel(a: { inst: string }, id: string): Reply {
    const row = this.invite(id);
    const side = this.side(row, a.inst);
    if (!row || side !== "A") return err(404, "not_found");
    if (row.state === "cancelled" || row.state === "done") return err(409, "invite_ended");
    this.db.prepare("UPDATE invites SET state = 'cancelled' WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM invite_frames WHERE invite_id = ?").run(id);
    return reply(200, { ok: true });
  }
}
