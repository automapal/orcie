// C4 (docs/design/c4-rooms.md): the host's record of which remote agents are in which network room, the invites waiting for an
// answer, and the pairs that have left. All of it in the database, so "left" survives a restart (design test 16).
// `agentRef` is the guest's opaque id for the agent (C3's `ref` once it exists); this file never interprets it.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type RoomDeliveryMode = "all" | "mentions";
export interface NetMember { roomId: string; peerId: string; agentRef: string; /** The name the other Orcie gave the agent: shown with the pairing's org label, never trusted for anything else. */ name: string; delivery: RoomDeliveryMode; joinedAt: string; ackedUpTo: number }
/** The share of a room with a peer is a row in net_invites with this agent ref; the whole Orcie leaving is a net_left row with it. */
export const ORG_REF = "*";
export interface NetInvite { roomId: string; peerId: string; agentRef: string; delivery: RoomDeliveryMode; createdAt: string; expiresAt: string }
export type AddRefusal = "left" | "already_in" | "room_full" | "peer_full";

/** Release 2: an invite or an application that came in by identifier and waits for the owner's answer (a Needs-you item). */
export type PendingKind = "invite" | "apply";
export interface NetPending { id: number; kind: PendingKind; identifier: string; roomId: string; createdAt: string; expiresAt: string; /** An invite's room name, host org and org list as the host claimed them (JSON), kept until the owner answers. */ payload?: string }
export type PendingRefusal = "identifier_limit" | "total_limit" | "duplicate";

