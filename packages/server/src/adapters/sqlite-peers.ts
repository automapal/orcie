// Pairing codes and paired instances (C2, D44). A code's secret is kept only until the code is used, cancelled or expires.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PeerState } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface CodeRow { id: string; label: string; secret: Buffer; expiresAt: string }
export type CodeState = "waiting" | "accepted" | "expired" | "cancelled" | "spoiled";
export type TakeResult = { ok: true; code: CodeRow } | { ok: false; reason: "spoiled" | "used" | "expired" | "cancelled" | "unknown" };
export interface PeerRow {
  id: string; instanceId: string; name: string; key: Buffer; address: string; state: PeerState;
  confirmedByMe: boolean; confirmedByPeer: boolean; createdAt: string; lastSeenAt?: string;
  /** C4 test 11 [automapal-orcie-be-3]: cut here while no session was up, and the other instance hasn't been told yet. */
  cutNotice?: boolean;
}

export interface PeerStore {
  addCode(c: CodeRow): void;
  /** Waiting codes not past `now`. */
  codes(now: Date): CodeRow[];
  /**
   * Takes a waiting code for use: from here it is no longer waiting, so it works once and a wrong proof spoils it. Its secret is
   * erased when it ends; its state is kept for PEER_LIMITS.codeStateKeepMs (the code panel polls it).
   */
  takeCode(id: string, now: Date): TakeResult;
  endCode(id: string, state: "accepted" | "spoiled", now: Date, peerId?: string): void;
  codeState(id: string, now: Date): { state: CodeState; expiresAt: string; peerId?: string } | undefined;
  cancelCode(id: string, now: Date): boolean;
  /** Codes before their expiry that are waiting, or were spoiled (so a second try still hears "spoiled"). */
  liveCodes(now: Date): number;
  /** Any row with this key, cut ones included (a cut peer that comes back is told so). */
  anyByKey(key: Uint8Array): PeerRow | undefined;
  peers(): PeerRow[];
  peer(id: string): PeerRow | undefined;
  /** The paired (not cut) instance with this key. */
  byKey(key: Uint8Array): PeerRow | undefined;
  byInstance(instanceId: string): PeerRow | undefined;
  addPeer(p: PeerRow): void;
  update(id: string, change: Partial<Pick<PeerRow, "state" | "confirmedByMe" | "confirmedByPeer" | "name" | "lastSeenAt" | "address" | "cutNotice">>): void;
}

