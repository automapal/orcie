// #1440 slice 5: where installed plugins live on disk (docs/design/plugin-host.md §6, §7) [automapal-orcie-be-2].
// <dataDir>/plugins/<workspaceId>/
//   state.json            the records (ids, install ids, author keys, versions, grants, on/off); mode 0600
//   secrets.json          the secret slots' values, each sealed like a vault item under vault id `plugin:<id>`, with when it was set; mode 0600
//   <id>/<version>.orcieplugin (+ .sig)   each version's package, kept so an update can roll back
// Every file is written to a temporary name and renamed, so a crash leaves the old file or the new one, never half of one.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginBadge, PluginGrants, PluginManifest } from "@orcie/contract";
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
  /** #1538 [automapal-orcie-be]: set when the upload came from the plugin store (plugin-store.md §5); approve copies it to the record. */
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
  /** #1538: "store" when the approved version came from the plugin store; absent for a sideload. Only a store plugin auto-updates (§5.2). */
  readonly source?: "store";
}

export interface PluginStore {
  list(): PluginRecord[];
  get(id: string): PluginRecord | undefined;
  put(r: PluginRecord): void;
  /** Writes one version's package (and its `.sig`); returns the package's path. */
  savePackage(id: string, version: string, bytes: Uint8Array, signature?: Uint8Array): string;
  packagePath(id: string, version: string): string;
  /** Deletes one version's package and `.sig` (an upload that was dropped or replaced). */
  dropPackage(id: string, version: string): void;
  setSecret(id: string, name: string, value: string, at: Date): void;
  /** The plaintext, for the host's fetch (slice 3). Never sent to a client. */
  secret(id: string, name: string): string | undefined;
  secretNames(id: string): string[];
  /** When each filled slot was set (ISO), for the Settings row. */
  secretSetAt(id: string, name: string): string | undefined;
  dropSecret(id: string, name: string): void;
  /** Remove: the record, the packages and the secrets. */
  remove(id: string): void;
}

const VAULT_NS = (id: string) => `plugin:${id}`;

/** Writes to a temp file (0600) and renames it over `path`. */
export function writeAtomic(path: string, data: string | Uint8Array) {
  const t = `${path}.${process.pid}.tmp`;
  writeFileSync(t, data, { mode: 0o600 });
  chmodSync(t, 0o600);
  renameSync(t, path);
}
function readJsonFile<T>(path: string, empty: T): T {
  if (!existsSync(path)) return empty;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** `key` is called only when a secret is sealed or opened, so a server without a key still lists and installs plugins. */
export function openPluginStore(dataDir: string, workspaceId: string, key: () => Buffer): PluginStore {
  const root = join(dataDir, "plugins", workspaceId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const statePath = join(root, "state.json"), secretsPath = join(root, "secrets.json");
  const recs = new Map<string, PluginRecord>(readJsonFile<PluginRecord[]>(statePath, []).map((r) => [r.id, r]));
  const sealed = readJsonFile<Record<string, Record<string, { v: string; at: string }>>>(secretsPath, {});
  const saveState = () => writeAtomic(statePath, JSON.stringify([...recs.values()]));
  const saveSecrets = () => writeAtomic(secretsPath, JSON.stringify(sealed));
  const dirOf = (id: string) => join(root, id);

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
  };
}
