// #1440 slice 5: where installed plugins live on disk (docs/design/plugin-host.md §6, §7) [automapal-orcie-be-2].
// <dataDir>/plugins/<workspaceId>/
//   state.json            the records (ids, install ids, author keys, versions, grants, on/off); mode 0600
//   expired.json          #1592: tombstones of first installs that expired, pendingId → {id, at}; pruned after 7 days; mode 0600
//   secrets.json          the secret slots' values, each sealed like a vault item under vault id `plugin:<id>`, with when it was set; mode 0600
//   <id>/<version>.orcieplugin (+ .sig)   each version's package, kept so an update can roll back
//   <id>/<version>/        that package unpacked, for the container's read-only /plugin mount; dirs 0755, files 0644 (the
//                          container runs as 1000:1000)
// Every file is written to a temporary name and renamed, so a crash leaves the old file or the new one, never half of one.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { PluginBadge, PluginGrants, PluginManifest } from "@orcie/contract";
import { readTar } from "@orcie/plugin-sdk";
import { openSecret, sealSecret } from "./sqlite-vault.js";

export interface PluginVersion {
  readonly version: string;
  /** SHA-256 (hex) of the package file. */
  readonly digest: string;
  readonly badge: PluginBadge;
  readonly manifest: PluginManifest;
  /** What the owner approved; absent until then. */
  readonly grants?: PluginGrants;
  /** #6728 [automapal-orcie-be]: the host the owner approved for each URL slot (plugin-url-slot.ts), by slot name. Host only, never the URL. */
  readonly urlHosts?: Readonly<Record<string, string>>;
}
/** An upload waiting for approve: `pendingId` is random per upload, so a newer upload of the same id makes the old one stale. */
export interface PendingVersion extends PluginVersion {
  readonly pendingId: string;
  /** ISO time of the upload; an unapproved upload expires 30 minutes after it (§8). */
  readonly uploadedAt: string;
  /** #1538 [automapal-orcie-be-4]: downloaded from the plugin store (plugin-store.md §5); approve copies it to the record. */
  readonly source?: "store";
}
export interface PluginRecord {
  readonly id: string;
  /** Random per install, so a later install of the same id gets new personRefs (§4, §7). */
  readonly installId: string;
  /** The author key pinned at the first install (§8); absent for an unsigned install. */
  readonly authorKey?: string;
  /** The approved version that runs when enabled. */
  readonly current?: PluginVersion;
  /** Uploaded and not approved yet (plugins-settings-ui.md §8): the first install, or an update. Approve names its `pendingId`. */
  readonly pending?: PendingVersion;
  readonly enabled: boolean;
  /** #1538 [automapal-orcie-be-4]: the approved version came from the plugin store, so §5.2's auto-update may apply. */
  readonly source?: "store";
}

export interface PluginStore {
  list(): PluginRecord[];
  get(id: string): PluginRecord | undefined;
  put(r: PluginRecord): void;
  /** Writes one version's package (and its `.sig`); returns the package's path. */
  savePackage(id: string, version: string, bytes: Uint8Array, signature?: Uint8Array): string;
  packagePath(id: string, version: string): string;
  /** Deletes one version's package, `.sig` and unpacked folder (an upload that was dropped or replaced). */
  dropPackage(id: string, version: string): void;
  /**
   * The version's package unpacked into its own folder, for the supervisor; returns the folder. The package must still hash to
   * `digest`. A folder already there is reused: it is only ever renamed into place whole. Throws on a bad package.
   */
  unpack(id: string, version: string, digest: string): string;
  setSecret(id: string, name: string, value: string, at: Date): void;
  /** The plaintext, for the host's fetch (slice 3). Never sent to a client. */
  secret(id: string, name: string): string | undefined;
  secretNames(id: string): string[];
  /** When each filled slot was set (ISO), for the Settings row. */
  secretSetAt(id: string, name: string): string | undefined;
  dropSecret(id: string, name: string): void;
  /** Remove: the record, the packages and the secrets. */
  remove(id: string): void;
  /**
   * #1592 [automapal-orcie-be-4]: a first install's upload expired at `at`, so a late approve of `pendingId` answers 410 rather than
   * 404 once the record is gone, also after a restart. Kept PLUGIN_EXPIRED_KEEP_MS, at most PLUGIN_EXPIRED_MAX (the oldest go first).
   */
  markExpired(pendingId: string, id: string, at: Date): void;
  /** The plugin id of an expired first install's `pendingId`, or undefined; drops tombstones older than PLUGIN_EXPIRED_KEEP_MS at `now`. */
  expiredId(pendingId: string, now: Date): string | undefined;
}

/** #1592: how long an expired first install's tombstone is kept, and how many at most. */
export const PLUGIN_EXPIRED_KEEP_MS = 7 * 24 * 3600_000;
export const PLUGIN_EXPIRED_MAX = 100;

const VAULT_NS = (id: string) => `plugin:${id}`;

