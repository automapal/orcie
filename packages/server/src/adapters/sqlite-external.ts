// External agents' tokens and deny lists (spec 07.5). Only the SHA-256 of a token is stored; the token itself is shown once.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { EXTERNAL_CLIENT, EXTERNAL_DEVICE_LIMITS, EXTERNAL_LIMITS, compareExternalVersions, type ExternalOfflineReason, type MessageStep } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface ExternalStore {
  /** A new token for the agent (replacing any older one, which stops at once). Returns the token, to be shown once. */
  issue(agentId: string, now: Date): string;
  /** Also marks the agent's devices offline with reason token_revoked (#1661), as `issue` does when it replaces a token. */
  revoke(agentId: string, now?: Date): boolean;
  hasToken(agentId: string): boolean;
  /** The agent a token belongs to, or undefined. */
  agentFor(token: string): string | undefined;
  /** The text holds a token that is live now (any agent's). Tokens have a fixed shape, so only candidates are hashed. */
  containsLiveToken(text: string): boolean;
  deny(agentId: string): string[];
  setDeny(agentId: string, ids: readonly string[]): void;
  touch(agentId: string, now: Date): void;
  lastSeen(agentId: string): string | undefined;
  /** BYO pairing: a single-use code for the agent (replacing any older one), kept only as a hash. Shown once, like `K7QM-2XPD`. */
  issueLinkCode(agentId: string, now: Date, ttlMs: number): { code: string; expiresAt: string };
  /** Spends the code: the agent it was made for, or undefined when wrong, used or expired. */
  redeemLinkCode(code: string, now: Date): string | undefined;
  /** When the agent's live code ends, or undefined when none is waiting. */
  pendingLink(agentId: string, now: Date): string | undefined;
  /** Records that the agent paired with a code just now (a token rotation by the owner is not a link). */
  markLinked(agentId: string, now: Date): void;
  /** When the agent last paired with a code. */
  linkedAt(agentId: string): string | undefined;
  /** byo-agents §9.2: the agent's open claim on the conversation (lapsed or not), or undefined. */
  openClaim(agentId: string, conversationId: string): Claim | undefined;
  /** byo-agents §9.7: with `now`, a done claim older than EXTERNAL_LIMITS.claimKeepDays is undefined (as if pruned). */
  getClaim(claimId: string, now?: Date): Claim | undefined;
  /**
   * A new open claim with 128 random bits as its id. Prunes done claims older than EXTERNAL_LIMITS.claimKeepDays (§9.7).
   * `taskId`: the Orcie task the agent runs (§9.4 createdBy set), kept for GET /x/v1/claims?taskId=.
   */
  createClaim(agentId: string, conversationId: string, upto: number, expiresAt: string, now: Date, taskId?: string, startedBy?: string): Claim;
  /** byo-agents §9.5 assigner wake [automapal-orcie-be-4]: the claim whose reply is message `seq` of the conversation, if kept. */
  claimByPosted?(conversationId: string, seq: number): { agentId: string; startedBy?: string } | undefined;
  /** A new expiry for an open claim; `waiting` (§9.7) sets or clears waiting_session. */
  renewClaim(claimId: string, expiresAt: string, waiting?: boolean, now?: Date): void;
  /** byo-agents §9.7: the agent's claims for one task, newest first, done ones within claimKeepDays, at most `limit`. */
  listClaims(agentId: string, taskId: string, now: Date, limit: number): Claim[];
  /** A lapsed claim offered again (same id and upto): a new expiry, and the dead turn's steps are dropped. */
  reofferClaim(claimId: string, expiresAt: string, now?: Date): void;
  /**
   * byo-agents §9.5 stall guard [automapal-orcie-be-4]: open claims not past their expiry. Progress (progressAt) is the claim, a
   * reoffer, a step, or a renewal that changed waiting_session; a renewal alone is not progress.
   */
  liveOpenClaims(now: Date): Claim[];
  /** Marks an open claim stalled; false when it already was (or is not open), so the sweep posts one line per stall. */
  markStalled(claimId: string, now: Date): boolean;
  /** Drops an open claim without reading anything (the turn failed before any reply). */
  releaseClaim(claimId: string): void;
  /** #1659 §9 [automapal-orcie-be]: the requester lost talk. The claim stays open; its next renewal or reply is told to stop (409 revoked). */
  revokeClaim(claimId: string): void;
  /** #1659 §9: queued items (by seq) taken out of the agent's work; never handed out again. Returns how many were newly withdrawn. */
  withdraw(agentId: string, conversationId: string, seqs: readonly number[], reason: "revoked", now: Date): number;
  /** The seqs withdrawn from the agent's work in the conversation. */
  withdrawnSeqs(agentId: string, conversationId: string): Set<number>;
  /** Marks the claim done, keeping what the reply returned (JSON, or null) so a repeat returns the same. */
  finishClaim(claimId: string, posted: string | null, now: Date): void;
  /**
   * byo-agents §9.3: records a step on an open claim. The same `step` replaces its row in place (first-call order kept); a new one
   * past EXTERNAL_LIMITS.stepsPerClaim is "full". "closed" when the claim is not open.
   */
  addStep(claimId: string, step: MessageStep, now?: Date): "ok" | "full" | "closed";
  /** The open or done claim's steps, oldest first (empty once finished with no reply). */
  steps(claimId: string): MessageStep[];
  /**
   * #1661 [automapal-orcie-be-2] (d1661-external-registry.md §3, §4): records a hello, idempotent by (agent, deviceId). A new device
   * past EXTERNAL_DEVICE_LIMITS.maxDevices replaces the agent's oldest offline one, or is "full" when all are online. `refused`
   * (426) keeps the row offline with reason upgrade_required; otherwise any offline reason is cleared. Sessions are replaced.
   */
  hello(agentId: string, dev: DeviceHello, now: Date, refused: boolean): "ok" | "full";
  /** Marks the agent's device offline (client_exit or upgrading). False when the agent has no such device. */
  bye(agentId: string, deviceId: string, reason: "exit" | "upgrade", now: Date): boolean;
  /** A call carried X-Orcie-Device: last seen now, written at most once per seenWriteMs (kept in memory between writes). False when unknown. */
  seen(agentId: string, deviceId: string, now: Date): boolean;
  /** A claim with the header: the device's session for that conversation (or its all-conversations one) gets lastClaimAt. */
  markClaim(agentId: string, deviceId: string, conversationId: string, now: Date): void;
  /** The agent's devices, newest seen first, with the state worked out at `now`; `unregistered` when it calls with no device. */
  registry(agentId: string, now: Date, recommendedVersion?: string): { devices: DeviceRecord[]; unregistered?: { lastSeenAt: string } };
  /** Lay-off: the agent's devices and their sessions go. */
  deleteDevices(agentId: string): void;
  /** Deletes devices not seen for pruneOfflineMs, with their sessions. Also run lazily once per UTC day by hello and registry. */
  pruneDevices(now: Date): number;
  /** Test only: how many last-seen writes `seen` made. */
  seenWrites(): number;
}

