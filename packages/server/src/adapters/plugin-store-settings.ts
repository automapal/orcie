// #1538 [automapal-orcie-be-4]: the workspace's plugin-store settings (docs/design/plugin-store.md §5.1, §5.2), next to the plugin
// records in <dataDir>/plugins/<workspaceId>/store.json (mode 0600, written to a temporary name and renamed):
//   autoUpdate   the **Automatic updates** switch; absent means on (the default)
//   failed       by plugin id, the versions whose automatic update failed to start, so the automatic path doesn't offer them again
//   moreGrants   by plugin id, the versions whose downloaded package asked for more grants than the current ones although the index
//                hint didn't say so, so the automatic path doesn't download them again (#501 [automapal-orcie-be-4])
//   held         by plugin id, the versions already audited as held (`plugin.store.held`, §5.2 rule 6), so each held version is
//                audited once, not on every refresh (#1538 [automapal-orcie-be])
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writeAtomic } from "./plugin-store.js";

export interface StoreSettings {
  autoUpdate(): boolean;
  setAutoUpdate(on: boolean): void;
  /** Versions of `id` whose automatic update failed to start (`start_failed`). */
  failed(id: string): string[];
  markFailed(id: string, version: string): void;
  /** Versions of `id` whose downloaded package asked for more grants (the upload's `moreGrants`) than the index hint said. */
  moreGrants(id: string): string[];
  markMoreGrants(id: string, version: string): void;
  /** Versions of `id` already audited as held for more grants (`plugin.store.held`). */
  held(id: string): string[];
  markHeld(id: string, version: string): void;
}

interface StoreSettingsFile { autoUpdate?: boolean; failed?: Record<string, string[]>; moreGrants?: Record<string, string[]>; held?: Record<string, string[]> }

export function openStoreSettings(dataDir: string, workspaceId: string): StoreSettings {
  const root = join(dataDir, "plugins", workspaceId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, "store.json");
  const s = readJsonFile<StoreSettingsFile>(path, {});
  const save = () => writeAtomic(path, JSON.stringify(s));
  const mark = (key: "failed" | "moreGrants" | "held", id: string, version: string) => {
    const list = ((s[key] ??= {})[id] ??= []);
    if (list.includes(version)) return;
    list.push(version);
    save();
  };
  return {
    autoUpdate: () => s.autoUpdate !== false,
    setAutoUpdate(on) { s.autoUpdate = on; save(); },
    failed: (id) => [...(s.failed?.[id] ?? [])],
    markFailed: (id, version) => mark("failed", id, version),
    moreGrants: (id) => [...(s.moreGrants?.[id] ?? [])],
    markMoreGrants: (id, version) => mark("moreGrants", id, version),
    held: (id) => [...(s.held?.[id] ?? [])],
    markHeld: (id, version) => mark("held", id, version),
  };
}
