import { ensureVisibleMessages } from "./sqlite-visible.js";
import { beginSetup } from "./sqlite-setup.js";
import { todoMetaOf } from "./sqlite-todos.js";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DeliveredMessage, DeliveryStore, ReviewSource } from "../ports.js";
import { policyOf } from "../domain/room-policy.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** #1662 §8 [automapal-orcie-be]: a guest line's binding id from the stored channel column; a bad value gives none. */
function bindingOf(json: string): Pick<DeliveredMessage, "channel"> {
  try { const v = JSON.parse(json) as { bindingId?: unknown }; return typeof v.bindingId === "string" ? { channel: { bindingId: v.bindingId } } : {}; } catch { return {}; }
}

export function openSqliteDelivery(dataDir: string, workspaceId: string): DeliveryStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS delivery_positions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id));
    CREATE TABLE IF NOT EXISTS trusted_rooms (workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, trusted_at TEXT NOT NULL, PRIMARY KEY (workspace_id, conversation_id));
    CREATE TABLE IF NOT EXISTS wake_requests (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, due_at_ms INTEGER NOT NULL, PRIMARY KEY (workspace_id, agent_id));
  `);
  ensureVisibleMessages(db); // D128
  const q = (sql: string) => db.prepare(sql);
  if (!(db.prepare("PRAGMA table_info(wake_requests)").all() as Array<{ name: string }>).some((c) => c.name === "conversation_id")) db.exec("ALTER TABLE wake_requests ADD COLUMN conversation_id TEXT"); // D115: the owner DM a still_working wake returns to
  type M = { seq: number; sender_id: string; sender_name: string; sender_role: string; text: string; created_at: string; tainted: number; parent_seq?: number | null; sender_org?: string | null; meta?: string | null; channel?: string | null };
  // The files table belongs to the store; it may not exist yet in a delivery-only test database.
  const filesOf = (c: string, seq: number): Array<{ id: string; name: string; size: number; contentType: string }> => {
    try {
      return (q("SELECT id, name, size, content_type FROM files WHERE workspace_id=? AND conversation_id=? AND message_seq=? ORDER BY rowid").all(workspaceId, c, seq) as Array<{ id: string; name: string; size: number; content_type: string }>)
        .map((f) => ({ id: f.id, name: f.name, size: Number(f.size), contentType: f.content_type }));
    } catch { return []; }
  };
  const view = (r: M & { conversation_id?: string }): DeliveredMessage => {
    const files = r.conversation_id !== undefined ? filesOf(r.conversation_id, r.seq) : [];
    return { seq: r.seq, senderId: r.sender_id, senderName: r.sender_name, senderRole: r.sender_role as DeliveredMessage["senderRole"], text: r.text, createdAt: r.created_at, tainted: r.tainted === 1, ...(r.parent_seq !== null && r.parent_seq !== undefined ? { parentSeq: r.parent_seq } : {}), ...(files.length > 0 ? { files } : {}), ...(r.sender_org ? { senderOrg: r.sender_org } : {}), ...(r.sender_role === "system" ? todoMetaOf(r.meta) : {}), ...(r.sender_role === "guest" && r.channel ? bindingOf(r.channel) : {}) };
  };
  // D91 clear rule. The messages table belongs to the store; columns added after it was made are checked on each call (cheap),
  // so a database the store hasn't upgraded yet is read as if no line carried a peer id.
  const cols = () => new Set((q("PRAGMA table_info(messages)").all() as Array<{ name: string }>).map((c) => c.name));
  const LOCAL_OWNER = "sender_role='owner' AND (sender_org IS NULL OR sender_org='')";
  const review: ReviewSource = {
    lastOwnerSeq: (c) => (q(`SELECT MAX(COALESCE(sent_seq, seq)) AS s FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND ${LOCAL_OWNER}`).get(workspaceId, c) as { s: number | null }).s ?? 0,
    ownerPostsDesc: (c, limit) => q(`SELECT COALESCE(sent_seq, seq) AS seq, text FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND ${LOCAL_OWNER} ORDER BY COALESCE(sent_seq, seq) DESC LIMIT ?`).all(workspaceId, c, Math.max(1, limit)) as Array<{ seq: number; text: string }>,
    memberLineAfter(c, seq, among, webOnly) {
      if (among && among.length === 0) return false;
      // A trusted room: its members' lines count as reviewed; an agent line counts unless its taint was only this room's members' lines.
      // #1601 §3.3 [automapal-orcie-be-2]: a plugin's post is outside text, like a connector result: never reviewed by trust.
      const has = cols();
      const agentLine = `sender_role='agent'${has.has("taint_local") ? " AND taint_local=0" : ""}`;
      const agentsOnly = webOnly ? (has.has("via_plugin") ? ` AND ((${agentLine}) OR (via_plugin IS NOT NULL AND via_plugin<>''))` : ` AND ${agentLine}`) : "";
      const only = among ? ` AND seq IN (${among.map(() => "?").join(",")})` : "";
      const orgs = has.has("taint_orgs") ? " AND (taint_orgs IS NULL OR taint_orgs='' OR taint_orgs='[]')" : "";
      return q(`SELECT 1 FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq>? AND tainted=1 AND sender_role<>'owner' AND (sender_org IS NULL OR sender_org='')${orgs}${agentsOnly} ${only} LIMIT 1`).get(workspaceId, c, seq, ...(among ?? [])) !== undefined;
    },
    pluginLineAfter(c, seq, among) {
      if (among && among.length === 0) return false;
      if (!cols().has("via_plugin")) return false;
      const only = among ? ` AND seq IN (${among.map(() => "?").join(",")})` : "";
      return q(`SELECT 1 FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq>? AND via_plugin IS NOT NULL AND via_plugin<>''${only} LIMIT 1`).get(workspaceId, c, seq, ...(among ?? [])) !== undefined;
    },
    peerKeysAfter(c, seq, among) {
      if (among && among.length === 0) return [];
      const only = among ? ` AND seq IN (${among.map(() => "?").join(",")})` : "";
      const has = cols();
      const rows = q(`SELECT sender_org, ${has.has("sender_peer") ? "sender_peer" : "NULL AS sender_peer"}, ${has.has("taint_orgs") ? "taint_orgs" : "NULL AS taint_orgs"} FROM messages_visible
        WHERE workspace_id=? AND conversation_id=? AND seq>? AND tainted=1 AND ((sender_org IS NOT NULL AND sender_org<>'')${has.has("taint_orgs") ? " OR (taint_orgs IS NOT NULL AND taint_orgs NOT IN ('','[]'))" : ""})${only}`)
        .all(workspaceId, c, seq, ...(among ?? [])) as Array<{ sender_org: string | null; sender_peer: string | null; taint_orgs: string | null }>;
      const keys = new Set<string>();
      for (const r of rows) {
        if (r.sender_org) keys.add(r.sender_peer ? r.sender_peer : `label:${r.sender_org}`);
        if (r.taint_orgs) {
          let list: unknown;
          try { list = JSON.parse(r.taint_orgs); } catch { list = undefined; }
          // An unreadable value still taints: it counts as a peer line from an org we can't name.
          if (Array.isArray(list)) { for (const k of list) if (typeof k === "string" && k) keys.add(k); } else keys.add("label:");
        }
      }
      return [...keys].sort();
    },
  };
  setupDone();
  return {
    review,
    kind: (c) => (q("SELECT kind FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, c) as { kind: "owner-dm" | "room" | "agent-pair" } | undefined)?.kind,
    title: (c) => (q("SELECT title FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, c) as { title: string } | undefined)?.title,
    trusted: (c) => q("SELECT 1 FROM trusted_rooms WHERE workspace_id=? AND conversation_id=?").get(workspaceId, c) !== undefined,
    setTrusted(c, on, at) {
      const r = on ? q("INSERT OR IGNORE INTO trusted_rooms (workspace_id, conversation_id, trusted_at) VALUES (?,?,?)").run(workspaceId, c, at.toISOString())
        : q("DELETE FROM trusted_rooms WHERE workspace_id=? AND conversation_id=?").run(workspaceId, c);
      return Number(r.changes) > 0;
    },
    members(c) { // retired agents (spec 02.4) are members of nothing: never woken, never posting
      const dm = q("SELECT id, name FROM agents WHERE workspace_id=? AND dm_id=? AND retired=0").all(workspaceId, c) as Array<{ id: string; name: string }>;
      if (dm.length) return dm;
      const co = q("SELECT a.id, a.name FROM conversations c JOIN agents a ON a.workspace_id=c.workspace_id AND a.id=c.dm_agent WHERE c.workspace_id=? AND c.id=? AND c.kind IN ('owner-dm','member-dm','peerdm') AND a.retired=0").all(workspaceId, c) as Array<{ id: string; name: string }>; // D115, D116: a co-owner's own DM
      if (co.length) return co;
      // An archived room (U2) wakes nobody and takes no agent posts. Member order is join order (sequential reply mode).
      return q(`SELECT a.id, a.name FROM room_members r JOIN agents a ON a.workspace_id=r.workspace_id AND a.id=r.agent_id
        JOIN conversations c ON c.workspace_id=r.workspace_id AND c.id=r.room_id
        WHERE r.workspace_id=? AND r.room_id=? AND a.retired=0 AND c.archived=0 ORDER BY r.rowid`).all(workspaceId, c) as Array<{ id: string; name: string }>;
    },
    ownerFacing(c) {
      const room = q("SELECT owner_facing FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, c) as { owner_facing: string | null } | undefined;
      if (!room) return undefined;
      const members = this.members(c);
      return (members.find((m) => m.id === room.owner_facing) ?? members[0])?.id;
    },
    roomPolicy(c) {
      try {
        return policyOf((q("SELECT policy FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, c) as { policy: string | null } | undefined)?.policy);
      } catch { return {}; } // a database the store hasn't migrated yet: no policy column, so no policy
    },
    replyMode: (c) => ((q("SELECT reply_mode FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, c) as { reply_mode: string } | undefined)?.reply_mode === "sequential" ? "sequential" : "parallel"),
    position: (a, c) => (q("SELECT seq FROM delivery_positions WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, a, c) as { seq: number } | undefined)?.seq ?? 0,
    advance(a, c, seq) {
      q("INSERT INTO delivery_positions (workspace_id, agent_id, conversation_id, seq) VALUES (?,?,?,?) ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET seq=MAX(seq, excluded.seq)").run(workspaceId, a, c, seq);
    },
    claim(a, c, from, to) {
      if (!(to > from)) return false;
      if (Number(q("UPDATE delivery_positions SET seq=? WHERE workspace_id=? AND agent_id=? AND conversation_id=? AND seq=?").run(to, workspaceId, a, c, from).changes) === 1) return true;
      // No row yet means position 0: the first claim inserts it; a second one finds the row and fails above or here.
      return from === 0 && Number(q("INSERT OR IGNORE INTO delivery_positions (workspace_id, agent_id, conversation_id, seq) VALUES (?,?,?,?)").run(workspaceId, a, c, to).changes) === 1;
    },
    unseen(a, c, limit) {
      const pos = this.position(a, c);
      const has = cols();
      const org = has.has("sender_org") ? ", sender_org" : ""; // D120: who a guest's line counts to
      const meta = has.has("meta") ? ", meta" : ""; // #1669: a to-do result's id and state
      const ch = has.has("channel") ? ", channel" : ""; // #1662 §8: a guest line's binding, for the discuss/execute gate
      // #1669 [automapal-orcie-be]: a to-do result (sender `todo:<agent>`) is delivered to its assigner only.
      // byo-agents §9.4 [automapal-orcie-be-4]: so is an external agent's answer line (sender `answer:<agent>`), to its asker.
      return (q(`SELECT conversation_id, seq, sender_id, sender_name, sender_role, text, created_at, tainted, parent_seq${org}${meta}${ch} FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq>? AND sender_id != ? AND (sender_role != 'system' OR sender_id IN ('reminder','wake','help-resume') OR sender_id = 'todo:' || ? OR sender_id = 'answer:' || ?) ORDER BY seq LIMIT ?`)
        .all(workspaceId, c, pos, a, a, a, Math.max(1, limit)) as M[]).map(view);
    },
    unseenTail(a, c, limit) {
      const pos = this.position(a, c);
      const where = "WHERE workspace_id=? AND conversation_id=? AND seq>? AND sender_id != ? AND (sender_role != 'system' OR sender_id IN ('reminder','wake','help-resume') OR sender_id = 'todo:' || ? OR sender_id = 'answer:' || ?)";
      const has = cols();
      const org = has.has("sender_org") ? ", sender_org" : "";
      const meta = has.has("meta") ? ", meta" : "";
      const ch = has.has("channel") ? ", channel" : "";
      const rows = (q(`SELECT conversation_id, seq, sender_id, sender_name, sender_role, text, created_at, tainted, parent_seq${org}${meta}${ch} FROM messages_visible ${where} ORDER BY seq DESC LIMIT ?`)
        .all(workspaceId, c, pos, a, a, a, Math.max(1, limit)) as M[]).map(view).reverse();
      // The unseen rows before the returned ones: their count, whether any is tainted, and how many aren't the owner's clean posts.
      const first = rows[0]?.seq ?? Number.MAX_SAFE_INTEGER;
      const o = q(`SELECT COUNT(*) AS n, COALESCE(MAX(tainted), 0) AS t, COALESCE(SUM(CASE WHEN sender_role='owner' AND tainted=0 THEN 0 ELSE 1 END), 0) AS other FROM messages_visible ${where} AND seq < ?`)
        .get(workspaceId, c, pos, a, a, a, first) as { n: number; t: number; other: number };
      return { messages: rows, older: o.n, olderTainted: o.t === 1, olderAllOwner: o.other === 0 };
    },
    threadSenders(c, root) {
      const r = q("SELECT sender_id, sender_role, text FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq=? AND parent_seq IS NULL").get(workspaceId, c, root) as { sender_id: string; sender_role: string; text: string } | undefined;
      const reps = q("SELECT DISTINCT sender_id FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND parent_seq=? AND sender_role<>'system'").all(workspaceId, c, root) as Array<{ sender_id: string }>;
      return { ...(r ? { root: { senderId: r.sender_id, senderRole: r.sender_role as "owner" | "member" | "agent" | "system" | "guest", text: r.text } } : {}), repliers: reps.map((x) => x.sender_id) };
    },
    trailingAgentRun(c) {
      const rows = q("SELECT sender_role FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND sender_role != 'system' ORDER BY seq DESC LIMIT 100").all(workspaceId, c) as Array<{ sender_role: string }>;
      let n = 0;
      for (const r of rows) { if (r.sender_role !== "agent") break; n++; }
      return n;
    },
    setWake(a, at, conversationId) { q("INSERT INTO wake_requests (workspace_id, agent_id, due_at_ms, conversation_id) VALUES (?,?,?,?) ON CONFLICT (workspace_id, agent_id) DO UPDATE SET due_at_ms=excluded.due_at_ms, conversation_id=excluded.conversation_id").run(workspaceId, a, at, conversationId ?? null); },
    clearWake(a) { q("DELETE FROM wake_requests WHERE workspace_id=? AND agent_id=?").run(workspaceId, a); },
    wakesDue(now) { return (q("SELECT agent_id, due_at_ms, conversation_id FROM wake_requests WHERE workspace_id=? AND due_at_ms<=?").all(workspaceId, now) as Array<{ agent_id: string; due_at_ms: number; conversation_id: string | null }>).map((r) => ({ agentId: r.agent_id, dueAtMs: r.due_at_ms, ...(r.conversation_id ? { conversationId: r.conversation_id } : {}) })); },
    wakeStats(c, agentId, dayStart) {
      const rows = q("SELECT sender_id, sender_role, created_at, tainted FROM messages_visible WHERE workspace_id=? AND conversation_id=? ORDER BY seq DESC LIMIT 200").all(workspaceId, c) as Array<{ sender_id: string; sender_role: string; created_at: string; tainted: number }>;
      let sinceOwner = 0, today = 0, ownerSeen = false, lastAgentTainted = false, agentSeen = false;
      for (const r of rows) {
        if (r.sender_role === "owner") ownerSeen = true;
        if (r.sender_id === "wake") { if (!ownerSeen) sinceOwner++; if (r.created_at >= dayStart) today++; }
        if (!agentSeen && r.sender_id === agentId) { agentSeen = true; lastAgentTainted = r.tainted === 1; }
      }
      return { sinceOwner, today, lastAt: rows[0]?.created_at, lastAgentTainted };
    },
    noticesSinceLastPost(c) {
      const rows = q("SELECT sender_role, text FROM messages_visible WHERE workspace_id=? AND conversation_id=? ORDER BY seq DESC LIMIT 50").all(workspaceId, c) as Array<{ sender_role: string; text: string }>;
      const out: string[] = [];
      for (const r of rows) { if (r.sender_role !== "system") break; out.push(r.text); }
      return out;
    },
    recentWithNotices(c, beforeSeq, limit) {
      const rows = q("SELECT seq, sender_id, sender_role, text FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq<? ORDER BY seq DESC LIMIT ?").all(workspaceId, c, beforeSeq, Math.max(1, limit)) as Array<{ seq: number; sender_id: string; sender_role: string; text: string }>;
      return rows.reverse().map((r) => ({ senderRole: r.sender_role, text: r.text, seq: Number(r.seq), senderId: r.sender_id }));
    },
    recentNotices(c, window) {
      const rows = q("SELECT sender_role, text FROM messages_visible WHERE workspace_id=? AND conversation_id=? ORDER BY seq DESC LIMIT ?").all(workspaceId, c, Math.max(1, window)) as Array<{ sender_role: string; text: string }>;
      return rows.filter((r) => r.sender_role === "system").map((r) => r.text);
    },
    unhandledMember(a, c) {
      const t = (q("SELECT MAX(seq) AS s FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND sender_role='member'").get(workspaceId, c) as { s: number | null }).s;
      if (t === null || t === undefined) return false;
      const o = (q("SELECT MIN(COALESCE(sent_seq, seq)) AS s FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND sender_role='owner' AND tainted=0 AND COALESCE(sent_seq, seq)>?").get(workspaceId, c, t) as { s: number | null }).s;
      return o === null || o === undefined || this.position(a, c) < o;
    },
    messagesAfter(c, after, limit) {
      return (q("SELECT conversation_id, seq, sender_id, sender_name, sender_role, text, created_at, tainted, parent_seq FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq>? ORDER BY seq LIMIT ?")
        .all(workspaceId, c, Math.max(0, after), Math.max(1, limit)) as M[]).map(view);
    },
    recentBefore(c, beforeSeq, limit) {
      const rows = (q("SELECT conversation_id, seq, sender_id, sender_name, sender_role, text, created_at, tainted, parent_seq FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq<? AND sender_role != 'system' ORDER BY seq DESC LIMIT ?")
        .all(workspaceId, c, beforeSeq, Math.max(1, limit)) as M[]).map(view).reverse();
      const total = (q("SELECT COUNT(*) AS n FROM messages_visible WHERE workspace_id=? AND conversation_id=? AND seq<? AND sender_role != 'system'").get(workspaceId, c, beforeSeq) as { n: number }).n;
      return { messages: rows, older: Math.max(0, total - rows.length) };
    },
    close: () => db.close(),
  };
}
