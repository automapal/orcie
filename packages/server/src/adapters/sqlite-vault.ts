// The owner's vault store (spec 07.2, D37; V commit 1a). Entries live in the vault's own database, vault.db in the data
// folder, mode 0600 with its -wal and -shm files. Each secret is sealed with AES-256-GCM under a key derived from the
// server key (openServerKey), with a fresh 12-byte nonce on every write. The associated data binds a sealed value to this
// vault and this entry: the vault id (16 random bytes, made once and stored here) and the entry id. A value copied onto
// another row, or into another install's vault, fails to open. The workspace id is not in the associated data, so a
// workspace rename (D48) cannot make entries unreadable.
//
// Nothing here logs. Errors carry fixed text only: never a secret, a service name the caller sent, or the key.
// Secrets leave this module only through secretFor(): the vault_get tool (1b/3), the code-host token check, and (#642 slice 2)
// the server's own MCP client, which builds a connector's header from it and never hands it to an agent.
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { derive, keyFingerprint, type ServerKey } from "./server-key.js";
import { codeHostDefaultAccount, codeHostRepoPath, codeHostSecretOk, VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, isAgentPrefix, isCodeHost, type CodeHostAccess, type VaultEntryKind, type VaultEntryView } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type VaultRefusalCode = "secret_too_short" | "duplicate_service" | "not_found" | "bad_request" | "not_a_token";

/** A refusal the routes map to the contract's {error}. The message is the code; it never holds a value. */
export class VaultRefused extends Error {
  constructor(readonly code: VaultRefusalCode) { super(code); this.name = "VaultRefused"; }
}

/** The store cannot be opened or an entry cannot be read. Fixed messages only. */
export class VaultUnavailable extends Error {
  constructor(message: string) { super(message); this.name = "VaultUnavailable"; }
}

export const VAULT_ID_MISSING = "vault id missing while entries exist; restore the data folder";
export const VAULT_FP_MISSING = "vault key fingerprint missing while entries exist; restore the data folder";
export const VAULT_KEY_CHANGED = "the server key is not the one the vault was sealed with; restore the server key";
export const VAULT_ENTRY_UNREADABLE = "a vault entry could not be decrypted";

/**
 * kind "code_host" (D66): `host` is required, `url` refused, `account` defaults to "oauth2" for a GitLab token and
 * "x-access-token" otherwise (#1017, codeHostDefaultAccount), `access` to "read". `allowApi` (#1017) is a code-host field only.
 */
export interface VaultEntryInput { service: string; account: string; secret: string; url?: string; kind?: VaultEntryKind; host?: string; access?: CodeHostAccess; allowApi?: boolean; repoScope?: string }
/** `repoScope` (#1704): "" clears it. */
export interface VaultEntryPatch { account?: string; secret?: string; url?: string; access?: CodeHostAccess; allowApi?: boolean; repoScope?: string }
/** D66: prefix grants and exclusions, code_host entries only. */
/** `allowUnscoped` (#1704, code_host only): the owner's "allow anyway" for agents with sudo. Left out: false (the grants are full state). */
/** `unscopedAgents` (#1704 follow-up, with allowUnscoped true only): the agents with sudo it covers, the ones the owner confirmed it for. Left out: none. */
export interface VaultPrefixes { grantPrefixes: readonly string[]; excludePrefixes: readonly string[]; allowUnscoped?: boolean; unscopedAgents?: readonly string[] }