export function writeAtomic(path: string, data: string | Uint8Array) {
  const t = `${path}.${process.pid}.tmp`;
  writeFileSync(t, data, { mode: 0o600 });
  chmodSync(t, 0o600);
  renameSync(t, path);
}
export function readJsonFile<T>(path: string, empty: T): T {
  if (!existsSync(path)) return empty;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** `key` is called only when a secret is sealed or opened, so a server without a key still lists and installs plugins. */
export function openPluginStore(dataDir: string, workspaceId: string, key: () => Buffer): PluginStore {
  const root = join(dataDir, "plugins", workspaceId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const statePath = join(root, "state.json"), secretsPath = join(root, "secrets.json"), expiredPath = join(root, "expired.json");
  const recs = new Map<string, PluginRecord>(readJsonFile<PluginRecord[]>(statePath, []).map((r) => [r.id, r]));
  const sealed = readJsonFile<Record<string, Record<string, { v: string; at: string }>>>(secretsPath, {});
  const saveState = () => writeAtomic(statePath, JSON.stringify([...recs.values()]));
  const saveSecrets = () => writeAtomic(secretsPath, JSON.stringify(sealed));
  const dirOf = (id: string) => join(root, id);
  const tombs = new Map(Object.entries(readJsonFile<Record<string, { id: string; at: string }>>(expiredPath, {})));
  const saveTombs = () => writeAtomic(expiredPath, JSON.stringify(Object.fromEntries(tombs)));
  /** Drops tombstones past their keep (or unreadable) and the oldest past the cap; true when any went. */
  const pruneTombs = (now: Date): boolean => {
    const before = tombs.size;
    for (const [k, v] of tombs) {
      const at = Date.parse(v?.at);
      if (typeof v?.id !== "string" || !Number.isFinite(at) || now.getTime() - at >= PLUGIN_EXPIRED_KEEP_MS) tombs.delete(k);
    }
    if (tombs.size > PLUGIN_EXPIRED_MAX) {
      const oldest = [...tombs].sort((a, b) => Date.parse(a[1].at) - Date.parse(b[1].at)).slice(0, tombs.size - PLUGIN_EXPIRED_MAX);
      for (const [k] of oldest) tombs.delete(k);
    }
    return tombs.size !== before;
  };

  return {
    list: () => [...recs.values()].sort((a, b) => a.id.localeCompare(b.id)),
    get: (id) => recs.get(id),
    put(r) { recs.set(r.id, r); saveState(); },
    packagePath: (id, version) => join(dirOf(id), `${version}.orcieplugin`),
    savePackage(id, version, bytes, signature) {
      mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
      const p = join(dirOf(id), `${version}.orcieplugin`);
      writeAtomic(p, bytes);
      if (signature) writeAtomic(`${p}.sig`, signature);
      else rmSync(`${p}.sig`, { force: true });
      return p;
    },
    dropPackage(id, version) {
      const p = join(dirOf(id), `${version}.orcieplugin`);
      rmSync(p, { force: true }); rmSync(`${p}.sig`, { force: true });
      rmSync(join(dirOf(id), version), { recursive: true, force: true });
    },
    unpack(id, version, digest) {
      const out = join(dirOf(id), version);
      if (existsSync(out)) return out;
      const bytes = readFileSync(join(dirOf(id), `${version}.orcieplugin`));
      if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error(`plugin ${id} ${version}: the package doesn't match its digest`);
      const tar = readTar(bytes);
      if (!tar.ok) throw new Error(`plugin ${id} ${version}: ${tar.code}`);
      const tmp = `${out}.${process.pid}.unpacking`;
      rmSync(tmp, { recursive: true, force: true });
      const inside = (path: string) => {
        const to = resolve(tmp, path), rel = relative(tmp, to);
        if (rel === "" || rel.startsWith("..") || rel.split(sep).includes("..")) throw new Error(`plugin ${id} ${version}: unsafe path`);
        return to;
      };
      try {
        mkdirSync(tmp, { mode: 0o755 }); chmodSync(tmp, 0o755);
        const dir = (d: string) => { mkdirSync(d, { recursive: true, mode: 0o755 }); };
        for (const d of tar.dirs) dir(inside(d));
        for (const f of tar.files) {
          const to = inside(f.path);
          dir(dirname(to));
          writeFileSync(to, f.data, { mode: 0o644 });
          chmodSync(to, 0o644);
        }
        // mkdir's mode is masked by the umask; set every folder to 0755 explicitly.
        for (const d of tar.dirs) chmodSync(inside(d), 0o755);
        renameSync(tmp, out);
      } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
      return out;
    },
    setSecret(id, name, value, at) {
      (sealed[id] ??= {})[name] = { v: sealSecret(key(), VAULT_NS(id), name, value), at: at.toISOString() };
      saveSecrets();
    },
    secret(id, name) {
      const s = sealed[id]?.[name];
      return s === undefined ? undefined : openSecret(key(), VAULT_NS(id), name, s.v);
    },
    secretNames: (id) => Object.keys(sealed[id] ?? {}).sort(),
    secretSetAt: (id, name) => sealed[id]?.[name]?.at,
    dropSecret(id, name) {
      if (!sealed[id] || !(name in sealed[id]!)) return;
      delete sealed[id]![name];
      saveSecrets();
    },
    remove(id) {
      if (sealed[id]) { delete sealed[id]; saveSecrets(); }
      recs.delete(id); saveState();
      rmSync(dirOf(id), { recursive: true, force: true });
    },
    markExpired(pendingId, id, at) {
      tombs.set(pendingId, { id, at: at.toISOString() });
      pruneTombs(at);
      saveTombs();
    },
    expiredId(pendingId, now) {
      if (tombs.size === 0) return undefined;
      if (pruneTombs(now)) saveTombs();
      return tombs.get(pendingId)?.id;
    },
  };
}