export interface DeviceHello {
  readonly id: string; readonly name: string; readonly clientVersion: string;
  readonly adapters: readonly { readonly name: string; readonly output: string }[];
  readonly capabilities: readonly string[];
  /** Empty: one session, all conversations (stored with conversationId null). */
  readonly sessions: readonly { readonly conversationId: string; readonly adapter: string }[];
}
export interface DeviceRecord {
  readonly deviceId: string; readonly agentId: string; readonly name: string; readonly clientVersion: string; readonly updateAvailable: boolean;
  readonly adapters: { name: string; output: string }[]; readonly capabilities: string[];
  readonly firstSeenAt: string; readonly lastSeenAt: string; readonly lastHelloAt: string | null;
  readonly state: "online" | "offline"; readonly offlineReason?: ExternalOfflineReason;
  readonly sessions: { conversationId: string | null; adapter: string; lastClaimAt: string | null }[];
}
type DeviceRow = { id: string; agent_id: string; name: string; client_version: string; adapters_json: string; capabilities_json: string; first_seen_at: string; last_seen_at: string; last_hello_at: string | null; offline_reason: string | null };

/** #1661 §3.4: online when seen within onlineMs and no offline event since the last hello; worked out when read, with no timer. */
export function deviceState(lastSeenMs: number, offlineReason: string | null, now: Date): { state: "online" | "offline"; offlineReason?: ExternalOfflineReason } {
  if (offlineReason) return { state: "offline", offlineReason: offlineReason as ExternalOfflineReason };
  return now.getTime() - lastSeenMs < EXTERNAL_DEVICE_LIMITS.onlineMs ? { state: "online" } : { state: "offline", offlineReason: "timeout" };
}
const jsonArray = <T>(s: string): T[] => { try { const v = JSON.parse(s) as unknown; return Array.isArray(v) ? v as T[] : []; } catch { return []; } };

