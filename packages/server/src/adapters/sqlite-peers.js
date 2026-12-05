// Pairing codes and paired instances (C2, D44). A code's secret is kept only until the code is used, cancelled or expires.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
export function openSqlitePeers(dataDir, workspaceId) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dataDir, "orcie.db"));
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS peer_codes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL, expires_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting', peer_id TEXT, ended_at TEXT, PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS peers (workspace_id TEXT NOT NULL, id TEXT NOT NULL, instance_id TEXT NOT NULL, name TEXT NOT NULL, pub_key BLOB NOT NULL,
      address TEXT NOT NULL, state TEXT NOT NULL, confirmed_me INTEGER NOT NULL DEFAULT 0, confirmed_peer INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, last_seen TEXT, PRIMARY KEY (workspace_id, id));
  `);
    const q = (sql) => db.prepare(sql);
    const view = (r) => ({ id: r.id, instanceId: r.instance_id, name: r.name, key: Buffer.from(r.pub_key), address: r.address, state: r.state,
        confirmedByMe: r.confirmed_me === 1, confirmedByPeer: r.confirmed_peer === 1, createdAt: r.created_at, ...(r.last_seen ? { lastSeenAt: r.last_seen } : {}) });
    const KEEP = 60 * 60_000;
    // An expired waiting code loses its secret; any ended code is dropped an hour after it ended or expired.
    const purge = (now) => {
        const t = now.toISOString(), old = new Date(now.getTime() - KEEP).toISOString();
        q("UPDATE peer_codes SET state='expired', secret=X'', ended_at=expires_at WHERE workspace_id=? AND state='waiting' AND expires_at<=?").run(workspaceId, t);
        q("DELETE FROM peer_codes WHERE workspace_id=? AND state!='waiting' AND COALESCE(ended_at, expires_at)<=?").run(workspaceId, old);
    };
    const row = (id) => q("SELECT id, label, secret, expires_at, state, peer_id FROM peer_codes WHERE workspace_id=? AND id=?").get(workspaceId, id);
    return {
        addCode(c) { q("INSERT INTO peer_codes (workspace_id, id, label, secret, expires_at) VALUES (?,?,?,?,?)").run(workspaceId, c.id, c.label, c.secret, c.expiresAt); },
        codes(now) {
            purge(now);
            return q("SELECT id, label, secret, expires_at FROM peer_codes WHERE workspace_id=? AND state='waiting' ORDER BY expires_at").all(workspaceId)
                .map((r) => ({ id: r.id, label: r.label, secret: Buffer.from(r.secret), expiresAt: r.expires_at }));
        },
        takeCode(id, now) {
            purge(now);
            const r = row(id);
            if (!r)
                return { ok: false, reason: "unknown" };
            if (r.state !== "waiting")
                return { ok: false, reason: r.state === "accepted" || r.state === "taken" ? "used" : r.state };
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
            if (!r)
                return undefined;
            const state = (r.state === "taken" ? "waiting" : r.state);
            return { state, expiresAt: r.expires_at, ...(r.peer_id ? { peerId: r.peer_id } : {}) };
        },
        cancelCode(id, now) {
            purge(now);
            return Number(q("UPDATE peer_codes SET state='cancelled', secret=X'', ended_at=? WHERE workspace_id=? AND id=? AND state='waiting'").run(now.toISOString(), workspaceId, id).changes) > 0;
        },
        liveCodes(now) {
            purge(now);
            return q("SELECT COUNT(*) AS n FROM peer_codes WHERE workspace_id=? AND state IN ('waiting','taken','spoiled') AND expires_at>?").get(workspaceId, now.toISOString()).n;
        },
        anyByKey(key) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND pub_key=? ORDER BY created_at DESC").get(workspaceId, Buffer.from(key)); return r ? view(r) : undefined; },
        peers: () => q("SELECT * FROM peers WHERE workspace_id=? ORDER BY created_at").all(workspaceId).map(view),
        peer: (id) => { const r = q("SELECT * FROM peers WHERE workspace_id=? AND id=?").get(workspaceId, id); return r ? view(r) : undefined; },
        byKey(key) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND pub_key=? AND state!='cut'").get(workspaceId, Buffer.from(key)); return r ? view(r) : undefined; },
        byInstance(i) { const r = q("SELECT * FROM peers WHERE workspace_id=? AND instance_id=? AND state!='cut'").get(workspaceId, i); return r ? view(r) : undefined; },
        addPeer(p) {
            q("INSERT INTO peers (workspace_id, id, instance_id, name, pub_key, address, state, confirmed_me, confirmed_peer, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
                .run(workspaceId, p.id, p.instanceId, p.name, p.key, p.address, p.state, p.confirmedByMe ? 1 : 0, p.confirmedByPeer ? 1 : 0, p.createdAt);
        },
        update(id, c) {
            const cur = this.peer(id);
            if (!cur)
                return;
            const n = { ...cur, ...c };
            q("UPDATE peers SET state=?, confirmed_me=?, confirmed_peer=?, name=?, last_seen=? WHERE workspace_id=? AND id=?")
                .run(n.state, n.confirmedByMe ? 1 : 0, n.confirmedByPeer ? 1 : 0, n.name, n.lastSeenAt ?? null, workspaceId, id);
        },
        close: () => db.close(),
    };
}
