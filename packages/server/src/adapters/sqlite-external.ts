// External agents' tokens and deny lists (spec 07.5). Only the SHA-256 of a token is stored; the token itself is shown once.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { EXTERNAL_LIMITS, type MessageStep } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface ExternalStore {
  /** A new token for the agent (replacing any older one, which stops at once). Returns the token, to be shown once. */
  issue(agentId: string, now: Date): string;
  revoke(agentId: string): boolean;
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
  getClaim(claimId: string): Claim | undefined;
  /** A new open claim with 128 random bits as its id. Prunes done claims older than a day. */
  createClaim(agentId: string, conversationId: string, upto: number, expiresAt: string): Claim;
  renewClaim(claimId: string, expiresAt: string): void;
  /** A lapsed claim offered again (same id and upto): a new expiry, and the dead turn's steps are dropped. */
  reofferClaim(claimId: string, expiresAt: string): void;
  /** Drops an open claim without reading anything (the turn failed before any reply). */
  releaseClaim(claimId: string): void;
  /** Marks the claim done, keeping what the reply returned (JSON, or null) so a repeat returns the same. */
  finishClaim(claimId: string, posted: string | null, now: Date): void;
  /**
   * byo-agents §9.3: records a step on an open claim. The same `step` replaces its row in place (first-call order kept); a new one
   * past EXTERNAL_LIMITS.stepsPerClaim is "full". "closed" when the claim is not open.
   */
  addStep(claimId: string, step: MessageStep): "ok" | "full" | "closed";
  /** The open or done claim's steps, oldest first (empty once finished with no reply). */
  steps(claimId: string): MessageStep[];
}

export interface Claim {
  readonly claimId: string; readonly agentId: string; readonly conversationId: string; readonly upto: number;
  readonly expiresAt: string; readonly state: "open" | "done"; readonly posted: string | null;
}
type ClaimRow = { claim_id: string; agent_id: string; conversation_id: string; upto: number; expires_at: string; state: "open" | "done"; posted: string | null };
const claimOf = (r: ClaimRow | undefined): Claim | undefined => r && { claimId: r.claim_id, agentId: r.agent_id, conversationId: r.conversation_id, upto: Number(r.upto), expiresAt: r.expires_at, state: r.state, posted: r.posted };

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
  `);
  try { db.exec("ALTER TABLE external_agents ADD COLUMN linked_at TEXT"); } catch { /* already there */ }
  try { db.exec("ALTER TABLE external_claims ADD COLUMN steps TEXT"); } catch { /* already there */ }
  const q = (sql: string) => db.prepare(sql);
  const readSteps = (id: string): MessageStep[] => {
    const r = q("SELECT steps FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as { steps: string | null } | undefined;
    try { const v = JSON.parse(r?.steps ?? "[]") as unknown; return Array.isArray(v) ? v as MessageStep[] : []; } catch { return []; }
  };
  const ensure = (a: string) => q("INSERT OR IGNORE INTO external_agents (workspace_id, agent_id) VALUES (?,?)").run(workspaceId, a);
  setupDone();
  return {
    issue(a, now) {
      ensure(a);
      const t = `orx_${randomBytes(32).toString("base64url")}`;
      q("UPDATE external_agents SET token_hash=?, issued_at=? WHERE workspace_id=? AND agent_id=?").run(hash(t), now.toISOString(), workspaceId, a);
      return t;
    },
    revoke(a) { return Number(q("UPDATE external_agents SET token_hash=NULL WHERE workspace_id=? AND agent_id=? AND token_hash IS NOT NULL").run(workspaceId, a).changes) > 0; },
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
    getClaim(id) { return typeof id === "string" ? claimOf(q("SELECT * FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as ClaimRow | undefined) : undefined; },
    createClaim(a, c, upto, expiresAt) {
      q("DELETE FROM external_claims WHERE workspace_id=? AND state='done' AND done_at < ?").run(workspaceId, new Date(Date.parse(expiresAt) - 86_400_000).toISOString());
      const id = randomBytes(16).toString("hex");
      q("INSERT INTO external_claims (workspace_id, claim_id, agent_id, conversation_id, upto, expires_at, state) VALUES (?,?,?,?,?,?,'open')").run(workspaceId, id, a, c, upto, expiresAt);
      return claimOf(q("SELECT * FROM external_claims WHERE claim_id=?").get(id) as ClaimRow)!;
    },
    renewClaim(id, expiresAt) { q("UPDATE external_claims SET expires_at=? WHERE workspace_id=? AND claim_id=? AND state='open'").run(expiresAt, workspaceId, id); },
    reofferClaim(id, expiresAt) { q("UPDATE external_claims SET expires_at=?, steps=NULL WHERE workspace_id=? AND claim_id=? AND state='open'").run(expiresAt, workspaceId, id); },
    releaseClaim(id) { q("DELETE FROM external_claims WHERE workspace_id=? AND claim_id=? AND state='open'").run(workspaceId, id); },
    // Finished with no reply (ack, NO_REPLY): the steps go with it.
    finishClaim(id, posted, now) { q(`UPDATE external_claims SET state='done', posted=?, done_at=?${posted === null ? ", steps=NULL" : ""} WHERE workspace_id=? AND claim_id=? AND state='open'`).run(posted, now.toISOString(), workspaceId, id); },
    addStep(id, st) {
      // Read, change and write run with no await between them (node:sqlite is synchronous), so two calls cannot lose each other's row.
      const row = q("SELECT state FROM external_claims WHERE workspace_id=? AND claim_id=?").get(workspaceId, id) as { state: string } | undefined;
      if (row?.state !== "open") return "closed";
      const list = readSteps(id), i = list.findIndex((x) => x.step === st.step);
      if (i >= 0) list[i] = st;
      else if (list.length >= EXTERNAL_LIMITS.stepsPerClaim) return "full";
      else list.push(st);
      q("UPDATE external_claims SET steps=? WHERE workspace_id=? AND claim_id=? AND state='open'").run(JSON.stringify(list), workspaceId, id);
      return "ok";
    },
    steps: readSteps,
    close: () => db.close(),
  };
}