export function openSqlitePeers(dataDir: string, workspaceId: string): PeerStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS peer_codes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL, expires_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting', peer_id TEXT, ended_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS peers (workspace_id TEXT NOT NULL, id TEXT NOT NULL, instance_id TEXT NOT NULL, name TEXT NOT NULL, pub_key BLOB NOT NULL,
      address TEXT NOT NULL, state TEXT NOT NULL, confirmed_me INTEGER NOT NULL DEFAULT 0, confirmed_peer INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, last_seen TEXT, PRIMARY KEY (workspace_id, id));
  `);
  if (!(db.prepare("PRAGMA table_info(peers)").all() as Array<{ name: string }>).some((c) => c.name === "cut_notice")) db.exec("ALTER TABLE peers ADD COLUMN cut_notice INTEGER NOT NULL DEFAULT 0");
  const q = (sql: string) => db.prepare(sql);
  type R = { id: string; instance_id: string; name: string; pub_key: Uint8Array; address: string; state: string; confirmed_me: number; confirmed_peer: number; created_at: string; last_seen: string | null; cut_notice: number };
  const view = (r: R): PeerRow => ({ id: r.id, instanceId: r.instance_id, name: r.name, key: Buffer.from(r.pub_key), address: r.address, state: r.state as PeerState,
    confirmedByMe: r.confirmed_me === 1, confirmedByPeer: r.confirmed_peer === 1, createdAt: r.created_at, ...(r.last_seen ? { lastSeenAt: r.last_seen } : {}), ...(r.cut_notice === 1 ? { cutNotice: true } : {}) });
  const KEEP = 60 * 60_000;
  // An expired waiting code loses its secret; any ended code is dropped an hour after it ended or expired.
  const purge = (now: Date) => {
    const t = now.toISOString(), old = new Date(now.getTime() - KEEP).toISOString();
    q("UPDATE peer_codes SET state='expired', secret=X'', ended_at=expires_at WHERE workspace_id=? AND state='waiting' AND expires_at<=?").run(workspaceId, t);
    q("DELETE FROM peer_codes WHERE workspace_id=? AND state!='waiting' AND COALESCE(ended_at, expires_at)<=?").run(workspaceId, old);
  };
  type C = { id: string; label: string; secret: Uint8Array; expires_at: string; state: string; peer_id: string | null };
  const row = (id: string) => q("SELECT id, label, secret, expires_at, state, peer_id FROM peer_codes WHERE workspace_id=? AND id=?").get(workspaceId, id) as C | undefined;
  setupDone();
  return {
    addCode(c) { q("INSERT INTO peer_codes (workspace_id, id, label, secret, expires_at) VALUES (?,?,?,?,?)").run(workspaceId, c.id, c.label, c.secret, c.expiresAt); },
    codes(now) {
      purge(now);
      return (q("SELECT id, label, secret, expires_at FROM peer_codes WHERE workspace_id=? AND state='waiting' ORDER BY expires_at").all(workspaceId) as C[])
        .map((r) => ({ id: r.id, label: r.label, secret: Buffer.from(r.secret), expiresAt: r.expires_at }));
    },
    takeCode(id, now) {
      purge(now);
      const r = row(id);
      if (!r) return { ok: false, reason: "unknown" };
      if (r.state !== "waiting") return { ok: false, reason: r.state === "accepted" || r.state === "taken" ? "used" : r.state as "spoiled" | "expired" | "cancelled" };
      // Taken now: a second connection with the same code finds it "used" (or spoiled, once a bad proof ends it).
      q("UPDATE peer_codes SET state='taken' WHERE workspace_id=? AND id=? AND state='waiting'").run(workspaceId, id);
      return { ok: true, code: { id: r.id, label: r.label, secret: Buffer.from(r.secret), expiresAt: r.expires_at } };
    },
    endCode(id, state, now, peerId) {
      // The injected clock, as purge() uses: the wall clock here deleted a just-ended code under a clock set ahead (QA, #48).
      q("UPDATE peer_codes SET state=?, peer_id=?, secret=X'', ended_at=? WHERE workspace_id=? AND id=?").run(state, peerId ?? null, now.toISOString(), workspaceId, id);
    },
    codeState(id, now) {
      purge(now);
      const r = row(id);
      if (!r) return undefined;
      const state = (r.state === "taken" ? "waiting" : r.state) as CodeState;
      return { state, expiresAt: r.expires_at, ...(r.peer_id ? { peerId: r.peer_id } : {}) };
    },
    cancelCode(id, now) {
      purge(now);
      return Number(q("UPDATE peer_codes SET state='cancelled', secret=X'', ended_at=? WHERE workspace_id=? AND id=? AND state='waiting'").run(now.toISOString(), workspaceId, id).changes) > 0;
    },
    liveCodes(now) {
      purge(now);
      return (q("SELECT COUNT(*) AS n FROM peer_codes WHERE workspace_id=? AND state IN ('waiting','taken','spoiled') AND expires_at>?").get(workspaceId, now.toISOString()) as { n: number }).n;
    },
    anyByKey(key) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND pub_key=? ORDER BY created_at DESC").get(workspaceId, Buffer.from(key)) as R | undefined; return r ? view(r) : undefined; },
    peers: () => (q("SELECT * FROM peers WHERE workspace_id=? ORDER BY created_at").all(workspaceId) as R[]).map(view),
    peer: (id) => { const r = q("SELECT * FROM peers WHERE workspace_id=? AND id=?").get(workspaceId, id) as R | undefined; return r ? view(r) : undefined; },
    byKey(key) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND pub_key=? AND state!='cut'").get(workspaceId, Buffer.from(key)) as R | undefined; return r ? view(r) : undefined; },
    byInstance(i) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND instance_id=? AND state!='cut'").get(workspaceId, i) as R | undefined; return r ? view(r) : undefined; },
    addPeer(p) {
      q("INSERT INTO peers (workspace_id, id, instance_id, name, pub_key, address, state, confirmed_me, confirmed_peer, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, p.id, p.instanceId, p.name, p.key, p.address, p.state, p.confirmedByMe ? 1 : 0, p.confirmedByPeer ? 1 : 0, p.createdAt);
    },
    update(id, c) {
      const cur = this.peer(id); if (!cur) return;
      const n = { ...cur, ...c };
      q("UPDATE peers SET state=?, confirmed_me=?, confirmed_peer=?, name=?, last_seen=?, address=?, cut_notice=? WHERE workspace_id=? AND id=?")
        .run(n.state, n.confirmedByMe ? 1 : 0, n.confirmedByPeer ? 1 : 0, n.name, n.lastSeenAt ?? null, n.address, n.cutNotice ? 1 : 0, workspaceId, id);
    },
    close: () => db.close(),
  };
}
