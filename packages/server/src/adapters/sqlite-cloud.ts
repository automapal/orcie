// C0 (D40): what the instance keeps about the Automapal cloud, in SQLite so it survives a restart: its registration (instance
// id), the last root-verified signing-key list with the highest version accepted (no rollback), and the assertion ids already
// used (single use until they expire).
import { createRequire } from "node:module";
import { beginSetup } from "./sqlite-setup.js";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export interface CloudStore {
  registration(): { instanceId: string; registeredAt: string } | undefined;
  setRegistration(r: { instanceId: string; registeredAt: string } | undefined): void;
  /** The held key list (its token) and the highest version accepted; the version survives even if the list is cleared. */
  keyList(): { version: number; token: string } | undefined;
  highestVersion(): number;
  setKeyList(l: { version: number; token: string }): void;
  /** Records a used assertion id until `expS` (seconds); false if it was already there. Expired ids are dropped first. */
  useJti(jti: string, expS: number, nowS: number): boolean;
  /** C1: this instance's name at the cloud, and a claim still waiting for the owner's approval. */
  nameState(): CloudName;
  setNameState(n: CloudName): void;
  /** Disconnect: the instance id whose registration the cloud has not yet confirmed deleted. Survives a restart. */
  pendingDelete(): string | undefined;
  setPendingDelete(instanceId: string | undefined): void;
  /** D94: the Google account this Orcie was connected with (shown to the owner only). Cleared on disconnect. */
  accountEmail(): string | undefined;
  setAccountEmail(email: string | undefined): void;
  /** D84 step 3 (GAPS 163): a link just finished and the owner hasn't seen the full account yet. Set by every link, cleared once
   * the owner dismisses the notice or disconnects. Survives a restart, so a link made from the terminal is still shown. */
  linkNotice(): boolean;
  setLinkNotice(on: boolean): void;
  /** #388: the owner's switch for the cloud address (Settings). Off until turned on; an install that already had an active name
   * when this switch first existed starts on, so nobody using the cloud loses it on upgrade. */
  cloudAccess(): boolean;
  setCloudAccess(on: boolean): void;
}

/** C1. `active`: the name is this instance's. `pending`: a claim waits for the owner on /approve. `refused`: the last claim
 * failed, with its code. A pending claim never replaces the active name until the cloud confirms it. */
export interface CloudName {
  readonly active?: string;
  readonly pending?: { readonly name: string; readonly requestId: string; readonly approveUrl: string; readonly until: number };
  readonly error?: string;
}

export function openSqliteCloud(dataDir: string): CloudStore & { close(): void } {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS cloud_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cloud_jti (jti TEXT PRIMARY KEY, exp INTEGER NOT NULL);
  `);
  const get = (k: string) => (db.prepare("SELECT v FROM cloud_state WHERE k = ?").get(k) as { v: string } | undefined)?.v;
  const put = (k: string, v: string) => db.prepare("INSERT INTO cloud_state (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(k, v);
  const del = (k: string) => db.prepare("DELETE FROM cloud_state WHERE k = ?").run(k);
  const store: CloudStore & { close(): void } = {
    registration() {
      const id = get("instance_id"), at = get("registered_at");
      return id && at ? { instanceId: id, registeredAt: at } : undefined;
    },
    setRegistration(r) {
      if (!r) { del("instance_id"); del("registered_at"); return; }
      put("instance_id", r.instanceId); put("registered_at", r.registeredAt);
    },
    keyList() {
      const t = get("key_list"), v = get("key_list_version");
      return t && v ? { version: Number(v), token: t } : undefined;
    },
    highestVersion: () => Number(get("key_list_highest") ?? "0"),
    setKeyList(l) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const high = Number(get("key_list_highest") ?? "0");
        if (l.version < high) throw new Error("a key list older than one already accepted");
        put("key_list", l.token); put("key_list_version", String(l.version)); put("key_list_highest", String(l.version));
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    useJti(jti, expS, nowS) {
      db.prepare("DELETE FROM cloud_jti WHERE exp <= ?").run(nowS);
      return Number(db.prepare("INSERT OR IGNORE INTO cloud_jti (jti, exp) VALUES (?, ?)").run(jti, expS).changes) === 1;
    },
    nameState() {
      try { const v = JSON.parse(get("c1_name") ?? "{}") as CloudName; return typeof v === "object" && v !== null ? v : {}; } catch { return {}; }
    },
    setNameState(n) { put("c1_name", JSON.stringify(n)); },
    pendingDelete() { const v = get("pending_delete"); return v !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : undefined; },
    setPendingDelete(id) { if (id === undefined) del("pending_delete"); else put("pending_delete", id); },
    accountEmail: () => get("account_email"),
    setAccountEmail(e) { if (e === undefined) del("account_email"); else put("account_email", e); },
    linkNotice: () => get("link_notice") === "1",
    setLinkNotice(on) { if (on) put("link_notice", "1"); else del("link_notice"); },
    cloudAccess: () => get("cloud_access") === "1",
    setCloudAccess(on) { put("cloud_access", on ? "1" : "0"); },
    close: () => db.close(),
  };
  // #388, once per database: the first open after the switch exists. A name already active then means the cloud was in use: on.
  // A new install reaches this with no name, so it stays off (and a name claimed later does not turn it on at the next restart).
  if (get("cloud_access_migrated") === undefined) {
    if (get("cloud_access") === undefined && store.nameState().active) put("cloud_access", "1");
    put("cloud_access_migrated", "1");
  }
  setupDone();
  return store;
}

/**
 * D97: the active cloud name for `orcie status`. Read only (QA on 9ff24770): it opens orcie.db read-only, with no pragma and no
 * CREATE, so it never writes to a live database or makes one. Any failure (no file, no table, a lock, a bad file) gives nothing.
 */
export function readCloudName(dataDir: string): string | undefined {
  const path = join(dataDir, "orcie.db");
  if (!existsSync(path)) return undefined;
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    // With no -wal file the server isn't writing: open immutable, so not even -wal/-shm sidecars get made (a sudo run would leave
    // them root-owned). While the server runs they already exist, and a plain read-only open uses them without writing the database.
    const target = existsSync(`${path}-wal`) ? path : `${pathToFileURL(path).href}?immutable=1`;
    db = new DatabaseSync(target, { readOnly: true });
    const row = db.prepare("SELECT v FROM cloud_state WHERE k = 'c1_name'").get() as { v: string } | undefined;
    const v = row ? JSON.parse(row.v) as CloudName : undefined;
    return typeof v?.active === "string" && v.active ? v.active : undefined;
  } catch { return undefined; } finally { try { db?.close(); } catch { /* already closed */ } }
}
