// The owner's vault store (spec 07.2, D37; V commit 1a). Entries live in the vault's own database, vault.db in the data
// folder, mode 0600 with its -wal and -shm files. Each secret is sealed with AES-256-GCM under a key derived from the
// server key (openServerKey), with a fresh 12-byte nonce on every write. The associated data binds a sealed value to this
// vault and this entry: the vault id (16 random bytes, made once and stored here) and the entry id. A value copied onto
// another row, or into another install's vault, fails to open. The workspace id is not in the associated data, so a
// workspace rename (D48) cannot make entries unreadable.
//
// Nothing here logs. Errors carry fixed text only: never a secret, a service name the caller sent, or the key.
// Secrets leave this module only through secretFor(), which the vault_get tool (1b/3) is the only caller of.
import { createRequire } from "node:module";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { derive, keyFingerprint, type ServerKey } from "./server-key.js";
import { VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, type VaultEntryView } from "@orcie/contract";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export type VaultRefusalCode = "secret_too_short" | "duplicate_service" | "not_found" | "bad_request";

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

export interface VaultEntryInput { service: string; account: string; secret: string; url?: string }
export interface VaultEntryPatch { account?: string; secret?: string; url?: string }

export interface VaultStore {
  list(): VaultEntryView[];
  get(id: string): VaultEntryView | undefined;
  create(e: VaultEntryInput): VaultEntryView;
  update(id: string, p: VaultEntryPatch): VaultEntryView;
  remove(id: string): void;
  /** Replaces the agents that may get this entry. A short secret cannot be granted. */
  setGrants(id: string, agentIds: readonly string[]): VaultEntryView;
  /** Lay-off: removes every grant of this agent; the entries stay. Returns how many grants went. */
  removeAgentGrants(agentId: string): number;
  /** Entries granted to this agent, without secrets. */
  grantedTo(agentId: string): VaultEntryView[];
  /** The one entry granted to this agent for this service (case-insensitive), or undefined. Never says whether it exists otherwise. */
  grantedEntry(agentId: string, service: string): VaultEntryView | undefined;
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

interface Row { id: string; service: string; account: string; url: string | null; short: number; created_at: string; updated_at: string }

export function openSqliteVault(opts: { dataDir: string; workspaceId: string; serverKey: ServerKey; now?: () => Date }): VaultStore {
  const { dataDir, workspaceId } = opts;
  const now = () => (opts.now ? opts.now() : new Date()).toISOString();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const path = vaultDbPath(dataDir);
  const oldUmask = process.umask(0o077);
  let db: InstanceType<typeof DatabaseSync>;
  try {
    db = new DatabaseSync(path);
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
  const view = (r: Row): VaultEntryView => ({
    id: r.id, service: r.service, account: r.account, ...(r.url ? { url: r.url } : {}),
    grantedTo: grantsOf(r.id), short: Number(r.short) === 1, createdAt: r.created_at, updatedAt: r.updated_at,
  });
  const COLS = "id, service, account, url, short, created_at, updated_at";
  const row = (id: string) => q(`SELECT ${COLS} FROM vault_entries WHERE workspace_id=? AND id=?`).get(workspaceId, id) as Row | undefined;
  const must = (id: string) => { const r = row(id); if (!r) throw new VaultRefused("not_found"); return r; };
  const text = (v: unknown, max = 512) => typeof v === "string" && v.length > 0 && v.length <= max && !/[\0\r\n]/.test(v);

  return {
    list() { return (q(`SELECT ${COLS} FROM vault_entries WHERE workspace_id=? ORDER BY service_lc`).all(workspaceId) as unknown as Row[]).map(view); },
    get(id) { const r = row(id); return r ? view(r) : undefined; },
    create(e) {
      if (!e || !SERVICE.test(e.service ?? "") || !text(e.account) || typeof e.secret !== "string" || e.secret.length === 0 || e.secret.length > VAULT_SECRET_MAX
        || (e.url !== undefined && !URL_RE.test(e.url))) throw new VaultRefused("bad_request");
      const k = key();
      return tx(() => {
        if (q("SELECT 1 FROM vault_entries WHERE workspace_id=? AND service_lc=?").get(workspaceId, serviceKey(e.service))) throw new VaultRefused("duplicate_service");
        const id = newEntryId(), at = now();
        q("INSERT INTO vault_entries (id, workspace_id, service, service_lc, account, url, secret_enc, short, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .run(id, workspaceId, e.service, serviceKey(e.service), e.account, e.url ?? null, sealSecret(k, vaultId!, id, e.secret), e.secret.length < VAULT_MIN_GRANTABLE ? 1 : 0, at, at);
        lockDown(dataDir);
        return view(must(id));
      });
    },
    update(id, p) {
      if (!p || (p.account !== undefined && !text(p.account)) || (p.secret !== undefined && (typeof p.secret !== "string" || p.secret.length === 0 || p.secret.length > VAULT_SECRET_MAX))
        || (p.url !== undefined && p.url !== "" && !URL_RE.test(p.url))) throw new VaultRefused("bad_request");
      const k = p.secret !== undefined ? key() : undefined;
      return tx(() => {
        const r = must(id);
        if (p.secret !== undefined && p.secret.length < VAULT_MIN_GRANTABLE && grantsOf(id).length > 0) throw new VaultRefused("secret_too_short");
        const at = now();
        if (p.account !== undefined) q("UPDATE vault_entries SET account=? WHERE id=?").run(p.account, id);
        if (p.url !== undefined) q("UPDATE vault_entries SET url=? WHERE id=?").run(p.url === "" ? null : p.url, id);
        if (p.secret !== undefined) q("UPDATE vault_entries SET secret_enc=?, short=? WHERE id=?").run(sealSecret(k!, vaultId!, id, p.secret), p.secret.length < VAULT_MIN_GRANTABLE ? 1 : 0, id);
        q("UPDATE vault_entries SET updated_at=? WHERE id=?").run(at, r.id);
        return view(must(id));
      });
    },
    remove(id) { tx(() => { must(id); q("DELETE FROM vault_grants WHERE entry_id=?").run(id); q("DELETE FROM vault_entries WHERE id=?").run(id); }); },
    setGrants(id, agentIds) {
      if (!Array.isArray(agentIds) || agentIds.some((a) => !text(a, 128))) throw new VaultRefused("bad_request");
      return tx(() => {
        const r = must(id);
        const ids = [...new Set(agentIds)];
        if (ids.length > 0 && Number(r.short) === 1) throw new VaultRefused("secret_too_short");
        q("DELETE FROM vault_grants WHERE entry_id=?").run(id);
        for (const a of ids) q("INSERT INTO vault_grants (entry_id, agent_id) VALUES (?, ?)").run(id, a);
        return view(must(id));
      });
    },
    removeAgentGrants(agentId) {
      return Number(q("DELETE FROM vault_grants WHERE agent_id=? AND entry_id IN (SELECT id FROM vault_entries WHERE workspace_id=?)").run(agentId, workspaceId).changes);
    },
    grantedTo(agentId) {
      return (q(`SELECT ${COLS.split(", ").map((c) => "e." + c).join(", ")} FROM vault_entries e JOIN vault_grants g ON g.entry_id=e.id WHERE e.workspace_id=? AND g.agent_id=? ORDER BY e.service_lc`)
        .all(workspaceId, agentId) as unknown as Row[]).map(view);
    },
    grantedEntry(agentId, service) {
      if (typeof service !== "string" || service.length === 0 || service.length > 256) return undefined;
      // Only entries granted to this agent are ever searched, in both steps: the fallback can never reach an ungranted entry.
      const find = (name: string) => q(`SELECT ${COLS.split(", ").map((c) => "e." + c).join(", ")} FROM vault_entries e JOIN vault_grants g ON g.entry_id=e.id WHERE e.workspace_id=? AND g.agent_id=? AND e.service_lc=?`)
        .all(workspaceId, agentId, serviceKey(name)) as unknown as Row[];
      let rows = find(service);
      if (rows.length === 0) { const base = plusTagBase(service); if (base !== undefined) rows = find(base); }
      // More than one match is refused rather than picked from (service_lc is unique today; this fails closed if that changes).
      return rows.length === 1 ? view(rows[0]!) : undefined;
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
