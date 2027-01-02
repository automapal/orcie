// #1662 slice 2 [automapal-orcie-be-2]: core's chat-channel rows (docs/design/d1662-chat-channels.md §3, §5, §6): the owner's
// tenant lists, bindings and their sender rules and sealed secrets, the dedupe keys (hashes only), the thread routes and the bad
// pairing codes. Vendor tenant/group ids live only in the bindings and routes; sender ids, event and message ids only as hashes.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_CHAT_CHANNEL_LIMITS as L } from "@orcie/contract";
import { beginSetup } from "./sqlite-setup.js";
import { derive } from "./server-key.js";
import { openSecret, sealSecret } from "./sqlite-vault.js";
import type { ChannelBindingFiles, ChannelBindingRow, ChannelBrokenReason, ChannelReserve, ChannelSenderRule, ChannelStore } from "../ports.js";

/** The one way a binding's secret slot is sealed and opened ([automapal-orcie-be-2]): the owner's secret route seals and
 * `channel.reply`'s fetch opens with the same derived key and namespace, so the two can't drift. */
export const CHANNEL_SECRET_PURPOSE = "channel-secrets";
export const sealChannelSecret = (serverKey: Buffer, bindingId: string, slot: string, value: string): string =>
  sealSecret(derive(serverKey, CHANNEL_SECRET_PURPOSE), `channel:${bindingId}`, slot, value);
/** Throws if the sealed value is not this binding's slot (wrong key, binding or slot). */
export const openChannelSecret = (serverKey: Buffer, bindingId: string, slot: string, sealed: string): string =>
  openSecret(derive(serverKey, CHANNEL_SECRET_PURPOSE), `channel:${bindingId}`, slot, sealed);

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** The bindings table as #2035 left it: `conversation_id` and `agent_id` may be NULL (a `room` binding only, §15.1). */
const BINDINGS = (name: string) => `${name} (workspace_id TEXT NOT NULL, binding_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      channel_id TEXT NOT NULL, tenant TEXT, group_id TEXT, group_label TEXT NOT NULL, conversation_id TEXT, agent_id TEXT,
      grant_kind TEXT NOT NULL, senders TEXT NOT NULL, state TEXT NOT NULL, broken_reason TEXT, created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL, revoked_at INTEGER, revoked_by TEXT, pair_hash TEXT, pair_expires_at INTEGER, hook_hash TEXT,
      last_delivery_at INTEGER, files TEXT, mode TEXT NOT NULL DEFAULT 'agent' CHECK (mode IN ('agent','room')), agent_ids TEXT, reach TEXT,
      PRIMARY KEY (workspace_id, binding_id))`;

type BRow = {
  binding_id: string; plugin_id: string; channel_id: string; tenant: string | null; group_id: string | null; group_label: string;
  conversation_id: string | null; agent_id: string | null; grant_kind: string; senders: string; state: string; broken_reason: string | null;
  created_by: string; created_at: number | bigint; revoked_at: number | bigint | null; revoked_by: string | null;
  pair_expires_at: number | bigint | null; hook_hash: string | null; last_delivery_at: number | bigint | null; files: string | null;
  mode: string; agent_ids: string | null;
  reach: string | null; cloud_provider: string | null; cloud_space: string | null; binding_ref: string | null;
};
type SRow = { rule_id: string; sender_hash: string; rule: string; label: string; created_by: string; created_at: number | bigint };