export interface Claim {
  readonly claimId: string; readonly agentId: string; readonly conversationId: string; readonly upto: number;
  readonly expiresAt: string; readonly state: "open" | "done"; readonly posted: string | null;
  /** byo-agents §9.7 [automapal-orcie-be-4]. */
  readonly taskId?: string; readonly waiting: boolean;
  /** #1659 §9 [automapal-orcie-be]: the requester no longer talks to the agent; the claim's work is to stop. */
  readonly revoked?: true;
  /** byo-agents §9.7 [automapal-orcie-be-4]: the status card's times, set by the server. When the claim was made (absent on a
   *  claim made before 1782), the step the last progress call named and when that step first appeared under the claim. */
  readonly createdAt?: string; readonly step?: string; readonly stepAt?: string;
  /** byo-agents §9.5 stall guard [automapal-orcie-be-4]: the last progress, and when the sweep marked the claim stalled (cleared by progress). */
  readonly progressAt?: string; readonly stalledAt?: string;
  /** byo-agents §9.5 assigner wake [automapal-orcie-be-4]: the person or agent whose post started the claim's work, when known. */
  readonly startedBy?: string;
}
type ClaimRow = { claim_id: string; agent_id: string; conversation_id: string; upto: number; expires_at: string; state: "open" | "done"; posted: string | null; task_id: string | null; waiting: number | null; created_at?: string | null; last_step?: string | null; step_starts?: string | null; progress_at?: string | null; stalled_at?: string | null; started_by?: string | null; revoked?: number | null };
/** step_starts: [[step, iso]] pairs (a list, not an object, since step names come from the agent). */
const startsOf = (json: string | null): [string, string][] => {
  try { const v = JSON.parse(json ?? "[]") as unknown; return Array.isArray(v) ? v.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string") : []; } catch { return []; }
};
/** The last-named step and its first time, from step_starts; nothing when the steps were dropped. */
const stepOf = (r: ClaimRow): { step?: string; stepAt?: string } => {
  if (!r.last_step || !r.step_starts) return {};
  const at = startsOf(r.step_starts).find(([n]) => n === r.last_step)?.[1];
  return at ? { step: r.last_step, stepAt: at } : {};
};
const claimOf = (r: ClaimRow | undefined): Claim | undefined => r && {
  claimId: r.claim_id, agentId: r.agent_id, conversationId: r.conversation_id, upto: Number(r.upto), expiresAt: r.expires_at, state: r.state, posted: r.posted,
  ...(r.task_id ? { taskId: r.task_id } : {}), /* a done claim is "done" whatever this says (claimView) */ waiting: !!r.waiting,
  ...(r.created_at ? { createdAt: r.created_at } : {}), ...stepOf(r),
  ...(r.progress_at ? { progressAt: r.progress_at } : {}), ...(r.stalled_at ? { stalledAt: r.stalled_at } : {}),
  ...(r.started_by ? { startedBy: r.started_by } : {}), ...(r.revoked ? { revoked: true as const } : {}),
};
/** §9.7: done_at before this is past claimKeepDays. */
const keepFrom = (now: Date) => new Date(now.getTime() - EXTERNAL_LIMITS.claimKeepDays * 86_400_000).toISOString();

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const normCode = (c: string) => c.toUpperCase().replace(/[\s-]/g, "");

const hash = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

export function openSqliteExternal(dataDir: string, workspaceId: string): ExternalStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS external_agents (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, token_hash TEXT, deny TEXT NOT NULL DEFAULT '[]', issued_at TEXT, last_seen TEXT, PRIMARY KEY (workspace_id, agent_id));
    CREATE TABLE IF NOT EXISTS external_link_codes (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id));
    CREATE UNIQUE INDEX IF NOT EXISTS external_link_code_hash ON external_link_codes (code_hash);
    CREATE UNIQUE INDEX IF NOT EXISTS external_token ON external_agents (token_hash) WHERE token_hash IS NOT NULL;
    CREATE TABLE IF NOT EXISTS external_claims (workspace_id TEXT NOT NULL, claim_id TEXT NOT NULL PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, upto INTEGER NOT NULL, expires_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', posted TEXT, done_at TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS external_claim_open ON external_claims (workspace_id, agent_id, conversation_id) WHERE state = 'open';
    CREATE TABLE IF NOT EXISTS external_withdrawn (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, message_seq INTEGER NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (workspace_id, agent_id, conversation_id, message_seq));
    CREATE TABLE IF NOT EXISTS external_devices (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', client_version TEXT NOT NULL, adapters_json TEXT NOT NULL DEFAULT '[]', capabilities_json TEXT NOT NULL DEFAULT '[]', first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, last_hello_at TEXT, offline_reason TEXT, offline_at TEXT, PRIMARY KEY (workspace_id, agent_id, id));
    CREATE INDEX IF NOT EXISTS external_devices_seen ON external_devices (workspace_id, last_seen_at);
    CREATE TABLE IF NOT EXISTS external_device_sessions (workspace_id TEXT NOT NULL, agent_id TEXT NOT NULL, device_id TEXT NOT NULL, conversation_id TEXT NOT NULL, adapter TEXT NOT NULL, last_claim_at TEXT, PRIMARY KEY (workspace_id, agent_id, device_id, conversation_id));
  `);
  try { db.exec("ALTER TABLE external_agents ADD COLUMN linked_at TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN steps TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN revoked INTEGER"); } catch { /* already there */ }
  // byo-agents §9.7 [automapal-orcie-be-4]: the task a claim was made under, waiting_session, and creation order for ?taskId=.
  try { db.exec("ALTER TABLE external_claims ADD COLUMN task_id TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN created_at TEXT"); } catch { /* already there */ }
  // §9.7 card: the step the last progress call named, and when each step first appeared ([[step, iso]]); both go with the steps.
  try { db.exec("ALTER TABLE external_claims ADD COLUMN last_step TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN step_starts TEXT"); } catch { /* already there */ }
  // §9.5 stall guard [automapal-orcie-be-4]: the last progress and the stall mark.
  try { db.exec("ALTER TABLE external_claims ADD COLUMN progress_at TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN stalled_at TEXT"); } catch { /* already there */ }
  // §9.5 assigner wake [automapal-orcie-be-4]: who started the claim's work, and the seq of the message its reply posted.
  try { db.exec("ALTER TABLE external_claims ADD COLUMN started_by TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN posted_seq INTEGER"); } catch { /* already there */ }
  db.exec("CREATE INDEX IF NOT EXISTS external_claim_posted ON external_claims (workspace_id, conversation_id, posted_seq) WHERE posted_seq IS NOT NULL");
  db.exec("CREATE INDEX IF NOT EXISTS external_claim_task ON external_claims (workspace_id, agent_id, task_id) WHERE task_id IS NOT NULL");
  const q = (sql: string) => db.prepare(sql);
  const readSteps = (id: string): MessageStep[] => {
    const r = q("SELECT steps FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as { steps: string | null } | undefined;
    try { const v = JSON.parse(r?.steps ?? "[]") as unknown; return Array.isArray(v) ? v as MessageStep[] : []; } catch { return []; }
  };
  // #1661: the latest call per device, so a device is written at most once per seenWriteMs. Key: agent, newline, device.
  const seenMem = new Map<string, { written: number; latest: number }>();
  let writes = 0, prunedOn = "";
  const ALL = ""; // the session row of a device with no sessions[]: all conversations
  const markRevoked = (a: string, now: Date) => q("UPDATE external_devices SET offline_reason='token_revoked', offline_at=? WHERE workspace_id=? AND agent_id=?").run(now.toISOString(), workspaceId, a);
  const dropDevice = (a: string, id: string) => {
    q("DELETE FROM external_device_sessions WHERE workspace_id=? AND agent_id=? AND device_id=?").run(workspaceId, a, id);
    q("DELETE FROM external_devices WHERE workspace_id=? AND agent_id=? AND id=?").run(workspaceId, a, id);
    seenMem.delete(`${a}\n${id}`);
  };
  const lastSeenMs = (r: DeviceRow) => Math.max(Date.parse(r.last_seen_at), seenMem.get(`${r.agent_id}\n${r.id}`)?.latest ?? 0);
  const prune = (now: Date) => {
    const cutoff = new Date(now.getTime() - EXTERNAL_DEVICE_LIMITS.pruneOfflineMs).toISOString();
    const old = q("SELECT agent_id, id FROM external_devices WHERE workspace_id=? AND last_seen_at < ?").all(workspaceId, cutoff) as { agent_id: string; id: string }[];
    // A device seen since its last write (in memory only) is not old.
    const gone = old.filter((r) => (seenMem.get(`${r.agent_id}\n${r.id}`)?.latest ?? 0) < Date.parse(cutoff));
    for (const r of gone) dropDevice(r.agent_id, r.id);
    return gone.length;
  };
  const lazyPrune = (now: Date) => { const day = now.toISOString().slice(0, 10); if (prunedOn !== day) { prunedOn = day; prune(now); } };
  const ensure = (a: string) => q("INSERT OR IGNORE INTO external_agents (workspace_id, agent_id) VALUES (?,?)").run(workspaceId, a);
  setupDone();
  return {
    issue(a, now) {
      ensure(a);
      const t = `orx_${randomBytes(32).toString("base64url")}`;
      q("UPDATE external_agents SET token_hash=?, issued_at=? WHERE workspace_id=? AND agent_id=?").run(hash(t), now.toISOString(), workspaceId, a);
      markRevoked(a, now); // the old token stopped: its runners are offline until they say hello with the new one
      return t;
    },
    revoke(a, now = new Date()) {
      const done = Number(q("UPDATE external_agents SET token_hash=NULL WHERE workspace_id=? AND agent_id=? AND token_hash IS NOT NULL").run(workspaceId, a).changes) > 0;
      if (done) markRevoked(a, now);
      return done;
    },
    hasToken(a) { return !!(q("SELECT token_hash FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { token_hash: string | null } | undefined)?.token_hash; },
    agentFor(t) {
      if (typeof t !== "string" || t.length < 20 || t.length > 200) return undefined;
      return (q("SELECT agent_id FROM external_agents WHERE workspace_id=? AND token_hash=?").get(workspaceId, hash(t)) as { agent_id: string } | undefined)?.agent_id;
    },
    containsLiveToken(text) {
      for (const m of text.matchAll(/orx_[A-Za-z0-9_-]{43}/g)) if (this.agentFor(m[0])) return true;
      return false;
    },
    deny(a) {
      const r = q("SELECT deny FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { deny: string } | undefined;
      try { const v = JSON.parse(r?.deny ?? "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
    },
    setDeny(a, ids) { ensure(a); q("UPDATE external_agents SET deny=? WHERE workspace_id=? AND agent_id=?").run(JSON.stringify([...new Set(ids)]), workspaceId, a); },
    touch(a, now) { q("UPDATE external_agents SET last_seen=? WHERE workspace_id=? AND agent_id=?").run(now.toISOString(), workspaceId, a); },
    lastSeen(a) { return (q("SELECT last_seen FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { last_seen: string | null } | undefined)?.last_seen ?? undefined; },
    issueLinkCode(a, now, ttlMs) {
      let raw = "";
      for (const b of randomBytes(8)) raw += CODE_ALPHABET[b % CODE_ALPHABET.length]; // 31 does not divide 256: the bias is negligible for a 10-minute, rate-limited code
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      q("INSERT OR REPLACE INTO external_link_codes (workspace_id, agent_id, code_hash, expires_at) VALUES (?,?,?,?)").run(workspaceId, a, hash(raw), expiresAt);
      return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
    },
    redeemLinkCode(code, now) {
      if (typeof code !== "string" || code.length > 32) return undefined;
      const n = normCode(code);
      if (!/^[A-Z2-9]{8}$/.test(n)) return undefined;
      const h = hash(n);
      const r = q("SELECT agent_id, expires_at FROM external_link_codes WHERE workspace_id=? AND code_hash=?").get(workspaceId, h) as { agent_id: string; expires_at: string } | undefined;
      if (!r) return undefined;
      // Single use: the delete decides who wins if two redeems race.
      if (Number(q("DELETE FROM external_link_codes WHERE workspace_id=? AND code_hash=?").run(workspaceId, h).changes) !== 1) return undefined;
      return Date.parse(r.expires_at) > now.getTime() ? r.agent_id : undefined;
    },
    pendingLink(a, now) {
      const r = q("SELECT expires_at FROM external_link_codes WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { expires_at: string } | undefined;
      return r && Date.parse(r.expires_at) > now.getTime() ? r.expires_at : undefined;
    },
    markLinked(a, now) { ensure(a); q("UPDATE external_agents SET linked_at=? WHERE workspace_id=? AND agent_id=?").run(now.toISOString(), workspaceId, a); },
    linkedAt(a) { return (q("SELECT linked_at FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { linked_at: string | null } | undefined)?.linked_at ?? undefined; },
    openClaim(a, c) { return claimOf(q("SELECT * FROM external_claims WHERE workspace_id=? AND agent_id=? AND conversation_id=? AND state='open'").get(workspaceId, a, c) as ClaimRow | undefined); },
    getClaim(id, now) {
      if (typeof id !== "string") return undefined;
      const r = q("SELECT * FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as (ClaimRow & { done_at: string | null }) | undefined;
      // Not yet pruned but past its keep: answers as pruned, so a repeat reply on day 8 is 404 whether or not a claim ran since.
      if (r && now && r.state === "done" && r.done_at !== null && r.done_at < keepFrom(now)) return undefined;
      return claimOf(r);
    },
    createClaim(a, c, upto, expiresAt, now, taskId, startedBy) {
      q("DELETE FROM external_claims WHERE workspace_id=? AND state='done' AND done_at < ?").run(workspaceId, keepFrom(now));
      const id = randomBytes(16).toString("hex");
      q("INSERT INTO external_claims (workspace_id, claim_id, agent_id, conversation_id, upto, expires_at, state, task_id, created_at, progress_at, started_by) VALUES (?,?,?,?,?,?,'open',?,?,?,?)")
        .run(workspaceId, id, a, c, upto, expiresAt, taskId ?? null, now.toISOString(), now.toISOString(), startedBy ?? null);
      return claimOf(q("SELECT * FROM external_claims WHERE claim_id=?").get(id) as ClaimRow)!;
    },
    renewClaim(id, expiresAt, waiting = false, now = new Date()) {
      // §9.5: a renewal that changes waiting_session is progress; one that changes nothing is not.
      q("UPDATE external_claims SET progress_at=?, stalled_at=NULL WHERE workspace_id=? AND claim_id=? AND state='open' AND waiting<>?").run(now.toISOString(), workspaceId, id, waiting ? 1 : 0);
      q("UPDATE external_claims SET expires_at=?, waiting=? WHERE workspace_id=? AND claim_id=? AND state='open'").run(expiresAt, waiting ? 1 : 0, workspaceId, id);
    },
    listClaims(a, taskId, now, limit) {
      // rowid breaks a tie within one millisecond: a later insert has a larger rowid (no rows are moved).
      const rows = q("SELECT * FROM external_claims WHERE workspace_id=? AND agent_id=? AND task_id=? AND (state='open' OR done_at >= ?) ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(workspaceId, a, taskId, keepFrom(now), limit) as ClaimRow[];
      return rows.map((r) => claimOf(r)!);
    },
    reofferClaim(id, expiresAt, now = new Date()) { q("UPDATE external_claims SET expires_at=?, steps=NULL, last_step=NULL, step_starts=NULL, progress_at=?, stalled_at=NULL WHERE workspace_id=? AND claim_id=? AND state='open'").run(expiresAt, now.toISOString(), workspaceId, id); },
    liveOpenClaims(now) {
      return (q("SELECT * FROM external_claims WHERE workspace_id=? AND state='open' AND expires_at > ?").all(workspaceId, now.toISOString()) as ClaimRow[]).map((r) => claimOf(r)!);
    },
    markStalled(id, now) { return Number(q("UPDATE external_claims SET stalled_at=? WHERE workspace_id=? AND claim_id=? AND state='open' AND stalled_at IS NULL").run(now.toISOString(), workspaceId, id).changes) > 0; },
    releaseClaim(id) { q("DELETE FROM external_claims WHERE workspace_id=? AND claim_id=? AND state='open'").run(workspaceId, id); },
    revokeClaim(id) { q("UPDATE external_claims SET revoked=1 WHERE workspace_id=? AND claim_id=? AND state='open'").run(workspaceId, id); },
    withdraw(a, c, seqs, reason, now) {
      const ins = q("INSERT OR IGNORE INTO external_withdrawn (workspace_id, agent_id, conversation_id, message_seq, reason, at) VALUES (?,?,?,?,?,?)");
      let n = 0;
      for (const seq of seqs) n += Number(ins.run(workspaceId, a, c, seq, reason, now.toISOString()).changes);
      return n;
    },
    withdrawnSeqs(a, c) {
      return new Set((q("SELECT message_seq FROM external_withdrawn WHERE workspace_id=? AND agent_id=? AND conversation_id=?").all(workspaceId, a, c) as Array<{ message_seq: number }>).map((r) => Number(r.message_seq)));
    },
    // Finished with no reply (ack, NO_REPLY): the steps go with it.
    finishClaim(id, posted, now) {
      // §9.5: the posted message's seq, so its reply can be traced back to the claim (and its startedBy).
      let seq: number | null = null;
      try { const v = posted === null ? null : JSON.parse(posted) as { seq?: unknown } | null; if (v && Number.isSafeInteger(v.seq)) seq = v.seq as number; } catch { /* not a message view */ }
      q(`UPDATE external_claims SET state='done', posted=?, posted_seq=?, done_at=?${posted === null ? ", steps=NULL, last_step=NULL, step_starts=NULL" : ""} WHERE workspace_id=? AND claim_id=? AND state='open'`).run(posted, seq, now.toISOString(), workspaceId, id);
    },
    claimByPosted(c, seq) {
      const r = q("SELECT agent_id, started_by FROM external_claims WHERE workspace_id=? AND conversation_id=? AND posted_seq=? LIMIT 1").get(workspaceId, c, seq) as { agent_id: string; started_by: string | null } | undefined;
      return r && { agentId: r.agent_id, ...(r.started_by ? { startedBy: r.started_by } : {}) };
    },
    addStep(id, st, now = new Date()) {
      // Read, change and write run with no await between them (node:sqlite is synchronous), so two calls cannot lose each other's row.
      const row = q("SELECT state, step_starts FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as { state: string; step_starts: string | null } | undefined;
      if (row?.state !== "open") return "closed";
      const list = readSteps(id), i = list.findIndex((x) => x.step === st.step);
      if (i >= 0) list[i] = st;
      else if (list.length >= EXTERNAL_LIMITS.stepsPerClaim) return "full";
      else list.push(st);
      // A step clears waiting_session (§9.7): the session is running the turn.
      // §9.7: a step keeps the time it first appeared; a later call for it (running -> done) does not move it.
      const starts = startsOf(row.step_starts);
      if (!starts.some(([n]) => n === st.step)) starts.push([st.step, now.toISOString()]);
      q("UPDATE external_claims SET steps=?, waiting=0, last_step=?, step_starts=?, progress_at=?, stalled_at=NULL WHERE workspace_id=? AND claim_id=? AND state='open'").run(JSON.stringify(list), st.step, JSON.stringify(starts), now.toISOString(), workspaceId, id);
      return "ok";
    },
    steps: readSteps,
    hello(a, dev, now, refused) {
      lazyPrune(now);
      const at = now.toISOString(), t = now.getTime();
      const row = q("SELECT * FROM external_devices WHERE workspace_id=? AND agent_id=? AND id=?").get(workspaceId, a, dev.id) as DeviceRow | undefined;
      db.exec("BEGIN");
      try {
        if (!row) {
          const all = q("SELECT * FROM external_devices WHERE workspace_id=? AND agent_id=? ORDER BY last_seen_at, id").all(workspaceId, a) as DeviceRow[];
          if (all.length >= EXTERNAL_DEVICE_LIMITS.maxDevices) {
            const off = all.filter((r) => deviceState(lastSeenMs(r), r.offline_reason, now).state === "offline").sort((x, y) => lastSeenMs(x) - lastSeenMs(y));
            if (!off.length) { db.exec("ROLLBACK"); return "full"; }
            dropDevice(a, off[0]!.id);
          }
          q("INSERT INTO external_devices (workspace_id, agent_id, id, client_version, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?)").run(workspaceId, a, dev.id, dev.clientVersion, at, at);
        }
        q("UPDATE external_devices SET name=?, client_version=?, adapters_json=?, capabilities_json=?, last_seen_at=?, last_hello_at=?, offline_reason=?, offline_at=? WHERE workspace_id=? AND agent_id=? AND id=?")
          .run(dev.name, dev.clientVersion, JSON.stringify(dev.adapters), JSON.stringify(dev.capabilities), at, at, refused ? "upgrade_required" : null, refused ? at : null, workspaceId, a, dev.id);
        const kept = new Map((q("SELECT conversation_id, last_claim_at FROM external_device_sessions WHERE workspace_id=? AND agent_id=? AND device_id=?").all(workspaceId, a, dev.id) as { conversation_id: string; last_claim_at: string | null }[]).map((r) => [r.conversation_id, r.last_claim_at]));
        q("DELETE FROM external_device_sessions WHERE workspace_id=? AND agent_id=? AND device_id=?").run(workspaceId, a, dev.id);
        const sessions = dev.sessions.length ? dev.sessions : [{ conversationId: ALL, adapter: dev.adapters[0]?.name ?? "" }];
        for (const s of sessions) q("INSERT OR REPLACE INTO external_device_sessions (workspace_id, agent_id, device_id, conversation_id, adapter, last_claim_at) VALUES (?,?,?,?,?,?)").run(workspaceId, a, dev.id, s.conversationId, s.adapter, kept.get(s.conversationId) ?? null);
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
      seenMem.set(`${a}\n${dev.id}`, { written: t, latest: t });
      return "ok";
    },
    bye(a, id, reason, now) {
      const at = now.toISOString();
      const done = Number(q("UPDATE external_devices SET offline_reason=?, offline_at=?, last_seen_at=? WHERE workspace_id=? AND agent_id=? AND id=?").run(reason === "exit" ? "client_exit" : "upgrading", at, at, workspaceId, a, id).changes) > 0;
      if (done) seenMem.set(`${a}\n${id}`, { written: now.getTime(), latest: now.getTime() });
      return done;
    },
    seen(a, id, now) {
      const k = `${a}\n${id}`, t = now.getTime();
      let m = seenMem.get(k);
      if (!m) {
        const r = q("SELECT last_seen_at FROM external_devices WHERE workspace_id=? AND agent_id=? AND id=?").get(workspaceId, a, id) as { last_seen_at: string } | undefined;
        if (!r) return false;
        const w = Date.parse(r.last_seen_at);
        m = { written: w, latest: w }; seenMem.set(k, m);
      }
      m.latest = Math.max(m.latest, t);
      if (t - m.written >= EXTERNAL_DEVICE_LIMITS.seenWriteMs) {
        q("UPDATE external_devices SET last_seen_at=? WHERE workspace_id=? AND agent_id=? AND id=?").run(now.toISOString(), workspaceId, a, id);
        m.written = t; writes++;
      }
      return true;
    },
    markClaim(a, id, c, now) {
      q("UPDATE external_device_sessions SET last_claim_at=? WHERE workspace_id=? AND agent_id=? AND device_id=? AND (conversation_id=? OR conversation_id=?)").run(now.toISOString(), workspaceId, a, id, c, ALL);
    },
    registry(a, now, recommended = EXTERNAL_CLIENT.recommendedVersion) {
      lazyPrune(now);
      const rows = q("SELECT * FROM external_devices WHERE workspace_id=? AND agent_id=?").all(workspaceId, a) as DeviceRow[];
      const sessions = q("SELECT device_id, conversation_id, adapter, last_claim_at FROM external_device_sessions WHERE workspace_id=? AND agent_id=? ORDER BY conversation_id").all(workspaceId, a) as { device_id: string; conversation_id: string; adapter: string; last_claim_at: string | null }[];
      const devices = rows.map((r): DeviceRecord => {
        const seenMs = lastSeenMs(r);
        return {
          deviceId: r.id, agentId: r.agent_id, name: r.name, clientVersion: r.client_version,
          updateAvailable: (compareExternalVersions(r.client_version, recommended) ?? -1) < 0,
          adapters: jsonArray(r.adapters_json), capabilities: jsonArray(r.capabilities_json),
          firstSeenAt: r.first_seen_at, lastSeenAt: new Date(seenMs).toISOString(), lastHelloAt: r.last_hello_at,
          ...deviceState(seenMs, r.offline_reason, now),
          sessions: sessions.filter((s) => s.device_id === r.id).map((s) => ({ conversationId: s.conversation_id === ALL ? null : s.conversation_id, adapter: s.adapter, lastClaimAt: s.last_claim_at })),
        };
      }).sort((x, y) => y.lastSeenAt.localeCompare(x.lastSeenAt) || x.deviceId.localeCompare(y.deviceId));
      const last = (q("SELECT last_seen FROM external_agents WHERE workspace_id=? AND agent_id=?").get(workspaceId, a) as { last_seen: string | null } | undefined)?.last_seen ?? undefined;
      return devices.length || !last ? { devices } : { devices, unregistered: { lastSeenAt: last } };
    },
    deleteDevices(a) {
      for (const r of q("SELECT id FROM external_devices WHERE workspace_id=? AND agent_id=?").all(workspaceId, a) as { id: string }[]) dropDevice(a, r.id);
    },
    pruneDevices: prune,
    seenWrites: () => writes,
    close: () => db.close(),
  };
}