export interface VaultStore {
  list(): VaultEntryView[];
  get(id: string): VaultEntryView | undefined;
  create(e: VaultEntryInput): VaultEntryView;
  update(id: string, p: VaultEntryPatch): VaultEntryView;
  remove(id: string): void;
  /** Replaces the agents that may get this entry. A short secret cannot be granted. Prefixes: code_host entries only (else bad_request). */
  setGrants(id: string, agentIds: readonly string[], prefixes?: VaultPrefixes): VaultEntryView;
  /** Lay-off: removes every grant of this agent; the entries stay. Returns how many grants went. */
  removeAgentGrants(agentId: string): number;
  /** Login entries granted to this agent, without secrets. Never a code_host entry (D66: those never reach the model). */
  grantedTo(agentId: string): VaultEntryView[];
  /** D66: every code_host entry for this host (lower case), without secrets. The caller (domain/code-host.ts) decides who gets one. */
  codeHostEntries(host: string): VaultEntryView[];
  /**
   * #1704 follow-up: the agents this code_host entry's "allow anyway" covers: those with sudo when a full owner last set it.
   * An agent that gets sudo later, or is granted later, is not among them. Empty when allow anyway is off or the id unknown.
   */
  unscopedAgents?(id: string): string[];
  /** The one login entry granted to this agent for this service (case-insensitive), or undefined. Never says whether it exists otherwise. */
  grantedEntry(agentId: string, service: string): VaultEntryView | undefined;
  /**
   * D122: an agent was just handed this entry's secret (vault_get) or had it filled (vault_fill): sets last used (time and
   * agent id). Not an edit: updatedAt stays. An unknown id does nothing.
   */
  markUsed?(id: string, agentId: string): void;
  /** Opens one secret. Throws VaultUnavailable(VAULT_ENTRY_UNREADABLE) if the value was changed, truncated or moved. */
  secretFor(id: string): string;
  /** Every grantable (8+ character) secret in the workspace, opened, with whether it is granted to this agent: the turn's
   *  redaction list (07.3). An entry that cannot be opened is left out: secretFor fails on it too, so it was never handed out. */
  redactionSecrets(agentId: string): { service: string; secret: string; granted: boolean }[];
  close(): void;
}

const SERVICE = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,63}$/;
// No "@" before the path: user-info would show one host and reach another (the route checks this too).
const URL_RE = /^https:\/\/[^\s/@?#]{1,253}(\/.*)?$/;
const SEAL_VERSION = "v1";

const aad = (vaultId: string, entryId: string) => Buffer.from(`orcie/vault/${SEAL_VERSION}\0${vaultId}\0${entryId}`, "utf8");

export function sealSecret(key: Buffer, vaultId: string, entryId: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(aad(vaultId, entryId));
  const body = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return [SEAL_VERSION, iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function openSecret(key: Buffer, vaultId: string, entryId: string, sealed: string): string {
  try {
    const parts = sealed.split(".");
    if (parts.length !== 4 || parts[0] !== SEAL_VERSION) throw new Error();
    const [iv, tag, body] = parts.slice(1).map((p) => Buffer.from(p, "base64"));
    if (iv!.length !== 12 || tag!.length !== 16) throw new Error();
    const d = createDecipheriv("aes-256-gcm", key, iv!, { authTagLength: 16 });
    d.setAAD(aad(vaultId, entryId));
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(body!), d.final()]).toString("utf8");
  } catch {
    throw new VaultUnavailable(VAULT_ENTRY_UNREADABLE);
  }
}

const newEntryId = () => "v_" + randomBytes(12).toString("base64url");

/** The vault database and its WAL files, all mode 0600 (QA, 1a). */
/** The one lower-casing for service names: fills service_lc and every lookup (QA: the two must never disagree). */
export const serviceKey = (service: string) => service.toLowerCase();

/**
 * The plus-tag fallback for vault_get (lead, 2026-12-05): "it+prod@x" also finds the entry "it@x". Only the requested name is
 * stripped, never a stored one. Exactly one "@", exactly one "+" before it, and a non-empty local part and tag; anything else
 * (a name that isn't an email, "a+b+c@x", "+tag@x", "it+@x", two "@") gets no fallback.
 */
export function plusTagBase(requested: string): string | undefined {
  const m = /^([^@+\s]+)\+([^@+\s]+)@([^@\s]+)$/.exec(requested);
  return m ? `${m[1]}@${m[3]}` : undefined;
}

export const vaultDbPath = (dataDir: string) => join(dataDir, "vault.db");
function lockDown(dataDir: string): void {
  for (const f of [vaultDbPath(dataDir), `${vaultDbPath(dataDir)}-wal`, `${vaultDbPath(dataDir)}-shm`, `${vaultDbPath(dataDir)}-journal`]) {
    if (existsSync(f)) chmodSync(f, 0o600);
  }
}

interface Row { id: string; service: string; account: string; url: string | null; short: number; created_at: string; updated_at: string;
  kind: string; host: string | null; access: string | null; grant_prefixes: string; exclude_prefixes: string; last_used_at: string | null; last_used_by: string | null; allow_api: number;
  repo_scope: string | null; allow_unscoped: number; unscoped_agents: string }
const prefixList = (raw: string): string[] => { try { const v = JSON.parse(raw) as unknown; return Array.isArray(v) ? v.filter(isAgentPrefix) : []; } catch { return []; } };
const cleanPrefixes = (v: readonly string[] | undefined): string[] | undefined => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 100 || !v.every(isAgentPrefix)) return undefined;
  return [...new Set(v.map((p) => p.trim()))];
};