export function openSqliteChannels(dataDir: string, workspaceId: string): ChannelStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS channel_tenants (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, tenant TEXT NOT NULL,
      PRIMARY KEY (workspace_id, plugin_id, tenant));
    CREATE TABLE IF NOT EXISTS ${BINDINGS("channel_bindings")};
    CREATE TABLE IF NOT EXISTS channel_senders (workspace_id TEXT NOT NULL, binding_id TEXT NOT NULL, rule_id TEXT NOT NULL,
      sender_hash TEXT NOT NULL, rule TEXT NOT NULL, label TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, binding_id, sender_hash));
    CREATE TABLE IF NOT EXISTS channel_secrets (workspace_id TEXT NOT NULL, binding_id TEXT NOT NULL, slot TEXT NOT NULL, sealed TEXT NOT NULL,
      PRIMARY KEY (workspace_id, binding_id, slot));
    CREATE TABLE IF NOT EXISTS channel_events (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, binding_id TEXT NOT NULL,
      kind TEXT NOT NULL, key_hash TEXT NOT NULL, seq INTEGER, thread_seq INTEGER, created_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, binding_id, kind, key_hash));
    CREATE INDEX IF NOT EXISTS channel_events_install ON channel_events (workspace_id, plugin_id);
    CREATE TABLE IF NOT EXISTS channel_routes (workspace_id TEXT NOT NULL, binding_id TEXT NOT NULL, thread_seq INTEGER NOT NULL,
      group_id TEXT NOT NULL, root_message_id TEXT NOT NULL, last_message_id TEXT NOT NULL, PRIMARY KEY (workspace_id, binding_id, thread_seq));
    CREATE TABLE IF NOT EXISTS channel_pair_fails (workspace_id TEXT NOT NULL, plugin_id TEXT NOT NULL, at INTEGER NOT NULL);
  `);
  // #1794 §9 [automapal-orcie-be-4]: the binding's file settings (JSON); older rows have none and take the defaults.
  const hasCol = (name: string) => (db.prepare("PRAGMA table_info(channel_bindings)").all() as Array<{ name: string }>).some((c) => c.name === name);
  if (!hasCol("files")) db.exec("ALTER TABLE channel_bindings ADD COLUMN files TEXT");
  // #2035 §15.1 [automapal-orcie-be]: a table made before #2035 has NOT NULL room and agent and no mode; SQLite can't relax a
  // column, so copy it. Its rows become `agent` bindings (choice 15). The check runs again inside the write lock, so two stores
  // opening at once copy it once.
  if (!hasCol("mode")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!hasCol("mode")) {
        const old = "workspace_id, binding_id, plugin_id, channel_id, tenant, group_id, group_label, conversation_id, agent_id, grant_kind, senders, "
          + "state, broken_reason, created_by, created_at, revoked_at, revoked_by, pair_hash, pair_expires_at, hook_hash, last_delivery_at, files";
        db.exec(`DROP INDEX IF EXISTS channel_bindings_live; DROP INDEX IF EXISTS channel_bindings_conv;
          CREATE TABLE ${BINDINGS("channel_bindings_d2035")};
          INSERT INTO channel_bindings_d2035 (${old}, mode) SELECT ${old}, 'agent' FROM channel_bindings;
          DROP TABLE channel_bindings;
          ALTER TABLE channel_bindings_d2035 RENAME TO channel_bindings;`);
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  // Q159 (#2038 §6.2) [automapal-orcie-fe-2]: a cloud binding's reach, provider, space and binding_ref; older rows read as `own`.
  for (const c of ["reach", "cloud_provider", "cloud_space", "binding_ref"]) if (!hasCol(c)) db.exec(`ALTER TABLE channel_bindings ADD COLUMN ${c} TEXT`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS channel_bindings_pair ON channel_bindings (workspace_id, pair_hash) WHERE pair_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS channel_bindings_ref ON channel_bindings (workspace_id, binding_ref) WHERE binding_ref IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS channel_bindings_live ON channel_bindings (workspace_id, plugin_id, channel_id, tenant, group_id)
      WHERE state IN ('pairing', 'on');
    CREATE INDEX IF NOT EXISTS channel_bindings_conv ON channel_bindings (workspace_id, conversation_id);
    CREATE UNIQUE INDEX IF NOT EXISTS channel_bindings_room ON channel_bindings (workspace_id, conversation_id) WHERE mode = 'room';
  `);
  setupDone();
  const cols = "binding_id, plugin_id, channel_id, tenant, group_id, group_label, conversation_id, agent_id, grant_kind, senders, state, "
    + "broken_reason, created_by, created_at, revoked_at, revoked_by, pair_expires_at, hook_hash, last_delivery_at, files, mode, agent_ids, "
    + "reach, cloud_provider, cloud_space, binding_ref";
  const q = {
    tenants: db.prepare("SELECT tenant FROM channel_tenants WHERE workspace_id=? AND plugin_id=? ORDER BY tenant"),
    dropTenants: db.prepare("DELETE FROM channel_tenants WHERE workspace_id=? AND plugin_id=?"),
    addTenant: db.prepare("INSERT OR IGNORE INTO channel_tenants (workspace_id, plugin_id, tenant) VALUES (?,?,?)"),
    insert: db.prepare(`INSERT INTO channel_bindings (workspace_id, ${cols}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    get: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND plugin_id=? AND binding_id=?`),
    byId: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND binding_id=?`),
    list: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND plugin_id=? ORDER BY created_at, rowid`),
    inConv: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND conversation_id=? ORDER BY created_at, rowid`),
    withAgent: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND agent_id=? AND state IN ('pairing','on') ORDER BY created_at, rowid`),
    setPair: db.prepare("UPDATE channel_bindings SET pair_hash=?, pair_expires_at=? WHERE workspace_id=? AND binding_id=? AND state='pairing'"),
    byPair: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND plugin_id=? AND pair_hash=? AND state='pairing'`),
    byPairAny: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND pair_hash=? AND state='pairing'`),
    byRef: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND binding_ref=? ORDER BY created_at DESC, rowid DESC LIMIT 1`),
    cloudCodes: db.prepare("SELECT COUNT(*) AS n FROM channel_bindings WHERE workspace_id=? AND reach='cloud' AND state='pairing' AND pair_hash IS NOT NULL AND pair_expires_at>?"),
    cloudOn: db.prepare("SELECT COUNT(*) AS n FROM channel_bindings WHERE workspace_id=? AND reach='cloud' AND state='on'"),
    pair: db.prepare("UPDATE channel_bindings SET tenant=?, group_id=?, group_label=COALESCE(?, group_label), state='on', pair_hash=NULL, "
      + "pair_expires_at=NULL, conversation_id=COALESCE(?, conversation_id), agent_id=COALESCE(?, agent_id), reach=? WHERE workspace_id=? AND binding_id=? AND state='pairing'"),
    find: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND plugin_id=? AND channel_id=? AND tenant=? AND group_id=? `
      + "ORDER BY CASE WHEN state='revoked' THEN 1 ELSE 0 END, created_at DESC, rowid DESC LIMIT 1"),
    hook: db.prepare("UPDATE channel_bindings SET hook_hash=? WHERE workspace_id=? AND binding_id=?"),
    byHook: db.prepare(`SELECT ${cols} FROM channel_bindings WHERE workspace_id=? AND plugin_id=? AND hook_hash=?`),
    revoke: db.prepare("UPDATE channel_bindings SET state='revoked', revoked_at=?, revoked_by=?, pair_hash=NULL, pair_expires_at=NULL, "
      + "hook_hash=NULL WHERE workspace_id=? AND binding_id=? AND state<>'revoked'"),
    dropSecrets: db.prepare("DELETE FROM channel_secrets WHERE workspace_id=? AND binding_id=?"),
    dropEvents: db.prepare("DELETE FROM channel_events WHERE workspace_id=? AND binding_id=?"),
    dropRoutes: db.prepare("DELETE FROM channel_routes WHERE workspace_id=? AND binding_id=?"),
    dropSenders: db.prepare("DELETE FROM channel_senders WHERE workspace_id=? AND binding_id=?"),
    dropBindings: db.prepare("DELETE FROM channel_bindings WHERE workspace_id=? AND plugin_id=?"),
    dropFails: db.prepare("DELETE FROM channel_pair_fails WHERE workspace_id=? AND plugin_id=?"),
    putSecret: db.prepare("INSERT INTO channel_secrets (workspace_id, binding_id, slot, sealed) VALUES (?,?,?,?) "
      + "ON CONFLICT (workspace_id, binding_id, slot) DO UPDATE SET sealed=excluded.sealed"),
    delSecret: db.prepare("DELETE FROM channel_secrets WHERE workspace_id=? AND binding_id=? AND slot=?"),
    secret: db.prepare("SELECT sealed FROM channel_secrets WHERE workspace_id=? AND binding_id=? AND slot=?"),
    slots: db.prepare("SELECT slot FROM channel_secrets WHERE workspace_id=? AND binding_id=? ORDER BY slot"),
    rules: db.prepare("SELECT rule_id, sender_hash, rule, label, created_by, created_at FROM channel_senders WHERE workspace_id=? AND binding_id=? ORDER BY created_at, rowid"),
    rule: db.prepare("SELECT rule_id, sender_hash, rule, label, created_by, created_at FROM channel_senders WHERE workspace_id=? AND binding_id=? AND sender_hash=?"),
    ruleById: db.prepare("SELECT rule_id, sender_hash, rule, label, created_by, created_at FROM channel_senders WHERE workspace_id=? AND binding_id=? AND rule_id=?"),
    putRule: db.prepare("INSERT INTO channel_senders (workspace_id, binding_id, rule_id, sender_hash, rule, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?) "
      + "ON CONFLICT (workspace_id, binding_id, sender_hash) DO UPDATE SET rule_id=excluded.rule_id, rule=excluded.rule, label=excluded.label, "
      + "created_by=excluded.created_by, created_at=excluded.created_at"),
    delRule: db.prepare("DELETE FROM channel_senders WHERE workspace_id=? AND binding_id=? AND rule_id=?"),
    fails: db.prepare("SELECT at FROM channel_pair_fails WHERE workspace_id=? AND plugin_id=? AND at>? ORDER BY at"),
    addFail: db.prepare("INSERT INTO channel_pair_fails (workspace_id, plugin_id, at) VALUES (?,?,?)"),
    live: db.prepare("SELECT seq, thread_seq FROM channel_events WHERE workspace_id=? AND binding_id=? AND "
      + "((kind='event' AND key_hash=? AND created_at>?) OR (kind='message' AND key_hash=? AND created_at>?)) "
      + "ORDER BY CASE WHEN seq IS NULL THEN 1 ELSE 0 END LIMIT 1"),
    rows: db.prepare("SELECT COUNT(*) AS n FROM channel_events WHERE workspace_id=? AND plugin_id=?"),
    putKey: db.prepare("INSERT OR REPLACE INTO channel_events (workspace_id, plugin_id, binding_id, kind, key_hash, seq, thread_seq, created_at) VALUES (?,?,?,?,?,NULL,NULL,?)"),
    settle: db.prepare("UPDATE channel_events SET seq=?, thread_seq=? WHERE workspace_id=? AND binding_id=? AND kind=? AND key_hash=? AND seq IS NULL"),
    unreserve: db.prepare("DELETE FROM channel_events WHERE workspace_id=? AND binding_id=? AND kind=? AND key_hash=? AND seq IS NULL"),
    msgThread: db.prepare("SELECT thread_seq FROM channel_events WHERE workspace_id=? AND binding_id=? AND kind='message' AND key_hash=? "
      + "AND created_at>? AND thread_seq IS NOT NULL"),
    addRoute: db.prepare("INSERT INTO channel_routes (workspace_id, binding_id, thread_seq, group_id, root_message_id, last_message_id) VALUES (?,?,?,?,?,?) "
      + "ON CONFLICT (workspace_id, binding_id, thread_seq) DO UPDATE SET last_message_id=excluded.last_message_id"),
    route: db.prepare("SELECT group_id, last_message_id FROM channel_routes WHERE workspace_id=? AND binding_id=? AND thread_seq=?"),
    sweepEvents: db.prepare("DELETE FROM channel_events WHERE workspace_id=? AND ((kind='event' AND created_at<=?) OR (kind='message' AND created_at<=?))"),
    sweepFails: db.prepare("DELETE FROM channel_pair_fails WHERE workspace_id=? AND at<=?"),
  };
  const n = (v: number | bigint | null): number | undefined => (v === null ? undefined : Number(v));
  const row = (r: BRow): ChannelBindingRow => ({
    bindingId: r.binding_id, pluginId: r.plugin_id, channelId: r.channel_id,
    ...(r.tenant !== null ? { tenant: r.tenant } : {}), ...(r.group_id !== null ? { group: r.group_id } : {}),
    groupLabel: r.group_label, ...(r.conversation_id !== null ? { conversationId: r.conversation_id } : {}),
    ...(r.agent_id !== null ? { agentId: r.agent_id } : {}), mode: r.mode === "room" ? "room" : "agent",
    ...(r.agent_ids !== null ? { agentIds: JSON.parse(r.agent_ids) as string[] } : {}),
    grant: r.grant_kind as ChannelBindingRow["grant"], senders: r.senders as ChannelBindingRow["senders"], state: r.state as ChannelBindingRow["state"],
    ...(r.broken_reason !== null ? { brokenReason: r.broken_reason as ChannelBrokenReason } : {}),
    createdBy: r.created_by, createdAt: Number(r.created_at),
    ...(r.revoked_at !== null ? { revokedAt: Number(r.revoked_at) } : {}), ...(r.revoked_by !== null ? { revokedBy: r.revoked_by } : {}),
    ...(r.pair_expires_at !== null ? { pairExpiresAt: Number(r.pair_expires_at) } : {}),
    hasHookKey: r.hook_hash !== null, ...(r.last_delivery_at !== null ? { lastDeliveryAt: Number(r.last_delivery_at) } : {}),
    ...(r.files !== null ? { files: JSON.parse(r.files) as ChannelBindingFiles } : {}),
    ...(r.reach === "cloud" || r.reach === "own" ? { reach: r.reach } : {}), ...(r.cloud_provider !== null ? { cloudProvider: r.cloud_provider } : {}),
    ...(r.cloud_space !== null ? { cloudSpace: r.cloud_space } : {}), ...(r.binding_ref !== null ? { bindingRef: r.binding_ref } : {}),
  });
  const one = (r: unknown) => (r ? row(r as BRow) : undefined);
  const rule = (r: SRow): ChannelSenderRule => ({ ruleId: r.rule_id, senderHash: r.sender_hash, rule: r.rule as "allow" | "block", label: r.label, createdBy: r.created_by, createdAt: Number(r.created_at) });
  const unique = (e: unknown) => /UNIQUE constraint failed/.test(String((e as Error)?.message));
  const txn = <T>(f: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try { const v = f(); db.exec("COMMIT"); return v; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return {
    tenants: (pid) => (q.tenants.all(workspaceId, pid) as Array<{ tenant: string }>).map((r) => r.tenant),
    setTenants: (pid, list) => txn(() => { q.dropTenants.run(workspaceId, pid); for (const t of list) q.addTenant.run(workspaceId, pid, t); }),
    create: (b) => {
      try {
        q.insert.run(workspaceId, b.bindingId, b.pluginId, b.channelId, b.tenant ?? null, b.group ?? null, b.groupLabel, b.conversationId ?? null, b.agentId ?? null,
          b.grant, b.senders, b.state, b.brokenReason ?? null, b.createdBy, b.createdAt, b.revokedAt ?? null, b.revokedBy ?? null,
          b.pairExpiresAt ?? null, null, b.lastDeliveryAt ?? null, b.files ? JSON.stringify(b.files) : null,
          b.mode ?? "agent", b.agentIds ? JSON.stringify(b.agentIds) : null,
          b.reach ?? null, b.cloudProvider ?? null, b.cloudSpace ?? null, b.bindingRef ?? null);
        return "ok";
      } catch (e) { if (unique(e)) return "group_bound"; throw e; }
    },
    get: (pid, bid) => one(q.get.get(workspaceId, pid, bid)),
    byId: (bid) => one(q.byId.get(workspaceId, bid)),
    list: (pid) => (q.list.all(workspaceId, pid) as BRow[]).map(row),
    inConversation: (cid) => (q.inConv.all(workspaceId, cid) as BRow[]).map(row),
    withAgent: (aid) => (q.withAgent.all(workspaceId, aid) as BRow[]).map(row),
    setPairCode: (bid, hash, exp) => { q.setPair.run(hash, exp, workspaceId, bid); },
    byPairCode: (pid, hash) => one(q.byPair.get(workspaceId, pid, hash)),
    byPairCodeAny: (hash) => one(q.byPairAny.get(workspaceId, hash)),
    byBindingRef: (ref) => one(q.byRef.get(workspaceId, ref)),
    cloudLive: (at) => ({
      codes: Number((q.cloudCodes.get(workspaceId, at) as { n: number }).n),
      on: Number((q.cloudOn.get(workspaceId) as { n: number }).n),
    }),
    pair: (bid, tenant, group, label, room, reach) => {
      try { return Number(q.pair.run(tenant, group, label ?? null, room?.conversationId ?? null, room?.agentId ?? null, reach ?? null, workspaceId, bid).changes) === 1 ? "ok" : "group_bound"; }
      catch (e) { if (unique(e)) return "group_bound"; throw e; }
    },
    find: (pid, cid, tenant, group) => one(q.find.get(workspaceId, pid, cid, tenant, group)),
    update: (bid, p) => {
      const sets: string[] = []; const vals: Array<string | number | null> = [];
      const put = (col: string, v: string | number | null) => { sets.push(`${col}=?`); vals.push(v); };
      if (p.groupLabel !== undefined) put("group_label", p.groupLabel);
      if (p.agentId !== undefined) put("agent_id", p.agentId);
      if (p.grant !== undefined) put("grant_kind", p.grant);
      if (p.senders !== undefined) put("senders", p.senders);
      if (p.state !== undefined) put("state", p.state);
      if (p.brokenReason !== undefined) put("broken_reason", p.brokenReason);
      if (p.lastDeliveryAt !== undefined) put("last_delivery_at", p.lastDeliveryAt);
      if (p.files !== undefined) put("files", JSON.stringify(p.files));
      if (p.cloudSpace !== undefined) put("cloud_space", p.cloudSpace);
      if (p.bindingRef !== undefined) put("binding_ref", p.bindingRef);
      if (!sets.length) return;
      // Never touches a revoked row: revoked is final (§9).
      db.prepare(`UPDATE channel_bindings SET ${sets.join(", ")} WHERE workspace_id=? AND binding_id=? AND state<>'revoked'`).run(...vals, workspaceId, bid);
    },
    setHookKey: (bid, hash) => { q.hook.run(hash ?? null, workspaceId, bid); },
    byHookKey: (pid, hash) => one(q.byHook.get(workspaceId, pid, hash)),
    revoke: (bid, by, at) => txn(() => {
      if (Number(q.revoke.run(at, by, workspaceId, bid).changes) !== 1) return false;
      for (const s of [q.dropSecrets, q.dropEvents, q.dropRoutes, q.dropSenders]) s.run(workspaceId, bid);
      return true;
    }),
    drop: (pid) => txn(() => {
      for (const b of q.list.all(workspaceId, pid) as BRow[]) for (const s of [q.dropSecrets, q.dropEvents, q.dropRoutes, q.dropSenders]) s.run(workspaceId, b.binding_id);
      q.dropBindings.run(workspaceId, pid); q.dropTenants.run(workspaceId, pid); q.dropFails.run(workspaceId, pid);
    }),
    setSecret: (bid, slot, sealed) => { if (sealed === undefined) q.delSecret.run(workspaceId, bid, slot); else q.putSecret.run(workspaceId, bid, slot, sealed); },
    secret: (bid, slot) => (q.secret.get(workspaceId, bid, slot) as { sealed: string } | undefined)?.sealed,
    secretSlots: (bid) => (q.slots.all(workspaceId, bid) as Array<{ slot: string }>).map((r) => r.slot),
    rules: (bid) => (q.rules.all(workspaceId, bid) as SRow[]).map(rule),
    rule: (bid, hash) => { const r = q.rule.get(workspaceId, bid, hash) as SRow | undefined; return r ? rule(r) : undefined; },
    setRule: (bid, r) => { q.putRule.run(workspaceId, bid, r.ruleId, r.senderHash, r.rule, r.label, r.createdBy, r.createdAt); },
    dropRule: (bid, ruleId) => {
      const r = q.ruleById.get(workspaceId, bid, ruleId) as SRow | undefined;
      if (!r) return undefined;
      q.delRule.run(workspaceId, bid, ruleId);
      return rule(r);
    },
    pairFails: (pid, since) => (q.fails.all(workspaceId, pid, since) as Array<{ at: number | bigint }>).map((r) => Number(r.at)),
    addPairFail: (pid, at) => { q.addFail.run(workspaceId, pid, at); },
    // §5: the duplicate check, the cap and the write in one transaction, so a second connection can't slip a copy in between.
    reserve: (pid, bid, keys, now, cap): ChannelReserve => txn(() => {
      const hit = q.live.get(workspaceId, bid, keys.event, now - L.eventKeyTtlMs, keys.message, now - L.messageKeyTtlMs) as
        { seq: number | bigint | null; thread_seq: number | bigint | null } | undefined;
      if (hit) return hit.seq === null ? { kind: "pending" } : { kind: "dup", seq: Number(hit.seq), threadSeq: n(hit.thread_seq) ?? Number(hit.seq) };
      if (Number((q.rows.get(workspaceId, pid) as { n: number | bigint }).n) + 2 > cap) return { kind: "full" };
      q.putKey.run(workspaceId, pid, bid, "event", keys.event, now);
      q.putKey.run(workspaceId, pid, bid, "message", keys.message, now);
      return { kind: "new" };
    }),
    settle: (bid, keys, seq, threadSeq) => txn(() => {
      q.settle.run(seq, threadSeq, workspaceId, bid, "event", keys.event);
      q.settle.run(seq, threadSeq, workspaceId, bid, "message", keys.message);
    }),
    unreserve: (bid, keys) => txn(() => {
      q.unreserve.run(workspaceId, bid, "event", keys.event);
      q.unreserve.run(workspaceId, bid, "message", keys.message);
    }),
    messageThread: (bid, hash, since) => n((q.msgThread.get(workspaceId, bid, hash, since) as { thread_seq: number | bigint | null } | undefined)?.thread_seq ?? null),
    addRoute: (bid, threadSeq, group, root, last) => { q.addRoute.run(workspaceId, bid, threadSeq, group, root, last); },
    route: (bid, threadSeq) => {
      const r = q.route.get(workspaceId, bid, threadSeq) as { group_id: string; last_message_id: string } | undefined;
      return r ? { group: r.group_id, lastMessage: r.last_message_id } : undefined;
    },
    sweep: (now) => {
      q.sweepEvents.run(workspaceId, now - L.eventKeyTtlMs, now - L.messageKeyTtlMs);
      q.sweepFails.run(workspaceId, now - L.pairBadWindowMs - L.pairLockMs);
    },
    close: () => db.close(),
  };
}
