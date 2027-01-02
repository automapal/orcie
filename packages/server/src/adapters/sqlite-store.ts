import { createHash, randomBytes } from "node:crypto";
import { beginSetup } from "./sqlite-setup.js";
import { createRequire } from "node:module";
import type { DatabaseSync as Db } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ensureVisibleMessages } from "./sqlite-visible.js";
import { todoMetaOf } from "./sqlite-todos.js";
import { SEARCH_LIMITS, cleanNoticeParams, isNoticeReason, fileUrl, previewOf, type MessageDelivery, type DeliveryFailure, type DeliveryState, type SearchHit, type ConversationView, type ProviderAccount, type MessageView, type AttachmentState, type NoticeCode, type NoticeParams, type ThreadSummary, type MessageStep } from "@orcie/contract";
import type { AgentRow, AppendResult, Clock, NewMessage, Store } from "../ports.js";
import { policyOf } from "../domain/room-policy.js";

/** #183: a notice's params as stored (a JSON object of plain words and numbers), and back; anything else is dropped. */
const jsonParams = (p: unknown): string | null => { const c = cleanNoticeParams(p); return c ? JSON.stringify(c) : null; };
const noticeParamsOf = (raw: string | null | undefined): { noticeParams?: NoticeParams } => {
  if (!raw) return {};
  try { const c = cleanNoticeParams(JSON.parse(raw)); return c ? { noticeParams: c } : {}; } catch { return {}; }
};

/** conversation-router EXTERNAL_PROVIDER: an external agent has no container, so no web or browser of its own. */
const EXTERNAL = "external";
const HOST = "host"; // HOST_PROVIDER (host-provider.ts); a host agent runs in the owner's tmux, not a container

// Loaded through require so test runners that do not know the node:sqlite builtin still work.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");


type MsgRow = {
  conversation_id: string; seq: number; sender_id: string; sender_name: string; sender_role: string;
  text: string; created_at: string; parent_seq: number | null; client_message_id: string | null; tainted?: number; notice_code?: string | null; notice_agent_id?: string | null; notice_reason?: string | null; notice_params?: string | null; sender_org?: string | null; delivery?: string | null; delivery_failure?: string | null; via_plugin?: string | null; via_plugin_name?: string | null; steps?: string | null; meta?: string | null; channel?: string | null; channel_reply?: string | null;
};

/** A stored channel column (#1662 §6); a bad value shows none. */
function channelOf(json: string): Pick<MessageView, "channel"> {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    if (typeof v.bindingId !== "string") return {};
    return { channel: { bindingId: v.bindingId, ...(typeof v.groupLabel === "string" ? { groupLabel: v.groupLabel } : {}),
      ...(typeof v.entryLabel === "string" ? { entryLabel: v.entryLabel } : {}), ...(v.removed === true ? { removed: true } : {}) } };
  } catch { return {}; }
}

/** #1662 §7 [automapal-orcie-be]: a stored channel_reply column on an agent line; a bad value shows none. */
function channelReplyOf(json: string): Pick<MessageView, "channelReply"> {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    if (v.state !== "failed" && v.state !== "limited") return {};
    return { channelReply: { state: v.state, ...(typeof v.groupLabel === "string" ? { groupLabel: v.groupLabel } : {}) } };
  } catch { return {}; }
}

/** A stored steps column; a bad value shows no steps rather than failing the read. */
function stepsOf(json: string): MessageStep[] {
  try { const v = JSON.parse(json) as unknown; return Array.isArray(v) ? v as MessageStep[] : []; } catch { return []; }
}

/** A plain-text window of at most SEARCH_LIMITS.snippetMax characters around the first matching word, and [start, end) offsets of
 *  every matching word in it. The text is cut from the stored message and never turned into markup; the client shows it as text. */
function snippetOf(text: string, words: readonly string[]): { snippet: string; marks: Array<[number, number]> } {
  const lower = text.toLowerCase();
  const wordRe = /[\p{L}\p{N}_]+/gu;
  const hits: Array<[number, number]> = [];
  for (let m = wordRe.exec(lower); m; m = wordRe.exec(lower)) {
    const w = m[0], at = m.index;
    words.forEach((q, i) => {
      const lq = q.toLowerCase();
      if (i === words.length - 1 ? w.startsWith(lq) : w === lq) hits.push([at, at + lq.length]);
    });
  }
  const max = SEARCH_LIMITS.snippetMax;
  const first = hits.length > 0 ? hits[0]![0] : 0;
  const start = Math.max(0, Math.min(first - 60, text.length - max));
  const snippet = text.slice(start, start + max);
  const marks = hits.map(([a, b]) => [a - start, b - start] as [number, number]).filter(([a, b]) => a >= 0 && b <= snippet.length);
  return { snippet, marks };
}

