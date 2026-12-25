import { ensureVisibleMessages } from "./sqlite-visible.js";
import { beginSetup } from "./sqlite-setup.js";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { JournalMessage, MemoryStore } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

type Row = { conversation_id: string; title: string; seq: number; sender_name: string; text: string; created_at: string; mine?: number; sender_role?: string; sender_org?: string | null };
const MAX_NOTES = 20_000; // characters kept in the notes document; the oldest lines drop first

/** Words worth matching on. The per-turn block skips short words (noise); an explicit recall query keeps 3-letter ones. */
export const keywords = (text: string, minLength = 4): string[] =>
  [...new Set(text.toLowerCase().match(new RegExp(`[\\p{L}\\p{N}]{${minLength},}`, "gu")) ?? [])].slice(0, 30);

export function openSqliteMemory(dataDir: string, workspaceId: string): MemoryStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS agent_notes (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', updated_at TEXT, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS member_notes (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, person_id TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', updated_at TEXT, PRIMARY KEY (workspace_id, agent_id, person_id));
    CREATE TABLE IF NOT EXISTS agent_cursors (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, looked_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id));
    CREATE TABLE IF NOT EXISTS agent_block_hashes (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      notes_hash TEXT, roster_hash TEXT, rooms_hash TEXT, PRIMARY KEY (workspace_id, agent_id, conversation_id));
  `);
  ensureVisibleMessages(db); // D128
  // D91 point 4 [automapal-orcie-be-3]: the room note block's hash, sent like the roster and rooms blocks (#373).
  if (!(db.prepare("PRAGMA table_info(agent_block_hashes)").all() as { name: string }[]).some((c) => c.name === "note_hash")) db.exec("ALTER TABLE agent_block_hashes ADD COLUMN note_hash TEXT");
  // Counts how many of the (lowercase) keywords a text contains, as a plain substring test: `%` and `_` in a keyword are
  // literal and need no escaping, and Unicode case folds the way JS does (SQLite's own lower() and LIKE fold ASCII only).
  db.function("orcie_hits", { deterministic: true }, (text, wordsJson) => {
    const l = String(text).toLowerCase();
    return (JSON.parse(String(wordsJson)) as string[]).reduce((n, w) => n + (l.includes(w) ? 1 : 0), 0);
  });
  const q = (sql: string) => db.prepare(sql);
  const msg = (r: Row): JournalMessage => ({ conversationId: r.conversation_id, conversationTitle: r.title, seq: r.seq, senderName: r.sender_name, text: r.text, createdAt: r.created_at, ...(r.mine === 1 ? { mine: true } : {}), ...(r.sender_org ? { senderOrg: r.sender_org, senderRole: r.sender_role } : {}) });
  const agentExists = (id: string) => q("SELECT 1 AS x FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, id) !== undefined;
  /** The owner DM of this turn: a co-owner's own DM with this agent when the turn is in it, else the first owner's. */
  const dmOf = (agentId: string, turn?: string): string | undefined => {
    if (turn !== undefined && q("SELECT 1 AS x FROM conversations WHERE workspace_id=? AND id=? AND kind='owner-dm' AND dm_agent=?").get(workspaceId, turn, agentId) !== undefined) return turn;
    return (q("SELECT dm_id FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, agentId) as { dm_id: string } | undefined)?.dm_id;
  };
  /** D116: the member whose own DM with this agent the turn is in, if it is one. */
  const memberOf = (agentId: string, turn?: string): string | undefined => turn === undefined ? undefined
    : (q("SELECT member_person FROM conversations WHERE workspace_id=? AND id=? AND kind='member-dm' AND dm_agent=?").get(workspaceId, turn, agentId) as { member_person: string } | undefined)?.member_person;
  const memberNotes = (agentId: string, person: string) => (q("SELECT notes, updated_at FROM member_notes WHERE workspace_id=? AND agent_id=? AND person_id=?").get(workspaceId, agentId, person) as { notes: string; updated_at: string | null } | undefined);
  const tableExists = (name: string) => q("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
  const conversationIds = (agentId: string, turn?: string): string[] => {
    const dm = dmOf(agentId, turn);
    if (!dm) return [];
    const rooms = q("SELECT room_id FROM room_members WHERE workspace_id=? AND agent_id=?").all(workspaceId, agentId) as Array<{ room_id: string }>;
    // D116: a turn in a member's own DM reads that DM and the rooms, and (option B, the owner's decision) the first owner's DM, but while a co-owner exists no owner's DM. Never another member's DM.
    if (memberOf(agentId, turn) !== undefined) {
      const co = tableExists("people") && q("SELECT 1 AS x FROM people WHERE workspace_id=? AND role='owner' AND id<>'owner' LIMIT 1").get(workspaceId) !== undefined;
      return [turn!, ...(co ? [] : [dm]), ...rooms.map((r) => r.room_id)];
    }
    // D115: with a co-owner in the house, a turn that is not in an owner's own DM (a room, an agent pair) reaches no owner's DM,
    // or either owner could ask the agent in a room what the other said. Without co-owners D93's rule stands unchanged.
    const inOwnerDm = turn === undefined || turn === dm;
    // Whether a co-owner exists, not whether their DM row does: rows are made lazily, and a co-owner who has not listed yet still counts.
    const coOwners = tableExists("people") && q("SELECT 1 AS x FROM people WHERE workspace_id=? AND role='owner' AND id<>'owner' LIMIT 1").get(workspaceId) !== undefined;
    return inOwnerDm || !coOwners ? [dm, ...rooms.map((r) => r.room_id)] : rooms.map((r) => r.room_id);
  };
  // Top-level and thread messages alike. System notices are never journaled (spec 03.2). D93: tainted messages are journaled too; the router taints a turn that pulls one in from a conversation where it isn't reviewed.
  // #223: who sent it from a peer Orcie, so a remote sender is labelled as one (older databases have no sender_org column).
  // Checked on each read until the column is there: the store may add it (and remake the view) after this module opened.
  let hasOrg = false;
  const ORG = () => (hasOrg ||= (db.prepare("PRAGMA table_info(messages_visible)").all() as { name: string }[]).some((c) => c.name === "sender_org")) ? "m.sender_role, m.sender_org" : "m.sender_role, NULL AS sender_org";
  const SELECT = () => `SELECT m.conversation_id, c.title, m.seq, m.sender_name, m.text, m.created_at, ${ORG()} FROM messages_visible m
    JOIN conversations c ON c.workspace_id=m.workspace_id AND c.id=m.conversation_id`;
  /** #505: the active mirrors of other Orcies' rooms this agent was added to (net_mirror_agents), oldest first, with the host's org. Read-only: never part of conversationIds, so send, recall and search do not reach them. */
  const mirrorsOf = (agentId: string, turn?: string): Array<{ id: string; title: string; org: string }> => {
    if (!dmOf(agentId, turn) || !tableExists("net_mirrors") || !tableExists("net_mirror_agents")) return [];
    return (q(`SELECT c.id, c.title, n.host_org FROM net_mirrors n JOIN net_mirror_agents a ON a.workspace_id=n.workspace_id AND a.conversation_id=n.conversation_id
      JOIN conversations c ON c.workspace_id=n.workspace_id AND c.id=n.conversation_id
      WHERE n.workspace_id=? AND n.state='active' AND c.kind='room' AND c.archived=0 AND a.agent_id=? ORDER BY c.rowid`).all(workspaceId, agentId) as Array<{ id: string; title: string; host_org: string }>)
      .map((r) => ({ id: r.id, title: r.title, org: r.host_org }));
  };
  const inList = (ids: string[]) => ids.map(() => "?").join(",");

  setupDone();
  return {
    conversationIds,
    rooms(agentId, turn) {
      const ids = conversationIds(agentId, turn);
      const mirrors = mirrorsOf(agentId, turn).map((m) => ({ id: m.id, title: m.title, sharedFrom: m.org, agents: [] as string[] }));
      if (!ids.length) return mirrors;
      const rows = q(`SELECT c.id, c.title, c.purpose FROM conversations c WHERE c.workspace_id=? AND c.kind='room' AND c.archived=0 AND c.id IN (${inList(ids)}) ORDER BY c.rowid`).all(workspaceId, ...ids) as Array<{ id: string; title: string; purpose: string | null }>;
      const who = q("SELECT a.name FROM room_members m JOIN agents a ON a.workspace_id=m.workspace_id AND a.id=m.agent_id WHERE m.workspace_id=? AND m.room_id=? AND a.retired=0 ORDER BY a.name");
      const own = rows.map((r) => ({ id: r.id, title: r.title, ...(r.purpose ? { purpose: r.purpose } : {}), agents: (who.all(workspaceId, r.id) as Array<{ name: string }>).map((a) => a.name) }));
      const name = q("SELECT name FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, agentId) as { name: string } | undefined;
      return [...own, ...mirrors.map((m) => ({ ...m, agents: name ? [name.name] : [] }))];
    },
    chats(agentId, turn) {
      const ids = conversationIds(agentId, turn);
      if (!ids.length) return [];
      const rows = q(`SELECT c.id, a.name FROM conversations c
        JOIN room_members m ON m.workspace_id=c.workspace_id AND m.room_id=c.id AND m.agent_id<>?
        JOIN agents a ON a.workspace_id=m.workspace_id AND a.id=m.agent_id AND a.retired=0
        WHERE c.workspace_id=? AND c.kind='agent-pair' AND c.id IN (${inList(ids)}) ORDER BY c.rowid`).all(agentId, workspaceId, ...ids) as Array<{ id: string; name: string }>;
      return rows.map((r) => ({ id: r.id, with: r.name }));
    },
    dmOf,
    notes(agentId, turn) {
      const home = (q("SELECT notes FROM agent_notes WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { notes: string } | undefined)?.notes ?? "";
      const who = memberOf(agentId, turn);
      const mine = who !== undefined ? memberNotes(agentId, who)?.notes ?? "" : "";
      return mine ? `${home}${home ? "\n" : ""}${mine}` : home;
    },
    notesUpdatedAt(agentId, turn) {
      const home = (q("SELECT updated_at FROM agent_notes WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { updated_at: string | null } | undefined)?.updated_at ?? undefined;
      const who = memberOf(agentId, turn);
      const mine = who !== undefined ? memberNotes(agentId, who)?.updated_at ?? undefined : undefined;
      return mine !== undefined && mine > (home ?? "") ? mine : home;
    },
    remember(agentId, text, at, turn) {
      const t = text.trim().replace(/\s+/g, " ");
      if (!t || !agentExists(agentId)) return false;
      const who = memberOf(agentId, turn); // D116: a member's DM turn writes that member's own notes and never the home notes
      const current = who !== undefined ? memberNotes(agentId, who)?.notes ?? "" : (q("SELECT notes FROM agent_notes WHERE workspace_id=? AND agent_id=?").get(workspaceId, agentId) as { notes: string } | undefined)?.notes ?? "";
      let next = `${current}${current ? "\n" : ""}- (${at.toISOString().slice(0, 10)}) ${t.slice(0, 2000)}`;
      if (next.length > MAX_NOTES) next = next.slice(next.indexOf("\n", next.length - MAX_NOTES) + 1);
      if (who !== undefined) q("INSERT INTO member_notes (workspace_id, agent_id, person_id, notes, updated_at) VALUES (?,?,?,?,?) ON CONFLICT (workspace_id, agent_id, person_id) DO UPDATE SET notes=excluded.notes, updated_at=excluded.updated_at").run(workspaceId, agentId, who, next, at.toISOString());
      else q("INSERT INTO agent_notes (workspace_id, agent_id, notes, updated_at) VALUES (?,?,?,?) ON CONFLICT (workspace_id, agent_id) DO UPDATE SET notes=excluded.notes, updated_at=excluded.updated_at").run(workspaceId, agentId, next, at.toISOString());
      return true;
    },
    recall(agentId, query, limit, turn) {
      const words = keywords(query, 3);
      const ids = conversationIds(agentId, turn);
      if (words.length === 0 || ids.length === 0) return { notes: [], messages: [] };
      const hits = (s: string) => { const l = s.toLowerCase(); return words.filter((w) => l.includes(w)).length; };
      const notes = this.notes(agentId, turn).split("\n").map((l) => ({ l, n: hits(l) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, limit).map((x) => x.l);
      // The whole history, matched and ranked in SQL: most keywords first, then newest. Ties on time fall back to the newest row.
      const rows = q(`SELECT * FROM (
        SELECT m.conversation_id, c.title, m.seq, m.sender_name, m.text, m.created_at, ${ORG()}, orcie_hits(m.text, ?) AS hits FROM messages_visible m
        JOIN conversations c ON c.workspace_id=m.workspace_id AND c.id=m.conversation_id
        WHERE m.workspace_id=? AND m.sender_role != 'system' AND m.conversation_id IN (${inList(ids)}))
        WHERE hits > 0 ORDER BY hits DESC, created_at DESC, conversation_id, seq DESC LIMIT ?`).all(JSON.stringify(words), workspaceId, ...ids, Math.max(0, Math.floor(limit))) as Row[];
      const messages = rows.map(msg);
      return { notes, messages };
    },
    readRoom(agentId, conversationId, limit, before, turn) {
      if (!conversationIds(agentId, turn).includes(conversationId) && !mirrorsOf(agentId, turn).some((m) => m.id === conversationId)) return undefined;
      const n = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = (before !== undefined
        ? q(`${SELECT()} WHERE m.workspace_id=? AND m.conversation_id=? AND m.sender_role != 'system' AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`).all(workspaceId, conversationId, Math.floor(before), n)
        : q(`${SELECT()} WHERE m.workspace_id=? AND m.conversation_id=? AND m.sender_role != 'system' ORDER BY m.seq DESC LIMIT ?`).all(workspaceId, conversationId, n)) as Row[];
      return rows.reverse().map(msg);
    },
    others(agentId, exceptConversationId, limit) {
      const ids = conversationIds(agentId, exceptConversationId).filter((c) => c !== exceptConversationId);
      if (ids.length === 0) return [];
      // `mine`: the agent's own messages, for the ranking (the legacy memory.ts boosted them).
      return (q(`SELECT m.conversation_id, c.title, m.seq, m.sender_name, m.text, m.created_at, ${ORG()}, (m.sender_id = ? AND m.sender_role = 'agent') AS mine FROM messages_visible m
        JOIN conversations c ON c.workspace_id=m.workspace_id AND c.id=m.conversation_id
        WHERE m.workspace_id=? AND m.sender_role != 'system' AND m.conversation_id IN (${inList(ids)}) ORDER BY m.created_at DESC LIMIT ?`).all(agentId, workspaceId, ...ids, limit) as Row[]).map(msg);
    },
    lastLookedAt: (agentId, conversationId) => (q("SELECT looked_at FROM agent_cursors WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, agentId, conversationId) as { looked_at: string } | undefined)?.looked_at,
    touch(agentId, conversationId, at) {
      q("INSERT INTO agent_cursors (workspace_id, agent_id, conversation_id, looked_at) VALUES (?,?,?,?) ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET looked_at=excluded.looked_at").run(workspaceId, agentId, conversationId, at.toISOString());
    },
    blockHashes(agentId, conversationId) {
      const r = q("SELECT notes_hash, roster_hash, rooms_hash, note_hash FROM agent_block_hashes WHERE workspace_id=? AND agent_id=? AND conversation_id=?")
        .get(workspaceId, agentId, conversationId) as { notes_hash: string | null; roster_hash: string | null; rooms_hash: string | null; note_hash: string | null } | undefined;
      if (!r) return {};
      return { ...(r.notes_hash !== null ? { notes: r.notes_hash } : {}), ...(r.roster_hash !== null ? { roster: r.roster_hash } : {}), ...(r.rooms_hash !== null ? { rooms: r.rooms_hash } : {}), ...(r.note_hash !== null ? { note: r.note_hash } : {}) };
    },
    saveBlockHashes(agentId, conversationId, h) {
      if (h.notes === undefined && h.roster === undefined && h.rooms === undefined && h.note === undefined) return;
      q(`INSERT INTO agent_block_hashes (workspace_id, agent_id, conversation_id, notes_hash, roster_hash, rooms_hash, note_hash) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET
          notes_hash=COALESCE(excluded.notes_hash, agent_block_hashes.notes_hash),
          roster_hash=COALESCE(excluded.roster_hash, agent_block_hashes.roster_hash),
          rooms_hash=COALESCE(excluded.rooms_hash, agent_block_hashes.rooms_hash),
          note_hash=COALESCE(excluded.note_hash, agent_block_hashes.note_hash)`)
        .run(workspaceId, agentId, conversationId, h.notes ?? null, h.roster ?? null, h.rooms ?? null, h.note ?? null);
    },
    close: () => db.close(),
  };
}