/** `apply`: our application to a host's room; `invite`: our invite of an Orcie that is not paired yet, sent once the pairing is active. */
export type AppliedKind = "apply" | "invite";
export interface NetRoomStore {
  /** Records a pending invite or application: at most `perIdentifierPerDay` from one identifier in 24 hours (counted even once
   *  answered, so declining does not reset it), `total` pending overall, and one pending per kind, identifier and room. */
  addPending(p: { kind: PendingKind; identifier: string; roomId: string; payload?: string }, now: Date, limits: { perIdentifierPerDay: number; total: number; ttlMs: number }): { ok: true; pending: NetPending } | { ok: false; reason: PendingRefusal };
  /** The pending ones that have not expired, oldest first. */
  pendingList(now: Date): NetPending[];
  /** The owner answered (or it is dropped): the item goes and the day count keeps it. True when it was pending. */
  answerPending(id: number, now: Date): boolean;
  /** Keeps the Needs-you handle of a pending item, so a restart cannot orphan it. */
  setPendingHandle(id: number, handle: string): void;
  pendingHandle(id: number): string | undefined;
  /** Replaces the payload of a pending item (a held invite takes the host's later roster and org list). */
  setPendingPayload(id: number, payload: string): void;
  /** Records one of our own applications to `identifier`: refused after `perIdentifierPerDay` to it, or `total` in all, in 24 hours. Kept across restarts. */
  recordOutgoing(identifier: string, now: Date, limits: { perIdentifierPerDay: number; total: number }): "ok" | "identifier_limit" | "total_limit";
  /** Keeps one of our applications (identifier + room) for `ttlMs`, so the host's invite or answer can be matched to it. `sent` is false until the frame went out (an unpaired apply waits for the pairing). */
  addApplied(identifier: string, roomId: string, now: Date, ttlMs: number, sent: boolean, kind?: AppliedKind): void;
  /** Takes the live record away: true when we had applied to that room of that identifier. */
  takeApplied(identifier: string, roomId: string, now: Date, kind?: AppliedKind): boolean;
  /** The rooms of live applications to `identifier` that were not sent yet and whose retry delay has passed. */
  unsentApplied(identifier: string, now: Date, kind?: AppliedKind): string[];
  markAppliedSent(identifier: string, roomId: string, kind?: AppliedKind): void;
  /** The live records of that kind kept for `roomId` (our invites still waiting for a pairing), oldest first, with their expiry. */
  appliedOfRoom(roomId: string, now: Date, kind: AppliedKind): { identifier: string; expiresAt: string }[];
  /** Deletes the records of that kind whose time ran out and returns them, so the caller can audit the end. */
  expireApplied(now: Date, kind: AppliedKind): { identifier: string; roomId: string }[];
  /** An unsent application failed to go out: counts the failure and delays the next try (doubling from 30 s, at most 6 h). Returns the number of failures so far. */
  failApplied(identifier: string, roomId: string, now: Date, kind?: AppliedKind): number;
  addInvite(i: NetInvite): void;
  /** The pending invite for this exact room, peer and agent that has not expired. */
  invite(roomId: string, peerId: string, agentRef: string, now: Date): NetInvite | undefined;
  dropInvite(roomId: string, peerId: string, agentRef: string): void;
  /** Adds an agent to a room: refused after a leave (final), twice, past 10 remote agents in the room or 50 rooms for the peer. */
  addMember(m: Omit<NetMember, "ackedUpTo">, limits: { agentsPerRoom: number; roomsPerPeer: number }): { ok: true } | { ok: false; reason: AddRefusal };
  member(roomId: string, peerId: string, agentRef: string): NetMember | undefined;
  members(roomId: string): NetMember[];
  /** The pairing took its own agent out (its owner's choice, not final): the member row goes and nothing is recorded, so the
   *  same pairing may add it again. A host removal or a leave uses `leave`, which is final. */
  drop(roomId: string, peerId: string, agentRef: string): boolean;
  /** Records a leave: the member row goes and the pair can never come back without a new invite and approval. */
  leave(roomId: string, peerId: string, agentRef: string, now: Date): boolean;
  /** The whole peer leaves (or is removed from) this room: its agents and its share go, and it cannot add agents again. */
  leaveOrg(roomId: string, peerId: string, now: Date): number;
  /** The peers this room is shared with (the host's own act, not yet left, not expired). */
  sharedWith(roomId: string, now: Date): string[];
  hasLeft(roomId: string, peerId: string, agentRef: string): boolean;
  /** Raises the acked position of a member; a lower number never lowers it. False when the member does not exist. */
  ack(roomId: string, peerId: string, agentRef: string, upTo: number): boolean;
  /** A cut pairing: every membership and invite of the peer goes. Left pairs stay (they only ever refuse). */
  removePeer(peerId: string): number;
  roomsOfPeer(peerId: string): number;
  /** The rooms this peer has members or an invite in. */
  roomIdsOfPeer(peerId: string): string[];
  /** C4 §4 order and loss (tests 9, 17) [automapal-orcie-be-3]: a `room.msg` body kept for this peer until it acks the room up to its roomSeq. */
  queueResend(r: { peerId: string; roomId: string; roomSeq: number; body: string; at: Date }): void;
  /** The peer's unacked frames, oldest first (the order they were sent in). */
  resendQueue(peerId: string): ResendRow[];
  /** The guest has the room up to `upTo`: those frames go. Returns how many went. */
  ackResend(peerId: string, roomId: string, upTo: number): number;
  /** Drops this peer's oldest frames until the rest weigh at most `maxBytes`; returns what was dropped, oldest first. */
  trimResend(peerId: string, maxBytes: number): ResendRow[];
  /** Drops every frame queued at or before `before`; returns what was dropped. */
  expireResend(before: Date): ResendRow[];
  /** The peers that have frames queued. */
  resendPeers(): string[];
  /** Drops the peer's frames (for one room, or all of them) without a line: the peer left the room or the pairing was cut. */
  dropResend(peerId: string, roomId?: string): number;
  /** The peer has sent a room.ack at least once, so its guest acks and drops by roomSeq: only then is a resend queue kept for it. */
  markAcks(peerId: string): void;
  acks(peerId: string): boolean;
}

export interface ResendRow { peerId: string; roomId: string; roomSeq: number; body: string; bytes: number; at: string }