/** `seedEcho: false` (a real-provider setup, D33): no echo test agent; one left from an earlier fake setup is removed. */
export function openSqliteStore(dataDir: string, clock: Clock, workspaceId: string, opts: { seedEcho?: boolean } = {}): Store {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db: Db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS conversations (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, read_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS messages (
      workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL,
      sender_id TEXT NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, text TEXT NOT NULL,
      created_at TEXT NOT NULL, parent_seq INTEGER, client_message_id TEXT, tainted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, conversation_id, seq));
    CREATE TABLE IF NOT EXISTS files (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, name TEXT NOT NULL, content_type TEXT NOT NULL,
      size INTEGER NOT NULL, created_at TEXT NOT NULL, message_seq INTEGER, PRIMARY KEY (workspace_id, id));
    CREATE INDEX IF NOT EXISTS files_message ON files (workspace_id, conversation_id, message_seq);
    CREATE UNIQUE INDEX IF NOT EXISTS messages_dedupe ON messages (workspace_id, conversation_id, sender_id, client_message_id)
      WHERE client_message_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS agents (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL, dm_id TEXT NOT NULL,
      PRIMARY KEY (workspace_id, id));
    CREATE TABLE IF NOT EXISTS room_members (
      workspace_id TEXT NOT NULL, room_id TEXT NOT NULL, agent_id TEXT NOT NULL,
      PRIMARY KEY (workspace_id, room_id, agent_id));
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, json TEXT NOT NULL);
  `);
  // Databases made before the taint flag existed get the column; rows already stored count as untainted (no member input existed).
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "tainted")) db.exec("ALTER TABLE messages ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0");
  // #484: a file fetched from another Orcie's room post is a row before its bytes arrive: `state` is fetching, unavailable or failed until
  // they are stored (null = ready, every file before this), `remote_id` the host's handle for it. Anything still fetching at start-up is failed.
  for (const col of ["state", "remote_id"]) if (!(db.prepare("PRAGMA table_info(files)").all() as Array<{ name: string }>).some((c) => c.name === col)) db.exec(`ALTER TABLE files ADD COLUMN ${col} TEXT`);
  db.exec("UPDATE files SET state='failed' WHERE state='fetching'");
  // P0: platform notices carry a code (MessageView.noticeCode); older rows have none.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "notice_code")) db.exec("ALTER TABLE messages ADD COLUMN notice_code TEXT");
  // Commander item 3b: the agent a notice is about (owner views only). Older rows have none.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "notice_agent_id")) db.exec("ALTER TABLE messages ADD COLUMN notice_agent_id TEXT");
  // #183: which sentence a notice is, and its words (JSON object), for translation. Older rows have neither.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "notice_reason")) db.exec("ALTER TABLE messages ADD COLUMN notice_reason TEXT");
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "notice_params")) db.exec("ALTER TABLE messages ADD COLUMN notice_params TEXT");
  // C4: another Orcie's label on a message that came over a pairing (stamped from the pairing record by the server, never a client).
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "sender_org")) db.exec("ALTER TABLE messages ADD COLUMN sender_org TEXT");
  // D91 clear rule: the pairing a peer line came over, and the peer ids that tainted an agent's line (JSON array). Older rows have neither.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "sender_peer")) db.exec("ALTER TABLE messages ADD COLUMN sender_peer TEXT");
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "taint_orgs")) db.exec("ALTER TABLE messages ADD COLUMN taint_orgs TEXT");
  // Trust (request #87): an agent line whose taint came only from this room's own member lines. Older rows are 0 (fail safe).
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "taint_local")) db.exec("ALTER TABLE messages ADD COLUMN taint_local INTEGER NOT NULL DEFAULT 0");
  // #1601 §3.3: the plugin a member post came through (messages.post), and its name for the "via" mark. Older rows have neither.
  for (const col of ["via_plugin", "via_plugin_name"]) if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === col)) db.exec(`ALTER TABLE messages ADD COLUMN ${col} TEXT`);
  // byo-agents §9.3: an external reply's progress steps, as JSON. Older rows have none.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "steps")) db.exec("ALTER TABLE messages ADD COLUMN steps TEXT");
  // #1669 [automapal-orcie-be]: a to-do result's {todoId, state} (JSON), system messages only. Older rows have none.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "meta")) db.exec("ALTER TABLE messages ADD COLUMN meta TEXT");
  // #1662 §6 [automapal-orcie-be-2]: a guest line's binding {bindingId, groupLabel?, entryLabel?, removed?} (JSON). Older rows have none.
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "channel")) db.exec("ALTER TABLE messages ADD COLUMN channel TEXT");
  if (!(db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some((c) => c.name === "channel_reply")) db.exec("ALTER TABLE messages ADD COLUMN channel_reply TEXT");
  // D128: delivery columns and the view agents read through (sqlite-visible.ts); made again here, after every column above exists.
  ensureVisibleMessages(db);
  // Databases made before roles and resource limits existed: every agent is a worker with the default 1 CPU and 2 GB.
  const agentCols = (db.prepare("PRAGMA table_info(agents)").all() as Array<{ name: string }>).map((c) => c.name);
  // #474: provider accounts. Each provider's existing login is the account 'default' (named 'Default'); every agent points at it.
  db.exec("CREATE TABLE IF NOT EXISTS provider_accounts (workspace_id TEXT NOT NULL, provider_id TEXT NOT NULL, id TEXT NOT NULL, label TEXT NOT NULL, kind TEXT NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (workspace_id, provider_id, id))");
  // #558: a local endpoint's own facts, by account. The key is not here (credentials); the address is.
  db.exec("CREATE TABLE IF NOT EXISTS local_endpoints (workspace_id TEXT NOT NULL, account_id TEXT NOT NULL, base_url TEXT NOT NULL, has_key INTEGER NOT NULL, models TEXT NOT NULL, tools_ok TEXT NOT NULL, last_check TEXT NOT NULL, PRIMARY KEY (workspace_id, account_id))");
  if (!agentCols.includes("provider_account_id")) db.exec("ALTER TABLE agents ADD COLUMN provider_account_id TEXT NOT NULL DEFAULT 'default'");
  if (!agentCols.includes("role")) db.exec("ALTER TABLE agents ADD COLUMN role TEXT NOT NULL DEFAULT 'worker'");
  if (!agentCols.includes("cpus")) db.exec("ALTER TABLE agents ADD COLUMN cpus REAL NOT NULL DEFAULT 1");
  if (!agentCols.includes("memory_mb")) db.exec("ALTER TABLE agents ADD COLUMN memory_mb INTEGER NOT NULL DEFAULT 2048");
  if (!agentCols.includes("disk_gb")) db.exec("ALTER TABLE agents ADD COLUMN disk_gb INTEGER"); // the disk limit; NULL = default
  // When an agent was created, for the hourly hiring cap (spec 02.3). Older rows have none and never count as recent.
  if (!agentCols.includes("created_at")) db.exec("ALTER TABLE agents ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
  // Retired agents keep their rows and history but take part in nothing (spec 02.4).
  if (!agentCols.includes("retired")) db.exec("ALTER TABLE agents ADD COLUMN retired INTEGER NOT NULL DEFAULT 0");
  // Profiles (spec 02.3): plain text, "" when unset.
  for (const c of ["profile_role", "profile_description", "profile_instructions", "profile_skills", "profile_memory", "org_team", "org_manager", "org_responsibilities", "org_manager_person", "profile_by", "hired_by"]) if (!agentCols.includes(c)) db.exec(`ALTER TABLE agents ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  // Web access (agent-browser B1): off for every agent until the owner turns it on (fail closed, spec 00.4.3). A new column, so a
  // data folder that ran the short-lived on-by-default build (its profile_web column) starts with web off for everyone too.
  if (!agentCols.includes("web_on")) db.exec("ALTER TABLE agents ADD COLUMN web_on INTEGER NOT NULL DEFAULT 0");
  // The agent's own browser (agent-browser B2): off until the owner turns it on.
  if (!agentCols.includes("browser_on")) db.exec("ALTER TABLE agents ADD COLUMN browser_on INTEGER NOT NULL DEFAULT 0");
  if (!agentCols.includes("shared_rooms_off")) db.exec("ALTER TABLE agents ADD COLUMN shared_rooms_off INTEGER NOT NULL DEFAULT 0"); // D119
  // byo-agents §9.6 [automapal-orcie-be-2]: a bring-your-own agent is opted out of network rooms until its owner opts it in (D119's
  // switch). One-time, when `byo_rooms_default` is added: each external agent made before gets the switch on. Rooms it is already in
  // are left alone; the next add or share checks the switch.
  if (!agentCols.includes("byo_rooms_default")) {
    db.exec("ALTER TABLE agents ADD COLUMN byo_rooms_default INTEGER NOT NULL DEFAULT 1");
    db.prepare("UPDATE agents SET shared_rooms_off=1 WHERE workspace_id=? AND provider_id=?").run(workspaceId, EXTERNAL);
  }
  // §9.6: what the agent's own owner allows it to do on a turn asked from a network room. No row is "discuss" (no tools).
  db.exec("CREATE TABLE IF NOT EXISTS external_grants (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, grant_kind TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id))");
  if (!agentCols.includes("sudo_on")) db.exec("ALTER TABLE agents ADD COLUMN sudo_on INTEGER NOT NULL DEFAULT 0"); // D71: off for every agent
  // D152 (owner #446): sudo is on by default for every container agent. One-time migration, run when `sudo_default` is added: each
  // agent gets sudo unless it is HR, a host or external agent, or the owner's last recorded switch (audit `agent.sudo`, "x -> false")
  // was off. The container is recreated with the new label by the agent's next ensure, i.e. at its next turn, never mid-turn.
  if (!agentCols.includes("sudo_default")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("ALTER TABLE agents ADD COLUMN sudo_default INTEGER NOT NULL DEFAULT 1");
      const off = new Set<string>();
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit'").get()) {
        const last = new Map<string, boolean>();
        for (const r of db.prepare("SELECT agent_id, detail FROM audit WHERE workspace_id=? AND kind='agent.sudo' AND agent_id IS NOT NULL ORDER BY id").all(workspaceId) as Array<{ agent_id: string; detail: string }>) last.set(r.agent_id, /-> true$/.test(r.detail));
        for (const [id, on] of last) if (!on) off.add(id);
      }
      for (const r of db.prepare("SELECT id FROM agents WHERE workspace_id=? AND retired=0 AND role<>'hr' AND provider_id NOT IN (?,?) AND sudo_on=0").all(workspaceId, EXTERNAL, HOST) as Array<{ id: string }>) {
        if (!off.has(r.id)) db.prepare("UPDATE agents SET sudo_on=1 WHERE workspace_id=? AND id=?").run(workspaceId, r.id);
      }
      db.exec("COMMIT");
    } catch (e) { try { db.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
  }
  // D62 (owner, 2026-12-05): web and the browser are on by default for every container agent, existing ones included, HR too.
  // `browser_set_by` is 'owner' once the owner has set either switch, NULL while it was never set, so the switch-on below can
  // tell an owner's explicit off from the old default. Run once, when the column is added: before it, the only record of an
  // owner's choice is the audit (`agent.profile_changed` with `web=`/`browser=`, written only by the owner's PATCH), so an agent
  // whose last recorded switch was an off keeps it; every other container agent gets both on. External agents have no container.
  if (!agentCols.includes("browser_set_by")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("ALTER TABLE agents ADD COLUMN browser_set_by TEXT");
      const last = new Map<string, { web?: boolean; browser?: boolean }>();
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit'").get()) {
        for (const r of db.prepare("SELECT agent_id, detail FROM audit WHERE workspace_id=? AND kind='agent.profile_changed' AND agent_id IS NOT NULL ORDER BY id").all(workspaceId) as Array<{ agent_id: string; detail: string }>) {
          const web = /(?:^|[\s,:])web=(true|false)(?=,|$)/.exec(r.detail), browser = /(?:^|[\s,:])browser=(true|false)(?=,|$)/.exec(r.detail);
          if (!web && !browser) continue;
          const v = last.get(r.agent_id) ?? {};
          if (web) v.web = web[1] === "true";
          if (browser) v.browser = browser[1] === "true";
          last.set(r.agent_id, v);
        }
      }
      for (const [id, v] of last) {
        db.prepare("UPDATE agents SET browser_set_by='owner' WHERE workspace_id=? AND id=?").run(workspaceId, id);
        if (v.web === false || v.browser === false) continue; // the owner's off stays as stored
        db.prepare("UPDATE agents SET web_on=1, browser_on=1 WHERE workspace_id=? AND id=? AND provider_id<>?").run(workspaceId, id, EXTERNAL);
      }
      // Switched on by this migration, not by the owner: 'd62-pending' until the server has told the owner (d62Switched).
      db.prepare("UPDATE agents SET web_on=1, browser_on=1, browser_set_by='d62-pending' WHERE workspace_id=? AND browser_set_by IS NULL AND provider_id<>? AND retired=0").run(workspaceId, EXTERNAL);
      db.exec("COMMIT");
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
      throw e;
    }
  }
  // Message search (U9): an FTS5 index of every message text, kept in step by a trigger in the very transaction that writes the
  // message, and filled once from the messages that already exist. Messages are never edited or deleted.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, workspace_id UNINDEXED, conversation_id UNINDEXED, seq UNINDEXED, tokenize='unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts (rowid, text, workspace_id, conversation_id, seq) VALUES (new.rowid, new.text, new.workspace_id, new.conversation_id, new.seq);
    END;`);
  if ((db.prepare("SELECT COUNT(*) AS n FROM messages_fts").get() as { n: number }).n === 0) {
    db.exec("INSERT INTO messages_fts (rowid, text, workspace_id, conversation_id, seq) SELECT rowid, text, workspace_id, conversation_id, seq FROM messages");
  }
  // Rooms made before U2 answer in parallel and are not archived.
  const convCols = (db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!convCols.includes("reply_mode")) db.exec("ALTER TABLE conversations ADD COLUMN reply_mode TEXT NOT NULL DEFAULT 'parallel'");
  if (!convCols.includes("owner_facing")) db.exec("ALTER TABLE conversations ADD COLUMN owner_facing TEXT"); // D106
  if (!convCols.includes("owner_person")) db.exec("ALTER TABLE conversations ADD COLUMN owner_person TEXT"); // D115: a co-owner's own DM
  if (!convCols.includes("member_person")) db.exec("ALTER TABLE conversations ADD COLUMN member_person TEXT"); // D116: a member's own DM with a granted agent
  if (!convCols.includes("peer_id")) db.exec("ALTER TABLE conversations ADD COLUMN peer_id TEXT"); // C3: a pairing's DM with one of our shared agents
  if (!convCols.includes("relaxed")) db.exec("ALTER TABLE conversations ADD COLUMN relaxed TEXT NOT NULL DEFAULT 'default'"); // D108
  if (!convCols.includes("dm_agent")) db.exec("ALTER TABLE conversations ADD COLUMN dm_agent TEXT");
  if (!convCols.includes("purpose")) db.exec("ALTER TABLE conversations ADD COLUMN purpose TEXT NOT NULL DEFAULT ''"); // D106 room purpose line
  // D91 point 4 [automapal-orcie-be-3]: the room note, local to this Orcie (never in a C4 frame).
  if (!convCols.includes("policy")) db.exec("ALTER TABLE conversations ADD COLUMN policy TEXT"); // byo-agents §9.5 [automapal-orcie-be-4]: RoomPolicy JSON, NULL = {}
  if (!convCols.includes("note")) db.exec("ALTER TABLE conversations ADD COLUMN note TEXT NOT NULL DEFAULT ''");
  if (!convCols.includes("note_updated_at")) db.exec("ALTER TABLE conversations ADD COLUMN note_updated_at TEXT");
  if (!convCols.includes("archived")) db.exec("ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
  // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): who made the room, a room admin until an owner removes them; '' once removed.
  if (!convCols.includes("created_by")) db.exec("ALTER TABLE conversations ADD COLUMN created_by TEXT NOT NULL DEFAULT 'owner'");
  const seed = db.prepare("INSERT OR IGNORE INTO conversations (workspace_id, id, kind, title) VALUES (?, ?, ?, ?)");
  seed.run(workspaceId, "general", "room", "General");
  if (opts.seedEcho ?? true) {
    seed.run(workspaceId, "dm-echo", "owner-dm", "echo");
    db.prepare("INSERT OR IGNORE INTO agents (workspace_id, id, name, provider_id, model, dm_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(workspaceId, "echo", "echo", "fake", "fake", "dm-echo", clock.now().toISOString());
    db.prepare("UPDATE agents SET retired=0 WHERE workspace_id=? AND id='echo' AND provider_id='fake'").run(workspaceId); // back in fake mode
  } else {
    // A data folder first set up in fake mode keeps the echo agent's history (spec 02.4: nothing is deleted without the owner).
    // The agent is retired: no longer a member anywhere, so it is never woken, starts no turn and gets no container.
    db.prepare("UPDATE agents SET retired=1 WHERE workspace_id=? AND id='echo' AND provider_id='fake'").run(workspaceId);
  }

  const listeners = new Set<(id: number, json: string) => void>();
  const view = (r: MsgRow, extra?: { replyCount: number; lastReplyAt: string | null }): MessageView => ({
    conversationId: r.conversation_id, seq: r.seq, senderId: r.sender_id, senderName: r.sender_name,
    senderRole: r.sender_role as MessageView["senderRole"], text: r.text, createdAt: r.created_at,
    attachments: (q("SELECT id, name, content_type, size, state FROM files WHERE workspace_id=? AND conversation_id=? AND message_seq=? ORDER BY rowid")
      .all(workspaceId, r.conversation_id, r.seq) as Array<{ id: string; name: string; content_type: string; size: number; state: string | null }>)
      .map((f) => ({ url: f.state ? "" : fileUrl(f.id), contentType: f.content_type, name: f.name, size: Number(f.size), ...(f.state ? { id: f.id, state: f.state as AttachmentState } : {}) })),
    ...(r.parent_seq !== null ? { parentSeq: r.parent_seq } : {}),
    ...(r.client_message_id !== null ? { clientMessageId: r.client_message_id } : {}),
    ...(r.tainted ? { tainted: true } : {}), // owner views only: the HTTP layer and the stream filter drop it for anyone else
    ...(r.notice_code && r.sender_role === "system" ? { noticeCode: r.notice_code as NoticeCode } : {}),
    ...(r.notice_code && r.notice_agent_id && r.sender_role === "system" ? { noticeAgentId: r.notice_agent_id } : {}),
    ...(r.sender_role === "system" && isNoticeReason(r.notice_reason) ? { noticeReason: r.notice_reason, ...noticeParamsOf(r.notice_params) } : {}),
    ...(r.sender_org ? { senderOrg: r.sender_org } : {}),
    ...(r.sender_role === "system" ? todoMetaOf(r.meta) : {}),
    ...(r.via_plugin ? { viaPlugin: r.via_plugin, ...(r.via_plugin_name ? { viaPluginName: r.via_plugin_name } : {}) } : {}),
    ...(r.steps ? { steps: stepsOf(r.steps) } : {}),
    ...(r.channel && r.sender_role === "guest" ? channelOf(r.channel) : {}),
    ...(r.channel_reply && r.sender_role === "agent" ? channelReplyOf(r.channel_reply) : {}),
    ...(r.delivery ? { delivery: r.delivery as MessageDelivery } : {}),
    ...(r.delivery && r.delivery_failure ? { deliveryFailure: r.delivery_failure as DeliveryFailure } : {}),
    ...(extra && r.parent_seq === null ? extra : {}),
  });
  const q = (sql: string) => db.prepare(sql);
  const counts = (cid: string, seq: number) => {
    const r = q("SELECT COUNT(*) AS n, MAX(created_at) AS last FROM messages WHERE workspace_id=? AND conversation_id=? AND parent_seq=?")
      .get(workspaceId, cid, seq) as { n: number; last: string | null };
    return { replyCount: r.n, lastReplyAt: r.last };
  };
  const roomPurpose = (id: string): { purpose?: string } => {
    const p = (q("SELECT purpose FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, id) as { purpose: string } | undefined)?.purpose ?? "";
    return p ? { purpose: p } : {};
  };
  const convView = (c: { id: string; kind: string; title: string; read_seq: number; reply_mode: string; archived: number }): ConversationView => {
    const last = q("SELECT seq, created_at, text FROM messages WHERE workspace_id=? AND conversation_id=? AND parent_seq IS NULL ORDER BY seq DESC LIMIT 1")
      .get(workspaceId, c.id) as { seq: number; created_at: string; text: string } | undefined;
    const dm = q("SELECT id FROM agents WHERE workspace_id=? AND dm_id=? ORDER BY id").all(workspaceId, c.id) as Array<{ id: string }>;
    const memberIds = (dm.length ? dm : q("SELECT agent_id AS id FROM room_members WHERE workspace_id=? AND room_id=? ORDER BY rowid").all(workspaceId, c.id) as Array<{ id: string }>).map((r) => r.id);
    const unread = q(
      "SELECT COUNT(*) AS n FROM messages WHERE workspace_id=? AND conversation_id=? AND parent_seq IS NULL AND seq>? AND sender_role NOT IN ('owner','system')",
    ).get(workspaceId, c.id, c.read_seq) as { n: number };
    return { id: c.id, kind: c.kind as ConversationView["kind"], title: c.title, unread: unread.n, lastSeq: last?.seq ?? 0, lastMessageAt: last?.created_at ?? null, memberIds, lastPreview: last ? previewOf(last.text) : "",
      ...(c.kind === "room" ? roomPurpose(c.id) : {}),
      ...(c.kind === "room" ? { replyMode: c.reply_mode === "sequential" ? "sequential" as const : "parallel" as const } : {}), ...(c.archived ? { archived: true } : {}) };
  };
  const emit = (event: object) => {
    const json = JSON.stringify(event);
    const r = q("INSERT INTO events (workspace_id, json) VALUES (?, ?)").run(workspaceId, json);
    return { id: Number(r.lastInsertRowid), json };
  };
  const publish = (event: Record<string, unknown>) => {
    const id0 = emit({ ...event, id: 0 }); // reserve the id, then store the final json
    const json = JSON.stringify({ ...event, id: id0.id });
    q("UPDATE events SET json=? WHERE id=?").run(json, id0.id);
    for (const l of listeners) l(id0.id, json);
  };

  /** D125: the stored writer map, keeping only the six manager fields with an id each (a hand-edited value never widens it). */
  const PROFILE_BY_FIELDS = ["role", "description", "skills", "startingMemory", "instructions", "team"] as const;
  const profileByOf = (raw: unknown): Record<string, string> => {
    let o: unknown; try { o = JSON.parse(String(raw || "{}")); } catch { o = {}; }
    const out: Record<string, string> = {};
    if (o && typeof o === "object") for (const k of PROFILE_BY_FIELDS) { const v = (o as Record<string, unknown>)[k]; if (typeof v === "string" && v) out[k] = v; }
    return out;
  };
  const agentRow = (r: any): AgentRow => ({ id: r.id, name: r.name, providerId: r.provider_id, providerAccountId: String(r.provider_account_id || "default"), model: r.model, dmId: r.dm_id, role: r.role === "hr" ? "hr" : "worker", cpus: Number(r.cpus), memoryMb: Number(r.memory_mb), ...(r.disk_gb != null ? { diskGb: Number(r.disk_gb) } : {}),
    profile: { role: String(r.profile_role ?? ""), description: String(r.profile_description ?? ""), instructions: String(r.profile_instructions ?? ""), skills: String(r.profile_skills ?? ""), startingMemory: String(r.profile_memory ?? "") }, web: Number(r.web_on ?? 0) === 1,
    browser: Number(r.web_on ?? 0) === 1 && Number(r.browser_on ?? 0) === 1, sudo: Number(r.sudo_on ?? 0) === 1,
    ...(Number(r.shared_rooms_off ?? 0) === 1 ? { noSharedRooms: true } : {}),
    ...(() => { const by = profileByOf(r.profile_by); return Object.keys(by).length ? { profileBy: by } : {}; })(),
    ...(r.hired_by ? { hiredBy: String(r.hired_by) } : {}),
    org: { team: String(r.org_team ?? ""), manager: String(r.org_manager ?? ""), responsibilities: String(r.org_responsibilities ?? ""), ...(r.org_manager_person ? { managerPerson: String(r.org_manager_person) } : {}) } });
  const accountOf = (r: any): ProviderAccount => ({ id: String(r.id), providerId: String(r.provider_id), label: String(r.label), signedIn: false, kind: r.kind === "key" ? "key" : "oauth", addedAt: String(r.added_at) });
  const labelTaken = (providerId: string, label: string, except?: string) =>
    (q("SELECT id, label FROM provider_accounts WHERE workspace_id=? AND provider_id=?").all(workspaceId, providerId) as any[]).some((r) => r.id !== except && String(r.label).toLowerCase() === label.toLowerCase());
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "agent";
  const uniqueId = (table: "agents" | "conversations", base: string, prefix = "") => {
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`.slice(-64);
      const taken = q(`SELECT 1 FROM ${table} WHERE workspace_id=? AND id=?`).get(workspaceId, prefix + id);
      if (!taken) return id;
    }
  };

  setupDone();
  return {
    agents() {
      return (q("SELECT * FROM agents WHERE workspace_id=? AND retired=0 ORDER BY id").all(workspaceId) as any[]).map(agentRow);
    },
    retiredAgents() {
      return (q("SELECT * FROM agents WHERE workspace_id=? AND retired=1 ORDER BY id").all(workspaceId) as any[]).map(agentRow);
    },
    agent(id) {
      const r = q("SELECT * FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, id);
      return r ? agentRow(r) : undefined;
    },
    agentForDm(cid) {
      const r = q("SELECT * FROM agents WHERE workspace_id=? AND dm_id=?").get(workspaceId, cid);
      return r ? agentRow(r) : undefined;
    },
    createAgent({ name, providerId, model, role = "worker", cpus = 1, memoryMb = 2048, profile = {}, web: webIn, browser: browserIn, hiredBy, providerAccountId }) {
      // D62: on unless given. Only the owner's hire passes either switch (HR's hire_agent refuses them), so a given one is the owner's.
      const container = providerId !== EXTERNAL;
      const web = container && (webIn ?? true), browser = container && web && (browserIn ?? true);
      const setBy = webIn !== undefined || browserIn !== undefined ? "owner" : null;
      const prof = { role: profile.role ?? "", description: profile.description ?? "", instructions: profile.instructions ?? "", skills: profile.skills ?? "", startingMemory: profile.startingMemory ?? "" };
      const id = role === "hr" ? "hr" : uniqueId("agents", slug(name));
      const dmId = `dm-${id}`;
      db.exec("BEGIN IMMEDIATE");
      try {
        q("INSERT INTO agents (workspace_id, id, name, provider_id, model, dm_id, role, cpus, memory_mb, created_at, profile_role, profile_description, profile_instructions, profile_skills, profile_memory, web_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(workspaceId, id, name, providerId, model, dmId, role, cpus, memoryMb, clock.now().toISOString(), prof.role, prof.description, prof.instructions, prof.skills, prof.startingMemory, web ? 1 : 0);
        q("INSERT OR IGNORE INTO conversations (workspace_id, id, kind, title) VALUES (?,?,?,?)").run(workspaceId, dmId, "owner-dm", name);
        if (providerAccountId) q("UPDATE agents SET provider_account_id=? WHERE workspace_id=? AND id=?").run(providerAccountId, workspaceId, id);
        if (hiredBy) q("UPDATE agents SET hired_by=? WHERE workspace_id=? AND id=?").run(hiredBy, workspaceId, id); // D125: a manager's hire
        db.exec("COMMIT");
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
      }
      q("UPDATE agents SET browser_on=?, browser_set_by=? WHERE workspace_id=? AND id=?").run(browser ? 1 : 0, setBy, workspaceId, id);
      // D152: sudo is on for a new container agent; not for HR, a host or an external agent.
      const sudo = role !== "hr" && providerId !== EXTERNAL && providerId !== HOST;
      if (sudo) q("UPDATE agents SET sudo_on=1 WHERE workspace_id=? AND id=?").run(workspaceId, id);
      // byo-agents §9.6: a bring-your-own agent starts out of network rooms; its owner opts it in.
      const byo = providerId === EXTERNAL;
      if (byo) q("UPDATE agents SET shared_rooms_off=1 WHERE workspace_id=? AND id=?").run(workspaceId, id);
      return { id, name, providerId, providerAccountId: providerAccountId || "default", model, dmId, role, cpus, memoryMb, profile: prof, web, browser, sudo, ...(byo ? { noSharedRooms: true as const } : {}), org: { team: "", manager: "", responsibilities: "" } };
    },
    retire(agentId) {
      const r = q("UPDATE agents SET retired=1 WHERE workspace_id=? AND id=? AND retired=0").run(workspaceId, agentId);
      if (Number(r.changes) !== 1) return false;
      // Reports to a retired agent now go to the owner, so the org chart has no dangling manager.
      q("UPDATE agents SET org_manager='' WHERE workspace_id=? AND org_manager=?").run(workspaceId, agentId);
      return true;
    },
    updateProfile(agentId, p, web, org, browser, by) {
      const cols: Array<[string, string | number]> = [];
      // D125: who wrote each field given: a manager's id, or nobody recorded (the owner's), so the owner saving a field takes it back.
      const written = [...PROFILE_BY_FIELDS.filter((k) => k !== "team" && (p as Record<string, unknown>)[k] !== undefined), ...(org?.team !== undefined ? ["team"] : [])];
      if (written.length) {
        const row = q("SELECT profile_by FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, agentId) as { profile_by?: string } | undefined;
        const map = profileByOf(row?.profile_by);
        for (const k of written) { if (by) map[k] = by; else delete map[k]; }
        cols.push(["profile_by", JSON.stringify(map)]);
      }
      if (p.role !== undefined) cols.push(["profile_role", p.role]);
      if (p.description !== undefined) cols.push(["profile_description", p.description]);
      if (p.instructions !== undefined) cols.push(["profile_instructions", p.instructions]);
      if (p.skills !== undefined) cols.push(["profile_skills", p.skills]);
      if (p.startingMemory !== undefined) cols.push(["profile_memory", p.startingMemory]);
      if (web !== undefined) cols.push(["web_on", web ? 1 : 0]);
      // The browser needs web: turning web off turns it off too (the caller refuses browser on without web).
      if (browser !== undefined || web === false) cols.push(["browser_on", browser === true && web !== false ? 1 : 0]);
      // D62: only the owner's PATCH sets the switches (HR has no tool for them), so a set switch is the owner's from now on.
      if (web !== undefined || browser !== undefined) cols.push(["browser_set_by", "owner"]);
      if (org?.team !== undefined) cols.push(["org_team", org.team]);
      if (org?.manager !== undefined) cols.push(["org_manager", org.manager]);
      if (org?.responsibilities !== undefined) cols.push(["org_responsibilities", org.responsibilities]);
      if (org?.managerPerson !== undefined) cols.push(["org_manager_person", org.managerPerson]); // D125: exclusive with org_manager (the handler clears the other)
      if (!q("SELECT 1 FROM agents WHERE workspace_id=? AND id=? AND retired=0").get(workspaceId, agentId)) return undefined;
      if (cols.length) q(`UPDATE agents SET ${cols.map(([c]) => `${c}=?`).join(", ")} WHERE workspace_id=? AND id=?`).run(...cols.map(([, v]) => v), workspaceId, agentId);
      return this.agent(agentId);
    },
    setSudo(agentId, on) {
      const res = q("UPDATE agents SET sudo_on=? WHERE workspace_id=? AND id=? AND retired=0").run(on ? 1 : 0, workspaceId, agentId);
      return res.changes ? this.agent(agentId) : undefined;
    },
    setSharedRooms(agentId, on) {
      const res = q("UPDATE agents SET shared_rooms_off=? WHERE workspace_id=? AND id=? AND retired=0").run(on ? 0 : 1, workspaceId, agentId);
      return res.changes ? this.agent(agentId) : undefined;
    },
    externalGrant(agentId, conversationId) {
      const r = q("SELECT grant_kind FROM external_grants WHERE workspace_id=? AND agent_id=? AND conversation_id=?").get(workspaceId, agentId, conversationId) as { grant_kind: string } | undefined;
      return r?.grant_kind === "execute" ? "execute" : "discuss";
    },
    setExternalGrant(agentId, conversationId, grant) {
      if (grant === "discuss") q("DELETE FROM external_grants WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, agentId, conversationId);
      else q("INSERT INTO external_grants (workspace_id, agent_id, conversation_id, grant_kind, set_at) VALUES (?,?,?,?,?) ON CONFLICT (workspace_id, agent_id, conversation_id) DO UPDATE SET grant_kind=excluded.grant_kind, set_at=excluded.set_at").run(workspaceId, agentId, conversationId, grant, clock.now().toISOString());
    },
    dropExternalGrants(agentId, conversationId) {
      if (conversationId === undefined) q("DELETE FROM external_grants WHERE workspace_id=? AND agent_id=?").run(workspaceId, agentId);
      else q("DELETE FROM external_grants WHERE workspace_id=? AND agent_id=? AND conversation_id=?").run(workspaceId, agentId, conversationId);
    },
    setProvider(agentId, providerId, model) {
      const res = q("UPDATE agents SET provider_id=?, model=? WHERE workspace_id=? AND id=? AND retired=0").run(providerId, model, workspaceId, agentId);
      return Number(res.changes) > 0 ? this.agent(agentId) : undefined;
    },
    setProviderAccount(agentId, accountId) {
      const res = q("UPDATE agents SET provider_account_id=? WHERE workspace_id=? AND id=? AND retired=0").run(accountId, workspaceId, agentId);
      return Number(res.changes) > 0 ? this.agent(agentId) : undefined;
    },
    providerAccounts(providerId) {
      return (q("SELECT * FROM provider_accounts WHERE workspace_id=? AND provider_id=? ORDER BY (id = 'default') DESC, added_at, id").all(workspaceId, providerId) as any[]).map(accountOf);
    },
    providerAccount(providerId, accountId) {
      const r = q("SELECT * FROM provider_accounts WHERE workspace_id=? AND provider_id=? AND id=?").get(workspaceId, providerId, accountId);
      return r ? accountOf(r) : undefined;
    },
    ensureDefaultAccount(providerId, kind) {
      q("INSERT OR IGNORE INTO provider_accounts (workspace_id, provider_id, id, label, kind, added_at) VALUES (?,?,?,?,?,?)").run(workspaceId, providerId, "default", "Default", kind, clock.now().toISOString());
      return this.providerAccount(providerId, "default")!;
    },
    addProviderAccount(providerId, label, kind) {
      if (labelTaken(providerId, label)) return { ok: false, code: "label_taken" };
      let id = "";
      do { id = `a${randomBytes(5).toString("hex")}`; } while (this.providerAccount(providerId, id));
      q("INSERT INTO provider_accounts (workspace_id, provider_id, id, label, kind, added_at) VALUES (?,?,?,?,?,?)").run(workspaceId, providerId, id, label, kind, clock.now().toISOString());
      return { ok: true, account: this.providerAccount(providerId, id)! };
    },
    renameProviderAccount(providerId, accountId, label) {
      if (!this.providerAccount(providerId, accountId)) return { ok: false, code: "account_unknown" };
      if (labelTaken(providerId, label, accountId)) return { ok: false, code: "label_taken" };
      q("UPDATE provider_accounts SET label=? WHERE workspace_id=? AND provider_id=? AND id=?").run(label, workspaceId, providerId, accountId);
      return { ok: true, account: this.providerAccount(providerId, accountId)! };
    },
    localEndpoint(accountId) {
      const r = q("SELECT * FROM local_endpoints WHERE workspace_id=? AND account_id=?").get(workspaceId, accountId) as any;
      return r ? { baseUrl: String(r.base_url), hasKey: !!r.has_key, models: JSON.parse(String(r.models)) as string[], toolsOk: JSON.parse(String(r.tools_ok)) as Record<string, boolean>, lastCheck: String(r.last_check) } : undefined;
    },
    setLocalEndpoint(accountId, e) {
      q("INSERT OR REPLACE INTO local_endpoints (workspace_id, account_id, base_url, has_key, models, tools_ok, last_check) VALUES (?,?,?,?,?,?,?)").run(workspaceId, accountId, e.baseUrl, e.hasKey ? 1 : 0, JSON.stringify(e.models), JSON.stringify(e.toolsOk), e.lastCheck);
    },
    removeLocalEndpoint(accountId) {
      q("DELETE FROM local_endpoints WHERE workspace_id=? AND account_id=?").run(workspaceId, accountId);
    },
    removeProviderAccount(providerId, accountId) {
      if (providerId === "local") q("DELETE FROM local_endpoints WHERE workspace_id=? AND account_id=?").run(workspaceId, accountId);
      return Number(q("DELETE FROM provider_accounts WHERE workspace_id=? AND provider_id=? AND id=?").run(workspaceId, providerId, accountId).changes) > 0;
    },
    agentsOnAccount(providerId, accountId) {
      return (q("SELECT * FROM agents WHERE workspace_id=? AND retired=0 AND provider_id=? AND provider_account_id=? ORDER BY id").all(workspaceId, providerId, accountId) as any[]).map(agentRow);
    },
    setDiskGb(agentId, gb) {
      const res = q("UPDATE agents SET disk_gb=? WHERE workspace_id=? AND id=? AND retired=0").run(gb, workspaceId, agentId);
      return res.changes ? this.agent(agentId) : undefined;
    },
    setResources(agentId, r) {
      const res = q("UPDATE agents SET cpus=?, memory_mb=?, model=? WHERE workspace_id=? AND id=? AND retired=0").run(r.cpus, r.memoryMb, r.model, workspaceId, agentId);
      return Number(res.changes) > 0 ? this.agent(agentId) : undefined;
    },
    lastReplyAt(agentId) {
      const r = q("SELECT MAX(created_at) AS t FROM messages WHERE workspace_id=? AND sender_id=? AND sender_role='agent'").get(workspaceId, agentId) as { t: string | null };
      return r.t ?? undefined;
    },
    agentPostCounts(sinceIso) {
      const rows = q("SELECT sender_id, COUNT(*) AS n FROM messages WHERE workspace_id=? AND sender_role='agent' AND created_at >= ? GROUP BY sender_id").all(workspaceId, sinceIso) as Array<{ sender_id: string; n: number }>;
      return new Map(rows.map((r) => [r.sender_id, Number(r.n)]));
    },
    agentPostsContaining(sinceIso, needle) {
      const like = `%${needle.replace(/[\\%_]/g, "\\$&")}%`;
      return (q("SELECT sender_id, text, created_at FROM messages WHERE workspace_id=? AND sender_role='agent' AND created_at >= ? AND text LIKE ? ESCAPE '\\' ORDER BY created_at, rowid").all(workspaceId, sinceIso, like) as Array<{ sender_id: string; text: string; created_at: string }>)
        .map((r) => ({ agentId: r.sender_id, text: r.text, createdAt: r.created_at }));
    },
    agentsCreatedBetween(since, until) {
      return (q("SELECT COUNT(*) AS n FROM agents WHERE workspace_id=? AND created_at >= ? AND created_at <= ?").get(workspaceId, since.toISOString(), until.toISOString()) as { n: number }).n;
    },
    d62Switched() {
      return (q("SELECT * FROM agents WHERE workspace_id=? AND browser_set_by='d62-pending' AND retired=0 ORDER BY rowid").all(workspaceId)).map(agentRow);
    },
    d62Told(ids) {
      for (const id of ids) q("UPDATE agents SET browser_set_by='d62-default' WHERE workspace_id=? AND id=? AND browser_set_by='d62-pending'").run(workspaceId, id);
    },
    ensureHr(providerId, model) {
      const existing = this.agent("hr");
      if (existing) return existing;
      return this.createAgent({ name: "HR", providerId, model: model ?? providerId, role: "hr" });
    },
    createRoom({ title, agentIds, replyMode, createdBy }) {
      for (const a of agentIds) if (!this.agent(a)) return "no-agent";
      const id = uniqueId("conversations", slug(title) || "room");
      db.exec("BEGIN IMMEDIATE");
      try {
        q("INSERT INTO conversations (workspace_id, id, kind, title, reply_mode, created_by) VALUES (?,?,?,?,?,?)").run(workspaceId, id, "room", title, replyMode ?? "parallel", createdBy ?? "owner");
        for (const a of new Set(agentIds)) q("INSERT INTO room_members (workspace_id, room_id, agent_id) VALUES (?,?,?)").run(workspaceId, id, a);
        db.exec("COMMIT");
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
      }
      return this.conversation(id)!;
    },
    ensurePair(agentId, otherId) {
      if (agentId === otherId) return "self";
      const live = (id: string) => { const r = q("SELECT * FROM agents WHERE workspace_id=? AND id=? AND retired=0").get(workspaceId, id); return r ? agentRow(r) : undefined; };
      const a = live(agentId); const b = live(otherId);
      if (!a || !b) return "no-agent"; // a laid-off agent gets no new chats
      const found = q(`SELECT c.id FROM conversations c WHERE c.workspace_id=? AND c.kind='agent-pair'
        AND (SELECT COUNT(*) FROM room_members r WHERE r.workspace_id=c.workspace_id AND r.room_id=c.id AND r.agent_id IN (?,?)) = 2`).get(workspaceId, agentId, otherId) as { id: string } | undefined;
      if (found) return this.conversation(found.id)!;
      const [x, y] = [a, b].sort((p, r) => (p.id < r.id ? -1 : 1));
      const id = uniqueId("conversations", `pair-${x!.id}-${y!.id}`.slice(0, 60));
      db.exec("BEGIN IMMEDIATE");
      try {
        q("INSERT INTO conversations (workspace_id, id, kind, title) VALUES (?,?,?,?)").run(workspaceId, id, "agent-pair", `${x!.name} & ${y!.name}`);
        for (const m of [x!, y!]) q("INSERT INTO room_members (workspace_id, room_id, agent_id) VALUES (?,?,?)").run(workspaceId, id, m.id);
        db.exec("COMMIT");
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
      }
      return this.conversation(id)!;
    },
    addRoomMember(roomId, agentId) {
      const room = q("SELECT 1 FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId);
      if (!room) return "no-room";
      if (!this.agent(agentId)) return "no-agent";
      q("INSERT OR IGNORE INTO room_members (workspace_id, room_id, agent_id) VALUES (?,?,?)").run(workspaceId, roomId, agentId);
      return "ok";
    },
    deleteRoom(roomId) {
      const c = q("SELECT archived FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId) as { archived: number } | undefined;
      if (!c) return undefined;
      if (c.archived !== 1) return "not-archived";
      db.exec("BEGIN IMMEDIATE");
      try {
        const fileIds = (q("SELECT id FROM files WHERE workspace_id=? AND conversation_id=?").all(workspaceId, roomId) as Array<{ id: string }>).map((r) => r.id);
        q("DELETE FROM files WHERE workspace_id=? AND conversation_id=?").run(workspaceId, roomId);
        q("DELETE FROM messages_fts WHERE workspace_id=? AND conversation_id=?").run(workspaceId, roomId);
        const messages = Number(q("DELETE FROM messages WHERE workspace_id=? AND conversation_id=?").run(workspaceId, roomId).changes);
        q("DELETE FROM room_members WHERE workspace_id=? AND room_id=?").run(workspaceId, roomId);
        // The room's per-agent state in the other adapters' tables of this database (delivery positions, trust, memory cursors), when
        // those tables exist: nothing may point at a room that is gone. Approval requests stay, as the owner's history.
        for (const t of ["delivery_positions", "trusted_rooms", "agent_cursors", "agent_block_hashes"]) {
          if (q("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) q(`DELETE FROM ${t} WHERE workspace_id=? AND conversation_id=?`).run(workspaceId, roomId);
        }
        q("DELETE FROM conversations WHERE workspace_id=? AND id=?").run(workspaceId, roomId);
        db.exec("COMMIT");
        return { fileIds, messages };
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
      }
    },
    updateRoom(roomId, patch) {
      if (!q("SELECT 1 FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId)) return undefined;
      // D106: only a current, unretired agent member; checked before anything in the patch is written.
      if (typeof patch.ownerFacing === "string" && !q("SELECT 1 FROM room_members r JOIN agents a ON a.workspace_id=r.workspace_id AND a.id=r.agent_id WHERE r.workspace_id=? AND r.room_id=? AND r.agent_id=? AND a.retired=0").get(workspaceId, roomId, patch.ownerFacing)) return "not-member";
      if (patch.ownerFacing !== undefined) q("UPDATE conversations SET owner_facing=? WHERE workspace_id=? AND id=?").run(patch.ownerFacing, workspaceId, roomId);
      if (patch.purpose !== undefined) q("UPDATE conversations SET purpose=? WHERE workspace_id=? AND id=?").run(patch.purpose, workspaceId, roomId);
      if (patch.note !== undefined) q("UPDATE conversations SET note=?, note_updated_at=? WHERE workspace_id=? AND id=?").run(patch.note, clock.now().toISOString(), workspaceId, roomId);
      if (patch.title !== undefined) q("UPDATE conversations SET title=? WHERE workspace_id=? AND id=?").run(patch.title, workspaceId, roomId);
      if (patch.replyMode !== undefined) q("UPDATE conversations SET reply_mode=? WHERE workspace_id=? AND id=?").run(patch.replyMode, workspaceId, roomId);
      if (patch.archived !== undefined) q("UPDATE conversations SET archived=? WHERE workspace_id=? AND id=?").run(patch.archived ? 1 : 0, workspaceId, roomId);
      if (patch.policy !== undefined) q("UPDATE conversations SET policy=? WHERE workspace_id=? AND id=?").run(Object.keys(patch.policy).length ? JSON.stringify(patch.policy) : null, workspaceId, roomId);
      return this.conversation(roomId);
    },
    roomCreator(roomId) {
      const by = (q("SELECT created_by FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId) as { created_by: string } | undefined)?.created_by;
      return by ? by : undefined;
    },
    setRoomCreator(roomId, by) {
      q("UPDATE conversations SET created_by=? WHERE workspace_id=? AND id=? AND kind='room'").run(by ?? "", workspaceId, roomId);
    },
    roomsCreatedBy(personId) {
      return (q("SELECT id FROM conversations WHERE workspace_id=? AND kind='room' AND created_by=? ORDER BY id").all(workspaceId, personId) as Array<{ id: string }>).map((r) => r.id);
    },
    closePersonDms(personId) {
      return (q("UPDATE conversations SET archived=1 WHERE workspace_id=? AND archived=0 AND ((kind='owner-dm' AND owner_person=?) OR (kind='member-dm' AND member_person=?)) RETURNING id").all(workspaceId, personId, personId) as Array<{ id: string }>).map((r) => r.id);
    },
    roomPolicy(roomId) {
      return policyOf((q("SELECT policy FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId) as { policy: string | null } | undefined)?.policy);
    },
    roomNote(roomId) {
      return (q("SELECT note FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId) as { note: string } | undefined)?.note ?? "";
    },
    appendRoomNote(roomId, line, max) {
      const row = q("SELECT note FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId) as { note: string } | undefined;
      if (!row) return undefined;
      const next = row.note === "" ? line : `${row.note}\n${line}`;
      if ([...next].length > max) return "full";
      q("UPDATE conversations SET note=?, note_updated_at=? WHERE workspace_id=? AND id=?").run(next, clock.now().toISOString(), workspaceId, roomId);
      return "ok";
    },
    removeRoomMember(roomId, agentId) {
      if (!q("SELECT 1 FROM conversations WHERE workspace_id=? AND id=? AND kind='room'").get(workspaceId, roomId)) return "no-room";
      const r = q("DELETE FROM room_members WHERE workspace_id=? AND room_id=? AND agent_id=?").run(workspaceId, roomId, agentId);
      return Number(r.changes) === 1 ? "ok" : "not-member";
    },
    ensureCoOwnerDm(agentId, personId) {
      const a = q("SELECT name FROM agents WHERE workspace_id=? AND id=? AND retired=0").get(workspaceId, agentId) as { name: string } | undefined;
      if (!a || personId === "owner") return undefined;
      const id = `dm-${agentId}-${personId}`;
      q("INSERT OR IGNORE INTO conversations (workspace_id, id, kind, title, owner_person, dm_agent) VALUES (?,?,?,?,?,?)").run(workspaceId, id, "owner-dm", a.name, personId, agentId);
      return id;
    },
    ensureMemberDm(agentId, personId) {
      const a = q("SELECT name FROM agents WHERE workspace_id=? AND id=? AND retired=0").get(workspaceId, agentId) as { name: string } | undefined;
      if (!a) return undefined;
      const id = `dm-${agentId}-m-${createHash("sha256").update(personId).digest("hex").slice(0, 12)}`; // not the person id: a member sees their own DM's id, and ids stay out of what members read
      q("INSERT OR IGNORE INTO conversations (workspace_id, id, kind, title, member_person, dm_agent) VALUES (?,?,?,?,?,?)").run(workspaceId, id, "member-dm", a.name, personId, agentId);
      return id;
    },
    ensurePeerDm(agentId, peerId) {
      const a = q("SELECT name FROM agents WHERE workspace_id=? AND id=? AND retired=0").get(workspaceId, agentId) as { name: string } | undefined;
      if (!a) return undefined;
      const id = `pdm-${agentId}-${createHash("sha256").update(peerId).digest("hex").slice(0, 12)}`;
      q("INSERT OR IGNORE INTO conversations (workspace_id, id, kind, title, peer_id, dm_agent) VALUES (?,?,?,?,?,?)").run(workspaceId, id, "peerdm", a.name, peerId, agentId);
      return id;
    },
    peerDmOf(cid) {
      const c = q("SELECT peer_id, dm_agent FROM conversations WHERE workspace_id=? AND id=? AND kind='peerdm'").get(workspaceId, cid) as { peer_id: string; dm_agent: string } | undefined;
      return c ? { peerId: c.peer_id, agentId: c.dm_agent } : undefined;
    },
    peerDmsOfAgent(agentId) {
      return (q(`SELECT c.id, c.peer_id, (SELECT MAX(m.created_at) FROM messages m WHERE m.workspace_id=c.workspace_id AND m.conversation_id=c.id) AS last_at FROM conversations c WHERE c.workspace_id=? AND c.kind='peerdm' AND c.dm_agent=?
        ORDER BY last_at DESC, c.id`).all(workspaceId, agentId) as Array<{ id: string; peer_id: string; last_at: string | null }>).map((r) => ({ conversationId: r.id, peerId: r.peer_id, lastAt: r.last_at ?? "" }));
    },
    relaxedMode(cid) {
      const r = q("SELECT relaxed FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, cid) as { relaxed: string } | undefined;
      return r === undefined ? undefined : r.relaxed === "on" ? "on" : r.relaxed === "off" ? "off" : "default";
    },
    setRelaxedMode(cid, mode) { return Number(q("UPDATE conversations SET relaxed=? WHERE workspace_id=? AND id=?").run(mode, workspaceId, cid).changes) === 1; },
    memberDmOf(cid) {
      const c = q("SELECT member_person, dm_agent FROM conversations WHERE workspace_id=? AND id=? AND kind='member-dm'").get(workspaceId, cid) as { member_person: string; dm_agent: string } | undefined;
      return c ? { personId: c.member_person, agentId: c.dm_agent } : undefined;
    },
    memberDmsOf(personId) {
      return (q("SELECT id, dm_agent FROM conversations WHERE workspace_id=? AND kind='member-dm' AND member_person=? ORDER BY id").all(workspaceId, personId) as Array<{ id: string; dm_agent: string }>).map((r) => ({ conversationId: r.id, agentId: r.dm_agent }));
    },
    ownerDmsOf(agentId) {
      const first = q("SELECT dm_id FROM agents WHERE workspace_id=? AND id=?").get(workspaceId, agentId) as { dm_id: string } | undefined;
      const co = q("SELECT id, owner_person FROM conversations WHERE workspace_id=? AND dm_agent=? AND owner_person IS NOT NULL AND archived=0 ORDER BY id").all(workspaceId, agentId) as Array<{ id: string; owner_person: string }>;
      return [...(first ? [{ conversationId: first.dm_id, personId: "owner" }] : []), ...co.map((r) => ({ conversationId: r.id, personId: r.owner_person }))];
    },
    dmOwnerOf(cid) {
      const c = q("SELECT kind, owner_person FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, cid) as { kind: string; owner_person: string | null } | undefined;
      if (!c || c.kind !== "owner-dm") return undefined;
      return c.owner_person ?? "owner";
    },
    conversations() {
      return (q("SELECT id, kind, title, read_seq, reply_mode, archived FROM conversations WHERE workspace_id=? ORDER BY id").all(workspaceId) as any[]).map(convView);
    },
    conversation(id) {
      const c = q("SELECT id, kind, title, read_seq, reply_mode, archived FROM conversations WHERE workspace_id=? AND id=?").get(workspaceId, id) as any;
      return c ? convView(c) : undefined;
    },
    messages(cid, opts) {
      if (!this.conversation(cid)) return undefined;
      const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
      const rows = q(
        `SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? ${opts.topOnly ? "AND parent_seq IS NULL" : ""} ${opts.before ? "AND seq<?" : ""}
         ORDER BY seq DESC LIMIT ?`,
      ).all(...([workspaceId, cid, ...(opts.before ? [opts.before] : []), limit] as any[])) as MsgRow[];
      return rows.reverse().map((r) => view(r, counts(cid, r.seq)));
    },
    search(query, opts) {
      // Words only: whatever the user typed is cut into letters and digits, each word is quoted, and the last one matches as a
      // prefix. FTS operators, quotes and wildcards in the text have no meaning, so no query can widen what is searched.
      const words = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
      if (words.length === 0) return { results: [] };
      const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
      const out: SearchHit[] = [], rids: number[] = [];
      let cursor = opts.before ?? Number.MAX_SAFE_INTEGER, scanned = 0, more = false;
      // #157 (spec 04.5b): a member's visible conversations are filtered inside the query, so the scan cap below counts only rows
      // they can read, and matches in rooms they cannot see never cut their page or cursor short. canSee still checks every row.
      const within = opts.conversationId ? undefined : opts.within;
      const sql = `SELECT m.rowid AS rid, m.* FROM messages_fts f JOIN messages m ON m.rowid = f.rowid WHERE messages_fts MATCH ? AND f.workspace_id=?
        ${opts.conversationId ? "AND f.conversation_id=?" : ""} ${within ? "AND f.conversation_id IN (SELECT value FROM json_each(?))" : ""}
        AND f.rowid < ? AND (m.delivery IS NULL OR m.delivery = 'delivered') ORDER BY f.rowid DESC LIMIT 200`;
      if (within && within.length === 0) return { results: [] };
      const scope = opts.conversationId ? [opts.conversationId] : within ? [JSON.stringify(within)] : [];
      outer: while (scanned < 5000) {
        const rows = q(sql).all(match, workspaceId, ...scope, cursor) as Array<MsgRow & { rid: number }>;
        if (rows.length === 0) break;
        for (const r of rows) {
          scanned++; cursor = r.rid;
          if (!opts.canSee(r.conversation_id)) continue;
          if (out.length === opts.limit) { more = true; break outer; }
          const { snippet, marks } = snippetOf(r.text, words);
          out.push({
            conversationId: r.conversation_id, seq: r.seq, ...(r.parent_seq !== null ? { parentSeq: r.parent_seq } : {}),
            senderId: r.sender_id, senderName: r.sender_name, senderRole: r.sender_role as SearchHit["senderRole"], createdAt: r.created_at,
            snippet, marks, ...(opts.showTaint && r.tainted ? { tainted: true as const } : {}),
          }); rids.push(r.rid);
        }
      }
      const last = rids[rids.length - 1];
      return { results: out, ...(more && last !== undefined ? { nextBefore: String(last) } : {}) };
    },
    thread(cid, seq) {
      const p = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=? AND parent_seq IS NULL").get(workspaceId, cid, seq) as MsgRow | undefined;
      if (!p) return undefined;
      const replies = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND parent_seq=? ORDER BY seq").all(workspaceId, cid, seq) as MsgRow[];
      return { parent: view(p, counts(cid, seq)), replies: replies.map((r) => view(r)) };
    },
    append(m: NewMessage): AppendResult {
      if (!this.conversation(m.conversationId)) return { status: "no-conversation" };
      db.exec("BEGIN IMMEDIATE");
      try {
        if (m.clientMessageId) {
          const ex = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND sender_id=? AND client_message_id=?")
            .get(workspaceId, m.conversationId, m.senderId, m.clientMessageId) as MsgRow | undefined;
          if (ex) { db.exec("COMMIT"); return { status: "existing", message: view(ex, counts(m.conversationId, ex.seq)) }; }
        }
        let parent: number | undefined;
        if (m.parentSeq !== undefined) {
          const p = q("SELECT parent_seq FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=?").get(workspaceId, m.conversationId, m.parentSeq) as { parent_seq: number | null } | undefined;
          if (!p) { db.exec("ROLLBACK"); return { status: "no-parent" }; }
          parent = p.parent_seq === null ? m.parentSeq : p.parent_seq;
        }
        // G5: every attachment is an upload of this conversation not attached yet, checked inside the transaction.
        const ids = m.attachmentIds ?? [];
        if (new Set(ids).size !== ids.length) { db.exec("ROLLBACK"); return { status: "bad-attachment" }; }
        for (const fid of ids) {
          const f = q("SELECT conversation_id, message_seq FROM files WHERE workspace_id=? AND id=?").get(workspaceId, fid) as { conversation_id: string; message_seq: number | null } | undefined;
          if (!f || f.conversation_id !== m.conversationId || f.message_seq !== null) { db.exec("ROLLBACK"); return { status: "bad-attachment" }; }
        }
        const next = (q("SELECT COALESCE(MAX(seq),0)+1 AS n FROM messages WHERE workspace_id=? AND conversation_id=?").get(workspaceId, m.conversationId) as { n: number }).n;
        const createdAt = clock.now().toISOString();
        const tainted = m.tainted === true || m.senderRole === "member" || m.senderRole === "guest" || m.senderOrg !== undefined || m.viaPlugin !== undefined || (m.taintOrgs?.length ?? 0) > 0;
        const orgs = tainted && m.senderRole === "agent" && m.taintOrgs && m.taintOrgs.length > 0 ? JSON.stringify([...new Set(m.taintOrgs)].sort()) : null;
        q("INSERT INTO messages (workspace_id, conversation_id, seq, sender_id, sender_name, sender_role, text, created_at, parent_seq, client_message_id, tainted, notice_code, sender_org, sender_peer, taint_orgs, taint_local, notice_agent_id, delivery, notice_reason, notice_params, via_plugin, via_plugin_name, steps, meta, channel) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(workspaceId, m.conversationId, next, m.senderId, m.senderName, m.senderRole, m.text, createdAt, parent ?? null, m.clientMessageId ?? null, tainted ? 1 : 0, m.senderRole === "system" ? m.noticeCode ?? null : null, m.senderOrg ?? null, m.senderOrg !== undefined ? m.senderPeer ?? null : null, orgs, tainted && m.senderRole === "agent" && m.taintLocal === true ? 1 : 0, m.senderRole === "system" && m.noticeCode ? m.noticeAgentId ?? null : null, m.delivery ?? null,
            m.senderRole === "system" ? m.noticeReason ?? null : null, m.senderRole === "system" && m.noticeReason ? jsonParams(m.noticeParams) : null,
            m.viaPlugin ?? null, m.viaPlugin !== undefined ? m.viaPluginName ?? null : null,
            m.steps && m.steps.length > 0 ? JSON.stringify(m.steps) : null,
            m.senderRole === "system" && m.meta ? JSON.stringify({ todoId: m.meta.todoId, state: m.meta.state }) : null,
            m.senderRole === "guest" && m.channel ? JSON.stringify({ bindingId: m.channel.bindingId, ...(m.channel.groupLabel !== undefined ? { groupLabel: m.channel.groupLabel } : {}), ...(m.channel.entryLabel !== undefined ? { entryLabel: m.channel.entryLabel } : {}) }) : null);
        for (const fid of ids) q("UPDATE files SET message_seq=? WHERE workspace_id=? AND id=?").run(next, workspaceId, fid);
        const row = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=?").get(workspaceId, m.conversationId, next) as MsgRow;
        const thread: ThreadSummary | undefined = parent !== undefined ? { parentSeq: parent, ...counts(m.conversationId, parent) } : undefined;
        const message = view(row, counts(m.conversationId, next));
        publish({ type: "message", message, ...(thread ? { thread } : {}) });
        if (parent === undefined) {
          const c = this.conversation(m.conversationId)!;
          publish({ type: "conversation", conversationId: c.id, unread: c.unread });
        }
        db.exec("COMMIT");
        return { status: "created", message, ...(thread ? { thread } : {}) };
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
        throw e;
      }
    },
    markChannelRemoved(bindingId: string): number {
      return Number(q("UPDATE messages SET channel=json_set(channel, '$.removed', json('true')) WHERE workspace_id=? AND sender_role='guest' AND channel IS NOT NULL AND json_extract(channel, '$.bindingId')=?")
        .run(workspaceId, bindingId).changes);
    },
    /** #1662 §7 [automapal-orcie-be]: marks an agent line "not delivered to <group>" or "not sent: limit", and publishes it again. */
    setChannelReply(cid: string, seq: number, m: { state: "failed" | "limited"; groupLabel?: string }): MessageView | undefined {
      const ch = q("UPDATE messages SET channel_reply=? WHERE workspace_id=? AND conversation_id=? AND seq=? AND sender_role='agent'")
        .run(JSON.stringify({ state: m.state, ...(m.groupLabel !== undefined ? { groupLabel: m.groupLabel } : {}) }), workspaceId, cid, seq).changes;
      if (!ch) return undefined;
      const row = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=?").get(workspaceId, cid, seq) as MsgRow;
      const message = view(row, counts(cid, seq));
      publish({ type: "message", message });
      return message;
    },
    /** #1794 §6.2 [automapal-orcie-be]: a file of an agent line that did not reach the group, under `files` of its channel_reply. */
    setChannelFileMark(cid: string, seq: number, fileId: string, m: { code: string; groupLabel?: string }): void {
      q("UPDATE messages SET channel_reply=json_set(CASE WHEN json_valid(channel_reply) THEN channel_reply ELSE '{}' END, '$.files.' || json_quote(?), json(?)) WHERE workspace_id=? AND conversation_id=? AND seq=? AND sender_role='agent'")
        .run(fileId, JSON.stringify({ code: m.code, ...(m.groupLabel !== undefined ? { groupLabel: m.groupLabel } : {}) }), workspaceId, cid, seq);
    },
    messageFileIds(cid: string, seq: number): string[] {
      return (q("SELECT id FROM files WHERE workspace_id=? AND conversation_id=? AND message_seq=? ORDER BY rowid").all(workspaceId, cid, seq) as Array<{ id: string }>).map((r) => r.id);
    },
    /** D128: moves a mirror post along its delivery states. Becoming `delivered` is published as a message event, so members get the line then. */
    setDelivery(cid: string, seq: number, st: DeliveryState): MessageView | undefined {
      db.exec("BEGIN IMMEDIATE");
      try {
        const before = q("SELECT delivery FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=? AND delivery IS NOT NULL").get(workspaceId, cid, seq) as { delivery: string } | undefined;
        if (!before) { db.exec("ROLLBACK"); return undefined; }
        let at = seq;
        if (st.delivery === "delivered" && before.delivery !== "delivered") {
          // The line joins the room when the host stored it: it takes the next number, so an agent whose read position is already past
          // its old one (lines came in while it was pending) still gets it as unseen. Its files follow the number.
          const max = (q("SELECT MAX(seq) AS n FROM messages WHERE workspace_id=? AND conversation_id=?").get(workspaceId, cid) as { n: number }).n;
          if (max > seq) {
            at = max + 1;
            q("UPDATE messages SET seq=?, sent_seq=COALESCE(sent_seq, seq) WHERE workspace_id=? AND conversation_id=? AND seq=?").run(at, workspaceId, cid, seq);
            q("UPDATE files SET message_seq=? WHERE workspace_id=? AND conversation_id=? AND message_seq=?").run(at, workspaceId, cid, seq);
          }
        }
        q("UPDATE messages SET delivery=?, delivery_failure=? WHERE workspace_id=? AND conversation_id=? AND seq=?").run(st.delivery, st.failure ?? null, workspaceId, cid, at);
        const row = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=?").get(workspaceId, cid, at) as MsgRow;
        const message = view(row, counts(cid, at));
        publish({ type: "message", message });
        db.exec("COMMIT");
        return message;
      } catch (e) { try { db.exec("ROLLBACK"); } catch { /* already rolled back */ } throw e; }
    },
    /** D128: the owner's Delete of a failed mirror post. Only a failed line goes (false otherwise); the host's copy is untouched. */
    deleteFailedPost(cid: string, seq: number): boolean {
      return Number(q("DELETE FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=? AND delivery='failed'").run(workspaceId, cid, seq).changes) > 0;
    },
    /** D128: every mirror post still pending, for the restart sweep. */
    pendingPosts(): Array<{ conversationId: string; seq: number; text: string; clientMessageId: string; createdAt: string }> {
      return (q("SELECT conversation_id, seq, text, client_message_id, created_at FROM messages WHERE workspace_id=? AND delivery='pending' AND client_message_id IS NOT NULL ORDER BY created_at").all(workspaceId) as Array<{ conversation_id: string; seq: number; text: string; client_message_id: string; created_at: string }>)
        .map((r) => ({ conversationId: r.conversation_id, seq: r.seq, text: r.text, clientMessageId: r.client_message_id, createdAt: r.created_at }));
    },
    /** D128: the line this sender wrote with this client id, if any (a Retry finds the post it repeats). */
    messageByClientId(cid: string, senderId: string, clientMessageId: string): MessageView | undefined {
      const r = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND sender_id=? AND client_message_id=?").get(workspaceId, cid, senderId, clientMessageId) as MsgRow | undefined;
      return r ? view(r, counts(cid, r.seq)) : undefined;
    },
    messageBySeq(cid: string, seq: number): MessageView | undefined {
      const r = q("SELECT * FROM messages WHERE workspace_id=? AND conversation_id=? AND seq=?").get(workspaceId, cid, seq) as MsgRow | undefined;
      return r ? view(r, counts(cid, seq)) : undefined;
    },
    /** D128: how many posts of this mirror are pending now (the cap). */
    pendingCount(cid: string): number {
      return (q("SELECT COUNT(*) AS n FROM messages WHERE workspace_id=? AND conversation_id=? AND delivery='pending'").get(workspaceId, cid) as { n: number }).n;
    },
    addFile(f) {
      q("INSERT INTO files (workspace_id, id, conversation_id, name, content_type, size, created_at, state, remote_id, message_seq) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(workspaceId, f.id, f.conversationId, f.name, f.contentType, f.size, f.createdAt, f.state ?? null, f.remoteId ?? null, f.messageSeq ?? null);
    },
    setFileState(id, state, size, contentType) {
      if (state === "ready") q("UPDATE files SET state=NULL, size=COALESCE(?,size), content_type=COALESCE(?,content_type) WHERE workspace_id=? AND id=?").run(size ?? null, contentType ?? null, workspaceId, id);
      else q("UPDATE files SET state=? WHERE workspace_id=? AND id=?").run(state, workspaceId, id);
    },
    file(id) {
      const r = q("SELECT id, conversation_id, name, content_type, size, created_at, message_seq, state, remote_id FROM files WHERE workspace_id=? AND id=?").get(workspaceId, id) as
        { id: string; conversation_id: string; name: string; content_type: string; size: number; created_at: string; message_seq: number | null; state: string | null; remote_id: string | null } | undefined;
      return r && { id: r.id, conversationId: r.conversation_id, name: r.name, contentType: r.content_type, size: Number(r.size), createdAt: r.created_at, messageSeq: r.message_seq,
        ...(r.state ? { state: r.state as "fetching" | "unavailable" | "failed" } : {}), ...(r.remote_id ? { remoteId: r.remote_id } : {}) };
    },
    unattachedFiles(before) {
      return (q("SELECT id FROM files WHERE workspace_id=? AND message_seq IS NULL AND created_at<?").all(workspaceId, before.toISOString()) as Array<{ id: string }>).map((r) => r.id);
    },
    deleteFile(id) { q("DELETE FROM files WHERE workspace_id=? AND id=? AND message_seq IS NULL").run(workspaceId, id); },
    fileRowExists(id) { return q("SELECT 1 FROM files WHERE id=? LIMIT 1").get(id) !== undefined; },
    fileOrigin(id) {
      const r = q(`SELECT m.sender_role, m.tainted FROM files f JOIN messages m ON m.workspace_id=f.workspace_id AND m.conversation_id=f.conversation_id AND m.seq=f.message_seq
                   WHERE f.workspace_id=? AND f.id=?`).get(workspaceId, id) as { sender_role: string; tainted: number } | undefined;
      return r && { senderRole: r.sender_role as "owner" | "member" | "agent" | "system" | "guest", tainted: r.tainted === 1 };
    },
    agentFileBytes() {
      return Number((q(`SELECT COALESCE(SUM(f.size),0) AS n FROM files f JOIN messages m ON m.workspace_id=f.workspace_id AND m.conversation_id=f.conversation_id AND m.seq=f.message_seq
                        WHERE f.workspace_id=? AND m.sender_role='agent'`).get(workspaceId) as { n: number }).n);
    },
    fileBytes() { return Number((q("SELECT COALESCE(SUM(size),0) AS n FROM files WHERE workspace_id=?").get(workspaceId) as { n: number }).n); },
    markRead(cid) {
      const r = q(`UPDATE conversations SET read_seq=(SELECT COALESCE(MAX(seq),0) FROM messages WHERE workspace_id=? AND conversation_id=?)
                   WHERE workspace_id=? AND id=? AND read_seq < (SELECT COALESCE(MAX(seq),0) FROM messages WHERE workspace_id=? AND conversation_id=?)`)
        .run(workspaceId, cid, workspaceId, cid, workspaceId, cid);
      // Other open tabs learn the new count (web-ui F2); nothing is sent when nothing changed.
      if (Number(r.changes) > 0) publish({ type: "conversation", conversationId: cid, unread: 0 });
    },
    eventsAfter(after, limit) {
      return q("SELECT id, json FROM events WHERE workspace_id=? AND id>? ORDER BY id LIMIT ?").all(workspaceId, after, limit) as any;
    },
    maxEventId() {
      // AUTOINCREMENT never reuses an id, so this survives restarts; the table appears with the first insert.
      try {
        return (q("SELECT seq AS n FROM sqlite_sequence WHERE name='events'").get() as { n: number } | undefined)?.n ?? 0;
      } catch {
        return 0;
      }
    },
    minEventId() {
      return (q("SELECT COALESCE(MIN(id),0) AS n FROM events WHERE workspace_id=?").get(workspaceId) as { n: number }).n;
    },
    publishEvent(event) {
      // Live state (typing, agent status, activity) is never written to the replay log (web-ui design §8, QA): a resumed client
      // would replay a "working" whose end was never written, and activity summaries would sit on disk. It takes an id from the
      // same counter, so ids stay in order, and the row that reserved it is deleted at once.
      const id = Number(q("INSERT INTO events (workspace_id, json) VALUES (?, '{}')").run(workspaceId).lastInsertRowid);
      q("DELETE FROM events WHERE id=?").run(id);
      const json = JSON.stringify({ ...event, id });
      for (const l of listeners) l(id, json);
    },
    onEvent(l) { listeners.add(l); return () => listeners.delete(l); },
    close() { db.close(); },
  };
}