export function openSqliteVault(opts: { dataDir: string; workspaceId: string; serverKey: ServerKey; now?: () => Date }): VaultStore {
  const { dataDir, workspaceId } = opts;
  const now = () => (opts.now ? opts.now() : new Date()).toISOString();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = vaultDbPath(dataDir);
  const oldUmask = process.umask(0o077);
  let db: InstanceType<typeof DatabaseSync>;
  let setupDone: () => void;
  try {
    db = new DatabaseSync(path);
    setupDone = beginSetup(db);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS vault_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vault_entries (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, service TEXT NOT NULL, service_lc TEXT NOT NULL, account TEXT NOT NULL,
        url TEXT, secret_enc TEXT NOT NULL, short INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE (workspace_id, service_lc));
      CREATE TABLE IF NOT EXISTS vault_grants (
        entry_id TEXT NOT NULL REFERENCES vault_entries(id) ON DELETE CASCADE, agent_id TEXT NOT NULL, PRIMARY KEY (entry_id, agent_id));
      PRAGMA foreign_keys = ON;
    `);
    // D66: code-host entries. Added in place to an older vault; an existing row is a login entry.
    const cols = new Set((db.prepare("PRAGMA table_info(vault_entries)").all() as Array<{ name: string }>).map((c) => c.name));
    if (!cols.has("kind")) db.exec("ALTER TABLE vault_entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'login'");
    if (!cols.has("host")) db.exec("ALTER TABLE vault_entries ADD COLUMN host TEXT");
    if (!cols.has("access")) db.exec("ALTER TABLE vault_entries ADD COLUMN access TEXT");
    if (!cols.has("grant_prefixes")) db.exec("ALTER TABLE vault_entries ADD COLUMN grant_prefixes TEXT NOT NULL DEFAULT '[]'");
    if (!cols.has("exclude_prefixes")) db.exec("ALTER TABLE vault_entries ADD COLUMN exclude_prefixes TEXT NOT NULL DEFAULT '[]'");
    // D122: last used, added in place; an older row was never used as far as this vault knows.
    if (!cols.has("last_used_at")) db.exec("ALTER TABLE vault_entries ADD COLUMN last_used_at TEXT");
    if (!cols.has("last_used_by")) db.exec("ALTER TABLE vault_entries ADD COLUMN last_used_by TEXT");
    // #1017: the owner allows a GitLab token with the api scope to go to an agent with sudo; an older row didn't.
    if (!cols.has("allow_api")) db.exec("ALTER TABLE vault_entries ADD COLUMN allow_api INTEGER NOT NULL DEFAULT 0");
    if (!cols.has("repo_scope")) db.exec("ALTER TABLE vault_entries ADD COLUMN repo_scope TEXT"); // #1704
    if (!cols.has("allow_unscoped")) db.exec("ALTER TABLE vault_entries ADD COLUMN allow_unscoped INTEGER NOT NULL DEFAULT 0"); // #1704
    // #1704 follow-up: the agents allow anyway covers. An older row covers none: a full owner confirms it again.
    if (!cols.has("unscoped_agents")) db.exec("ALTER TABLE vault_entries ADD COLUMN unscoped_agents TEXT NOT NULL DEFAULT '[]'");
  } finally { process.umask(oldUmask); }
  lockDown(dataDir);
  const q = (sql: string) => db.prepare(sql);
  const tx = <T>(f: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { try { db.exec("ROLLBACK"); } catch { /* gone */ } throw e; } };

  // The vault id and key fingerprint: made only for an empty vault; never re-made under existing entries.
  const meta = (k: string) => (q("SELECT v FROM vault_meta WHERE k=?").get(k) as { v: string } | undefined)?.v;
  const entryCount = () => Number((q("SELECT COUNT(*) AS n FROM vault_entries").get() as { n: number }).n);
  let vaultId = meta("vault_id");
  if (!vaultId) {
    if (entryCount() > 0) { db.close(); throw new VaultUnavailable(VAULT_ID_MISSING); }
    vaultId = randomBytes(16).toString("hex");
    q("INSERT INTO vault_meta (k, v) VALUES ('vault_id', ?)").run(vaultId);
  }
  let sealKey: Buffer | undefined;
  const key = (): Buffer => {
    if (sealKey) return sealKey;
    const k = opts.serverKey.load(true);
    if (!k) throw new VaultUnavailable(VAULT_KEY_CHANGED);
    const fp = keyFingerprint(k), stored = meta("key_fp");
    if (stored && stored !== fp) throw new VaultUnavailable(VAULT_KEY_CHANGED);
    if (!stored) q("INSERT INTO vault_meta (k, v) VALUES ('key_fp', ?)").run(fp);
    return (sealKey = derive(k, "vault"));
  };
  // Entries without a stored fingerprint: refuse, like a missing vault id, rather than adopt whatever key is given (QA, 1a).
  if (entryCount() > 0 && !meta("key_fp")) { db.close(); throw new VaultUnavailable(VAULT_FP_MISSING); }
  // Check the key at open when there is something sealed, so a replaced key is found at start, not at the first get.
  if (entryCount() > 0) { try { key(); } catch (e) { db.close(); throw e; } }
  lockDown(dataDir);

  const grantsOf = (id: string) => (q("SELECT agent_id FROM vault_grants WHERE entry_id=? ORDER BY agent_id").all(id) as Array<{ agent_id: string }>).map((r) => r.agent_id);
  const coveredOf = (r: Row): string[] => {
    if (r.kind !== "code_host" || Number(r.allow_unscoped) !== 1) return [];
    try { const l: unknown = JSON.parse(r.unscoped_agents); return Array.isArray(l) ? l.filter((a): a is string => typeof a === "string") : []; } catch { return []; }
  };
  const view = (r: Row): VaultEntryView => {
    const code = r.kind === "code_host";
    return {
      id: r.id, service: r.service, account: r.account, ...(r.url ? { url: r.url } : {}),
      grantedTo: grantsOf(r.id), short: Number(r.short) === 1, createdAt: r.created_at, updatedAt: r.updated_at,
      kind: code ? "code_host" : "login",
      ...(code && r.host ? { host: r.host } : {}), ...(code ? { access: r.access === "write" ? "write" as const : "read" as const, allowApi: Number(r.allow_api) === 1 } : {}),
      ...(code && r.repo_scope ? { repoScope: r.repo_scope } : {}), ...(code && Number(r.allow_unscoped) === 1 ? { allowUnscoped: true } : {}),
      unscopedAgents: coveredOf(r),
      grantPrefixes: code ? prefixList(r.grant_prefixes) : [], excludePrefixes: code ? prefixList(r.exclude_prefixes) : [],
      ...(r.last_used_at && r.last_used_by ? { lastUsedAt: r.last_used_at, lastUsedBy: r.last_used_by } : {}),
    };
  };
  const COLS = "id, service, account, url, short, created_at, updated_at, kind, host, access, grant_prefixes, exclude_prefixes, last_used_at, last_used_by, allow_api, repo_scope, allow_unscoped, unscoped_agents";
  const row = (id: string) => q(`SELECT ${COLS} FROM vault_entries WHERE workspace_id=? AND id=?`).get(workspaceId, id) as Row | undefined;
  const must = (id: string) => { const r = row(id); if (!r) throw new VaultRefused("not_found"); return r; };
  const text = (v: unknown, max = 512) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\0\r\n]/.test(v);

  setupDone();
  return {
    list() { return (q(`SELECT ${COLS} FROM vault_entries WHERE workspace_id=? ORDER BY service_lc`).all(workspaceId) as unknown as Row[]).map(view); },
    get(id) { const r = row(id); return r ? view(r) : undefined; },
    create(e) {
      const code = e?.kind === "code_host";
      if (e && e.kind !== undefined && e.kind !== "login" && !code) throw new VaultRefused("bad_request");
      // D66: a code-host entry names its host and has no sign-in page; a login entry has no host or access label.
      if (e && code && (!isCodeHost(e.host) || e.url !== undefined || (e.access !== undefined && e.access !== "read" && e.access !== "write"))) throw new VaultRefused("bad_request");
      if (e && !code && (e.host !== undefined || e.access !== undefined || e.allowApi !== undefined || e.repoScope !== undefined)) throw new VaultRefused("bad_request");
      const scope = e?.repoScope === undefined ? undefined : codeHostRepoPath(e.repoScope);
      if (e && e.repoScope !== undefined && scope === undefined) throw new VaultRefused("bad_request");
      if (e && e.allowApi !== undefined && typeof e.allowApi !== "boolean") throw new VaultRefused("bad_request");
      if (e && code && (e.account === undefined || e.account === "")) e = { ...e, account: codeHostDefaultAccount(typeof e.secret === "string" ? e.secret : "") };
      if (e && code && typeof e.secret === "string" && e.secret.length > 0 && !codeHostSecretOk(e.host!, e.secret)) throw new VaultRefused("not_a_token");
      if (!e || !SERVICE.test(e.service ?? "") || !text(e.account) || typeof e.secret !== "string" || e.secret.length === 0 || e.secret.length > VAULT_SECRET_MAX
        || (e.url !== undefined && !URL_RE.test(e.url))) throw new VaultRefused("bad_request");
      const k = key();
      return tx(() => {
        if (q("SELECT 1 FROM vault_entries WHERE workspace_id=? AND service_lc=?").get(workspaceId, serviceKey(e.service))) throw new VaultRefused("duplicate_service");
        const id = newEntryId(), at = now();
        q("INSERT INTO vault_entries (id, workspace_id, service, service_lc, account, url, secret_enc, short, created_at, updated_at, kind, host, access, allow_api, repo_scope) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(id, workspaceId, e.service, serviceKey(e.service), e.account, e.url ?? null, sealSecret(k, vaultId!, id, e.secret), e.secret.length < VAULT_MIN_GRANTABLE ? 1 : 0, at, at,
            code ? "code_host" : "login", code ? e.host! : null, code ? (e.access ?? "read") : null, code && e.allowApi === true ? 1 : 0, code ? scope ?? null : null);
        lockDown(dataDir);
        return view(must(id));
      });
    },
    update(id, p) {
      if (!p || (p.account !== undefined && !text(p.account)) || (p.secret !== undefined && (typeof p.secret !== "string" || p.secret.length === 0 || p.secret.length > VAULT_SECRET_MAX))
        || (p.url !== undefined && p.url !== "" && !URL_RE.test(p.url))) throw new VaultRefused("bad_request");
      if (p.access !== undefined && p.access !== "read" && p.access !== "write") throw new VaultRefused("bad_request");
      if (p.allowApi !== undefined && typeof p.allowApi !== "boolean") throw new VaultRefused("bad_request");
      const scope = p.repoScope === undefined || p.repoScope === "" ? undefined : codeHostRepoPath(p.repoScope);
      if (p.repoScope !== undefined && p.repoScope !== "" && scope === undefined) throw new VaultRefused("bad_request");
      const k = p.secret !== undefined ? key() : undefined;
      return tx(() => {
        const r = must(id);
        // D66: the access label is a code-host field; a code-host entry has no sign-in page.
        if ((p.access !== undefined || p.allowApi !== undefined || p.repoScope !== undefined) && r.kind !== "code_host") throw new VaultRefused("bad_request");
        if (p.url !== undefined && p.url !== "" && r.kind === "code_host") throw new VaultRefused("bad_request");
        if (p.secret !== undefined && r.kind === "code_host" && !codeHostSecretOk(r.host ?? "", p.secret)) throw new VaultRefused("not_a_token");
        if (p.secret !== undefined && p.secret.length < VAULT_MIN_GRANTABLE && (grantsOf(id).length > 0 || prefixList(r.grant_prefixes).length > 0)) throw new VaultRefused("secret_too_short");
        const at = now();
        if (p.account !== undefined) q("UPDATE vault_entries SET account=? WHERE id=?").run(p.account, id);
        if (p.url !== undefined) q("UPDATE vault_entries SET url=? WHERE id=?").run(p.url === "" ? null : p.url, id);
        if (p.access !== undefined) q("UPDATE vault_entries SET access=? WHERE id=?").run(p.access, id);
        if (p.allowApi !== undefined) q("UPDATE vault_entries SET allow_api=? WHERE id=?").run(p.allowApi ? 1 : 0, id);
        if (p.repoScope !== undefined) q("UPDATE vault_entries SET repo_scope=? WHERE id=?").run(scope ?? null, id);
        // #1704: "allow anyway" was for the token the owner saw; a new token needs it again.
        if (p.secret !== undefined) q("UPDATE vault_entries SET allow_unscoped=0, unscoped_agents='[]' WHERE id=?").run(id);
        if (p.secret !== undefined) q("UPDATE vault_entries SET secret_enc=?, short=? WHERE id=?").run(sealSecret(k!, vaultId!, id, p.secret), p.secret.length < VAULT_MIN_GRANTABLE ? 1 : 0, id);
        q("UPDATE vault_entries SET updated_at=? WHERE id=?").run(at, r.id);
        return view(must(id));
      });
    },
    remove(id) { tx(() => { must(id); q("DELETE FROM vault_grants WHERE entry_id=?").run(id); q("DELETE FROM vault_entries WHERE id=?").run(id); }); },
    setGrants(id, agentIds, prefixes) {
      if (!Array.isArray(agentIds) || agentIds.some((a) => !text(a, 128))) throw new VaultRefused("bad_request");
      const grantP = cleanPrefixes(prefixes?.grantPrefixes), excludeP = cleanPrefixes(prefixes?.excludePrefixes);
      if (grantP === undefined || excludeP === undefined) throw new VaultRefused("bad_request");
      if (prefixes?.allowUnscoped !== undefined && typeof prefixes.allowUnscoped !== "boolean") throw new VaultRefused("bad_request");
      const unscoped = prefixes?.allowUnscoped === true;
      const covered = prefixes?.unscopedAgents ?? [];
      if (!Array.isArray(covered) || covered.some((a) => !text(a, 128)) || (covered.length > 0 && !unscoped)) throw new VaultRefused("bad_request");
      return tx(() => {
        const r = must(id);
        const ids = [...new Set(agentIds)];
        if (r.kind !== "code_host" && (grantP.length > 0 || excludeP.length > 0 || unscoped)) throw new VaultRefused("bad_request");
        if ((ids.length > 0 || grantP.length > 0) && Number(r.short) === 1) throw new VaultRefused("secret_too_short");
        q("DELETE FROM vault_grants WHERE entry_id=?").run(id);
        for (const a of ids) q("INSERT INTO vault_grants (entry_id, agent_id) VALUES (?, ?)").run(id, a);
        if (r.kind === "code_host") q("UPDATE vault_entries SET grant_prefixes=?, exclude_prefixes=?, allow_unscoped=?, unscoped_agents=? WHERE id=?")
          .run(JSON.stringify(grantP), JSON.stringify(excludeP), unscoped ? 1 : 0, JSON.stringify([...new Set(covered)].sort()), id);
        return view(must(id));
      });
    },
    removeAgentGrants(agentId) {
      return Number(q("DELETE FROM vault_grants WHERE agent_id=? AND entry_id IN (SELECT id FROM vault_entries WHERE workspace_id=?)").run(agentId, workspaceId).changes);
    },
    grantedTo(agentId) {
      return (q(`SELECT ${COLS.split(", ").map((c) => "e." + c).join(", ")} FROM vault_entries e JOIN vault_grants g ON g.entry_id=e.id WHERE e.workspace_id=? AND g.agent_id=? AND e.kind='login' ORDER BY e.service_lc`)
        .all(workspaceId, agentId) as unknown as Row[]).map(view);
    },
    grantedEntry(agentId, service) {
      if (typeof service !== "string" || service.length === 0 || service.length > 256) return undefined;
      // Only entries granted to this agent are ever searched, in both steps: the fallback can never reach an ungranted entry.
      const find = (name: string) => q(`SELECT ${COLS.split(", ").map((c) => "e." + c).join(", ")} FROM vault_entries e JOIN vault_grants g ON g.entry_id=e.id WHERE e.workspace_id=? AND g.agent_id=? AND e.kind='login' AND e.service_lc=?`)
        .all(workspaceId, agentId, serviceKey(name)) as unknown as Row[];
      let rows = find(service);
      if (rows.length === 0) { const base = plusTagBase(service); if (base !== undefined) rows = find(base); }
      // More than one match is refused rather than picked from (service_lc is unique today; this fails closed if that changes).
      return rows.length === 1 ? view(rows[0]!) : undefined;
    },
    unscopedAgents(id) {
      const r = row(id);
      return r ? coveredOf(r) : [];
    },
    codeHostEntries(host) {
      if (!isCodeHost(host)) return [];
      return (q(`SELECT ${COLS} FROM vault_entries WHERE workspace_id=? AND kind='code_host' AND host=? ORDER BY service_lc`).all(workspaceId, host) as unknown as Row[]).map(view);
    },
    markUsed(id, agentId) {
      q("UPDATE vault_entries SET last_used_at=?, last_used_by=? WHERE workspace_id=? AND id=?").run(now(), agentId, workspaceId, id);
    },
    secretFor(id) {
      const r = q("SELECT secret_enc FROM vault_entries WHERE workspace_id=? AND id=?").get(workspaceId, id) as { secret_enc: string } | undefined;
      if (!r) throw new VaultRefused("not_found");
      return openSecret(key(), vaultId!, id, r.secret_enc);
    },
    redactionSecrets(agentId) {
      const rows = q("SELECT e.id, e.service, e.secret_enc, EXISTS (SELECT 1 FROM vault_grants g WHERE g.entry_id=e.id AND g.agent_id=?) AS granted FROM vault_entries e WHERE e.workspace_id=? AND e.short=0")
        .all(agentId, workspaceId) as { id: string; service: string; secret_enc: string; granted: number }[];
      const out: { service: string; secret: string; granted: boolean }[] = [];
      for (const r of rows) {
        try { out.push({ service: r.service, secret: openSecret(key(), vaultId!, r.id, r.secret_enc), granted: Number(r.granted) === 1 }); } catch { /* unreadable: never handed out */ }
      }
      return out;
    },
    close() { db.close(); },
  };
}