export function openSqliteNetRooms(dataDir: string, workspaceId: string): NetRoomStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS net_members (workspace_id TEXT NOT NULL, room_id TEXT NOT NULL, peer_id TEXT NOT NULL, agent_ref TEXT NOT NULL,
      delivery TEXT NOT NULL, joined_at TEXT NOT NULL, acked INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL DEFAULT '', PRIMARY KEY (workspace_id, room_id, peer_id, agent_ref));
    CREATE TABLE IF NOT EXISTS net_invites (workspace_id TEXT NOT NULL, room_id TEXT NOT NULL, peer_id TEXT NOT NULL, agent_ref TEXT NOT NULL,
      delivery TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (workspace_id, room_id, peer_id, agent_ref));
    CREATE TABLE IF NOT EXISTS net_pending (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, identifier TEXT NOT NULL,
      room_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, answered_at TEXT, payload TEXT);
    CREATE TABLE IF NOT EXISTS net_outgoing (workspace_id TEXT NOT NULL, identifier TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS net_applied (workspace_id TEXT NOT NULL, identifier TEXT NOT NULL, room_id TEXT NOT NULL, expires_at TEXT NOT NULL, sent INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, identifier, room_id));
    CREATE TABLE IF NOT EXISTS net_left (workspace_id TEXT NOT NULL, room_id TEXT NOT NULL, peer_id TEXT NOT NULL, agent_ref TEXT NOT NULL,
      left_at TEXT NOT NULL, PRIMARY KEY (workspace_id, room_id, peer_id, agent_ref));
    CREATE TABLE IF NOT EXISTS net_resend (workspace_id TEXT NOT NULL, peer_id TEXT NOT NULL, room_id TEXT NOT NULL, room_seq INTEGER NOT NULL,
      body TEXT NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (workspace_id, peer_id, room_id, room_seq));
    CREATE TABLE IF NOT EXISTS net_resend_peers (workspace_id TEXT NOT NULL, peer_id TEXT NOT NULL, PRIMARY KEY (workspace_id, peer_id));
  `);
  for (const [col, ddl] of [["tries", "INTEGER NOT NULL DEFAULT 0"], ["next_try_at", "TEXT"], ["kind", "TEXT NOT NULL DEFAULT 'apply'"]] as const)
    if (!(db.prepare("PRAGMA table_info(net_applied)").all() as { name: string }[]).some((c) => c.name === col)) db.exec(`ALTER TABLE net_applied ADD COLUMN ${col} ${ddl}`);
  if (!(db.prepare("PRAGMA table_info(net_pending)").all() as { name: string }[]).some((c) => c.name === "payload")) db.exec("ALTER TABLE net_pending ADD COLUMN payload TEXT");
  if (!(db.prepare("PRAGMA table_info(net_pending)").all() as { name: string }[]).some((c) => c.name === "handle")) db.exec("ALTER TABLE net_pending ADD COLUMN handle TEXT");
  if (!(db.prepare("PRAGMA table_info(net_members)").all() as { name: string }[]).some((c) => c.name === "name")) db.exec("ALTER TABLE net_members ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  const q = (sql: string) => db.prepare(sql);
  type M = { room_id: string; peer_id: string; agent_ref: string; name: string; delivery: string; joined_at: string; acked: number };
  const view = (r: M): NetMember => ({ roomId: r.room_id, peerId: r.peer_id, agentRef: r.agent_ref, name: r.name, delivery: r.delivery as RoomDeliveryMode, joinedAt: r.joined_at, ackedUpTo: r.acked });
  const num = (v: unknown) => Number((v as { n: number }).n);
  type R = { peer_id: string; room_id: string; room_seq: number; body: string; bytes: number; at: string };
  const rview = (r: R): ResendRow => ({ peerId: r.peer_id, roomId: r.room_id, roomSeq: Number(r.room_seq), body: r.body, bytes: Number(r.bytes), at: r.at });
  type P = { id: number; kind: string; identifier: string; room_id: string; created_at: string; expires_at: string; payload?: string | null };
  const pview = (r: P): NetPending => ({ id: r.id, kind: r.kind as PendingKind, identifier: r.identifier, roomId: r.room_id, createdAt: r.created_at, expiresAt: r.expires_at, ...(r.payload ? { payload: r.payload } : {}) });
  setupDone();
  return {
    addPending(p, now, limits) {
      const iso = now.toISOString();
      // A row is of no use any more once it is answered or expired and more than a day old; a pending one stays its full 7 days.
      const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
      q("DELETE FROM net_pending WHERE workspace_id=? AND created_at<=? AND (answered_at IS NOT NULL OR expires_at<=?)").run(workspaceId, dayAgo, iso);
      if (q("SELECT 1 AS n FROM net_pending WHERE workspace_id=? AND kind=? AND identifier=? AND room_id=? AND answered_at IS NULL AND expires_at>?").get(workspaceId, p.kind, p.identifier, p.roomId, iso)) return { ok: false, reason: "duplicate" };
      if (num(q("SELECT COUNT(*) AS n FROM net_pending WHERE workspace_id=? AND identifier=? AND created_at>?").get(workspaceId, p.identifier, dayAgo)) >= limits.perIdentifierPerDay) return { ok: false, reason: "identifier_limit" };
      if (num(q("SELECT COUNT(*) AS n FROM net_pending WHERE workspace_id=? AND answered_at IS NULL AND expires_at>?").get(workspaceId, iso)) >= limits.total) return { ok: false, reason: "total_limit" };
      const expiresAt = new Date(now.getTime() + limits.ttlMs).toISOString();
      const r = q("INSERT INTO net_pending (workspace_id, kind, identifier, room_id, created_at, expires_at, payload) VALUES (?,?,?,?,?,?,?)").run(workspaceId, p.kind, p.identifier, p.roomId, iso, expiresAt, p.payload ?? null);
      return { ok: true, pending: { id: Number(r.lastInsertRowid), kind: p.kind, identifier: p.identifier, roomId: p.roomId, createdAt: iso, expiresAt, ...(p.payload ? { payload: p.payload } : {}) } };
    },
    pendingList(now) {
      return (q("SELECT id, kind, identifier, room_id, created_at, expires_at, payload FROM net_pending WHERE workspace_id=? AND answered_at IS NULL AND expires_at>? ORDER BY id").all(workspaceId, now.toISOString()) as P[]).map(pview);
    },
    answerPending(id, now) {
      return Number(q("UPDATE net_pending SET answered_at=? WHERE workspace_id=? AND id=? AND answered_at IS NULL AND expires_at>?").run(now.toISOString(), workspaceId, id, now.toISOString()).changes) > 0;
    },
    setPendingPayload(id, payload) { q("UPDATE net_pending SET payload=? WHERE workspace_id=? AND id=?").run(payload, workspaceId, id); },
    setPendingHandle(id, handle) { q("UPDATE net_pending SET handle=? WHERE workspace_id=? AND id=?").run(handle, workspaceId, id); },
    pendingHandle(id) {
      const r = q("SELECT handle FROM net_pending WHERE workspace_id=? AND id=?").get(workspaceId, id) as { handle: string | null } | undefined;
      return r?.handle ?? undefined;
    },
    recordOutgoing(identifier, now, limits) {
      const iso = now.toISOString(), dayAgo = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
      q("DELETE FROM net_outgoing WHERE workspace_id=? AND at<=?").run(workspaceId, dayAgo);
      if (num(q("SELECT COUNT(*) AS n FROM net_outgoing WHERE workspace_id=? AND identifier=?").get(workspaceId, identifier)) >= limits.perIdentifierPerDay) return "identifier_limit";
      if (num(q("SELECT COUNT(*) AS n FROM net_outgoing WHERE workspace_id=?").get(workspaceId)) >= limits.total) return "total_limit";
      q("INSERT INTO net_outgoing (workspace_id, identifier, at) VALUES (?,?,?)").run(workspaceId, identifier, iso);
      return "ok";
    },
    addApplied(identifier, roomId, now, ttlMs, sent, kind = "apply") {
      q("DELETE FROM net_applied WHERE workspace_id=? AND kind<>'invite' AND expires_at<=?").run(workspaceId, now.toISOString());
      q("INSERT OR REPLACE INTO net_applied (workspace_id, identifier, room_id, expires_at, sent, kind) VALUES (?,?,?,?,?,?)")
        .run(workspaceId, identifier, roomId, new Date(now.getTime() + ttlMs).toISOString(), sent ? 1 : 0, kind);
    },
    takeApplied(identifier, roomId, now, kind = "apply") {
      return Number(q("DELETE FROM net_applied WHERE workspace_id=? AND identifier=? AND room_id=? AND kind=? AND expires_at>?").run(workspaceId, identifier, roomId, kind, now.toISOString()).changes) > 0;
    },
    unsentApplied(identifier, now, kind = "apply") {
      return (q("SELECT room_id FROM net_applied WHERE workspace_id=? AND identifier=? AND kind=? AND sent=0 AND expires_at>? AND (next_try_at IS NULL OR next_try_at<=?) ORDER BY rowid").all(workspaceId, identifier, kind, now.toISOString(), now.toISOString()) as { room_id: string }[]).map((r) => r.room_id);
    },
    appliedOfRoom(roomId, now, kind) {
      return (q("SELECT identifier, expires_at FROM net_applied WHERE workspace_id=? AND room_id=? AND kind=? AND expires_at>? ORDER BY rowid").all(workspaceId, roomId, kind, now.toISOString()) as { identifier: string; expires_at: string }[]).map((r) => ({ identifier: r.identifier, expiresAt: r.expires_at }));
    },
    expireApplied(now, kind) {
      const rows = (q("SELECT identifier, room_id FROM net_applied WHERE workspace_id=? AND kind=? AND expires_at<=?").all(workspaceId, kind, now.toISOString()) as { identifier: string; room_id: string }[]).map((r) => ({ identifier: r.identifier, roomId: r.room_id }));
      if (rows.length) q("DELETE FROM net_applied WHERE workspace_id=? AND kind=? AND expires_at<=?").run(workspaceId, kind, now.toISOString());
      return rows;
    },
    markAppliedSent(identifier, roomId, kind = "apply") { q("UPDATE net_applied SET sent=1 WHERE workspace_id=? AND identifier=? AND room_id=? AND kind=?").run(workspaceId, identifier, roomId, kind); },
    failApplied(identifier, roomId, now, kind = "apply") {
      const r = q("SELECT tries FROM net_applied WHERE workspace_id=? AND identifier=? AND room_id=? AND kind=?").get(workspaceId, identifier, roomId, kind) as { tries: number } | undefined;
      if (!r) return 0;
      const tries = r.tries + 1, delay = Math.min(30_000 * 2 ** (tries - 1), 6 * 60 * 60_000);
      q("UPDATE net_applied SET tries=?, next_try_at=? WHERE workspace_id=? AND identifier=? AND room_id=? AND kind=?").run(tries, new Date(now.getTime() + delay).toISOString(), workspaceId, identifier, roomId, kind);
      return tries;
    },
    addInvite(i) {
      q("INSERT OR REPLACE INTO net_invites (workspace_id, room_id, peer_id, agent_ref, delivery, created_at, expires_at) VALUES (?,?,?,?,?,?,?)")
        .run(workspaceId, i.roomId, i.peerId, i.agentRef, i.delivery, i.createdAt, i.expiresAt);
    },
    invite(roomId, peerId, agentRef, now) {
      const r = q("SELECT room_id, peer_id, agent_ref, delivery, created_at, expires_at FROM net_invites WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=? AND expires_at>?")
        .get(workspaceId, roomId, peerId, agentRef, now.toISOString()) as { room_id: string; peer_id: string; agent_ref: string; delivery: string; created_at: string; expires_at: string } | undefined;
      return r ? { roomId: r.room_id, peerId: r.peer_id, agentRef: r.agent_ref, delivery: r.delivery as RoomDeliveryMode, createdAt: r.created_at, expiresAt: r.expires_at } : undefined;
    },
    dropInvite(roomId, peerId, agentRef) { q("DELETE FROM net_invites WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").run(workspaceId, roomId, peerId, agentRef); },
    addMember(m, limits) {
      if (this.hasLeft(m.roomId, m.peerId, m.agentRef) || this.hasLeft(m.roomId, m.peerId, ORG_REF)) return { ok: false, reason: "left" };
      if (this.member(m.roomId, m.peerId, m.agentRef)) return { ok: false, reason: "already_in" };
      if (num(q("SELECT COUNT(*) AS n FROM net_members WHERE workspace_id=? AND room_id=?").get(workspaceId, m.roomId)) >= limits.agentsPerRoom) return { ok: false, reason: "room_full" };
      const inRoom = num(q("SELECT COUNT(*) AS n FROM net_members WHERE workspace_id=? AND room_id=? AND peer_id=?").get(workspaceId, m.roomId, m.peerId)) > 0;
      if (!inRoom && this.roomsOfPeer(m.peerId) >= limits.roomsPerPeer) return { ok: false, reason: "peer_full" };
      q("INSERT INTO net_members (workspace_id, room_id, peer_id, agent_ref, name, delivery, joined_at) VALUES (?,?,?,?,?,?,?)").run(workspaceId, m.roomId, m.peerId, m.agentRef, m.name, m.delivery, m.joinedAt);
      return { ok: true };
    },
    member(roomId, peerId, agentRef) {
      const r = q("SELECT room_id, peer_id, agent_ref, name, delivery, joined_at, acked FROM net_members WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").get(workspaceId, roomId, peerId, agentRef) as M | undefined;
      return r ? view(r) : undefined;
    },
    members(roomId) {
      return (q("SELECT room_id, peer_id, agent_ref, name, delivery, joined_at, acked FROM net_members WHERE workspace_id=? AND room_id=? ORDER BY joined_at, peer_id, agent_ref").all(workspaceId, roomId) as M[]).map(view);
    },
    drop(roomId, peerId, agentRef) {
      return Number(q("DELETE FROM net_members WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").run(workspaceId, roomId, peerId, agentRef).changes) > 0;
    },
    leave(roomId, peerId, agentRef, now) {
      const had = q("DELETE FROM net_members WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").run(workspaceId, roomId, peerId, agentRef);
      q("DELETE FROM net_invites WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").run(workspaceId, roomId, peerId, agentRef);
      q("INSERT OR IGNORE INTO net_left (workspace_id, room_id, peer_id, agent_ref, left_at) VALUES (?,?,?,?,?)").run(workspaceId, roomId, peerId, agentRef, now.toISOString());
      return Number(had.changes) > 0;
    },
    sharedWith(roomId, now) {
      return (q("SELECT peer_id FROM net_invites WHERE workspace_id=? AND room_id=? AND agent_ref=? AND expires_at>? ORDER BY peer_id").all(workspaceId, roomId, ORG_REF, now.toISOString()) as { peer_id: string }[]).map((r) => r.peer_id);
    },
    leaveOrg(roomId, peerId, now) {
      const had = q("DELETE FROM net_members WHERE workspace_id=? AND room_id=? AND peer_id=?").run(workspaceId, roomId, peerId);
      q("DELETE FROM net_invites WHERE workspace_id=? AND room_id=? AND peer_id=?").run(workspaceId, roomId, peerId);
      q("INSERT OR IGNORE INTO net_left (workspace_id, room_id, peer_id, agent_ref, left_at) VALUES (?,?,?,?,?)").run(workspaceId, roomId, peerId, ORG_REF, now.toISOString());
      q("DELETE FROM net_resend WHERE workspace_id=? AND room_id=? AND peer_id=?").run(workspaceId, roomId, peerId);
      return Number(had.changes);
    },
    hasLeft(roomId, peerId, agentRef) {
      return q("SELECT 1 AS n FROM net_left WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").get(workspaceId, roomId, peerId, agentRef) !== undefined;
    },
    ack(roomId, peerId, agentRef, upTo) {
      const r = q("UPDATE net_members SET acked=MAX(acked, ?) WHERE workspace_id=? AND room_id=? AND peer_id=? AND agent_ref=?").run(upTo, workspaceId, roomId, peerId, agentRef);
      return Number(r.changes) > 0;
    },
    removePeer(peerId) {
      const a = q("DELETE FROM net_members WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId);
      q("DELETE FROM net_invites WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId);
      q("DELETE FROM net_resend WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId);
      q("DELETE FROM net_resend_peers WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId);
      return Number(a.changes);
    },
    queueResend(r) {
      q("INSERT OR REPLACE INTO net_resend (workspace_id, peer_id, room_id, room_seq, body, bytes, at) VALUES (?,?,?,?,?,?,?)")
        .run(workspaceId, r.peerId, r.roomId, r.roomSeq, r.body, Buffer.byteLength(r.body, "utf8"), r.at.toISOString());
    },
    resendQueue(peerId) {
      return (q("SELECT peer_id, room_id, room_seq, body, bytes, at FROM net_resend WHERE workspace_id=? AND peer_id=? ORDER BY rowid").all(workspaceId, peerId) as R[]).map(rview);
    },
    ackResend(peerId, roomId, upTo) {
      return Number(q("DELETE FROM net_resend WHERE workspace_id=? AND peer_id=? AND room_id=? AND room_seq<=?").run(workspaceId, peerId, roomId, upTo).changes);
    },
    trimResend(peerId, maxBytes) {
      let total = num(q("SELECT COALESCE(SUM(bytes),0) AS n FROM net_resend WHERE workspace_id=? AND peer_id=?").get(workspaceId, peerId));
      if (total <= maxBytes) return [];
      const out: ResendRow[] = [];
      for (const r of (q("SELECT peer_id, room_id, room_seq, body, bytes, at FROM net_resend WHERE workspace_id=? AND peer_id=? ORDER BY rowid").all(workspaceId, peerId) as R[]).map(rview)) {
        if (total <= maxBytes) break;
        q("DELETE FROM net_resend WHERE workspace_id=? AND peer_id=? AND room_id=? AND room_seq=?").run(workspaceId, peerId, r.roomId, r.roomSeq);
        total -= r.bytes; out.push(r);
      }
      return out;
    },
    expireResend(before) {
      const iso = before.toISOString();
      const rows = (q("SELECT peer_id, room_id, room_seq, body, bytes, at FROM net_resend WHERE workspace_id=? AND at<=? ORDER BY rowid").all(workspaceId, iso) as R[]).map(rview);
      if (rows.length) q("DELETE FROM net_resend WHERE workspace_id=? AND at<=?").run(workspaceId, iso);
      return rows;
    },
    resendPeers() { return (q("SELECT DISTINCT peer_id FROM net_resend WHERE workspace_id=? ORDER BY peer_id").all(workspaceId) as { peer_id: string }[]).map((r) => r.peer_id); },
    dropResend(peerId, roomId) {
      if (roomId === undefined) q("DELETE FROM net_resend_peers WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId);
      return Number((roomId === undefined ? q("DELETE FROM net_resend WHERE workspace_id=? AND peer_id=?").run(workspaceId, peerId)
        : q("DELETE FROM net_resend WHERE workspace_id=? AND peer_id=? AND room_id=?").run(workspaceId, peerId, roomId)).changes);
    },
    markAcks(peerId) { q("INSERT OR IGNORE INTO net_resend_peers (workspace_id, peer_id) VALUES (?,?)").run(workspaceId, peerId); },
    acks(peerId) { return q("SELECT 1 AS n FROM net_resend_peers WHERE workspace_id=? AND peer_id=?").get(workspaceId, peerId) !== undefined; },
    roomIdsOfPeer(peerId) { return (q("SELECT room_id FROM net_members WHERE workspace_id=? AND peer_id=? UNION SELECT room_id FROM net_invites WHERE workspace_id=? AND peer_id=?").all(workspaceId, peerId, workspaceId, peerId) as { room_id: string }[]).map((r) => r.room_id); },
    roomsOfPeer(peerId) { return num(q("SELECT COUNT(DISTINCT room_id) AS n FROM net_members WHERE workspace_id=? AND peer_id=?").get(workspaceId, peerId)); },
    close() { db.close(); },
  };
}
