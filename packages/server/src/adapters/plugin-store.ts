// #1440 slice 5: where installed plugins live on disk (docs/design/plugin-host.md §6, §7) [automapal-orcie-be-2].
// <dataDir>/plugins/<workspaceId>/
//   state.json            the records (ids, install ids, author keys, versions, grants, on/off); mode 0600
//   secrets.json          the secret slots' values, each sealed like a vault item under vault id `plugin:<id>`; mode 0600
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
  /** A pending upload's id for Review and its upload time (ISO); it expires 30 minutes later (plugins-settings-ui.md §8, §11 item 8). */
  readonly pendingId?: string;
  readonly uploadedAt?: string;
}
export interface PluginRecord {
  readonly id: string;
  /** Random per install, so a later install of the same id gets new personRefs (§4, §7). */
  readonly installId: string;
  /** The author key pinned at the first install (§8); absent for an unsigned install. */
  readonly authorKey?: string;
  /** The approved version that runs when enabled. */
  readonly current?: PluginVersion;
  /** Uploaded and not approved yet: the first install, or an update that needs more grants or is unsigned. */
  readonly pending?: PluginVersion;
  readonly enabled: boolean;
}

export interface PluginStore {
  list(): PluginRecord[];
  get(id: string): PluginRecord | undefined;
  put(r: PluginRecord): void;
  /** Writes one version's package (and its `.sig`); returns the package's path. */
  savePackage(id: string, version: string, bytes: Uint8Array, signature?: Uint8Array): string;
  packagePath(id: string, version: string): string;
  /** Deletes one version's package and its `.sig` (an expired pending upload). */
  dropPackage(id: string, version: string): void;
  setSecret(id: string, name: string, value: string): void;
  /** The plaintext, for the host's fetch (slice 3). Never sent to a client. */
  secret(id: string, name: string): string | undefined;
  secretNames(id: string): string[];
  dropSecret(id: string, name: string): void;
  /** Remove: the record, the packages and the secrets. */
  remove(id: string): void;
}

const VAULT_NS = (id: string) => `plugin:${id}`;

function writeAtomic(path: string, data: string | Uint8Array) {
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
  const sealed = readJsonFile<Record<string, Record<string, string>>>(secretsPath, {});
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
    setSecret(id, name, value) {
      (sealed[id] ??= {})[name] = sealSecret(key(), VAULT_NS(id), name, value);
      saveSecrets();
    },
    secret(id, name) {
      const s = sealed[id]?.[name];
      return s === undefined ? undefined : openSecret(key(), VAULT_NS(id), name, s);
    },
    secretNames: (id) => Object.keys(sealed[id] ?? {}).sort(),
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
