// #1538 [automapal-orcie-be-4]: the workspace's plugin-store settings (docs/design/plugin-store.md §5.1, §5.2), next to the plugin
// records in <dataDir>/plugins/<workspaceId>/store.json (mode 0600, written to a temporary name and renamed):
//   autoUpdate   the **Automatic updates** switch; absent means on (the default)
//   failed       by plugin id, the versions whose automatic update failed to start, so the automatic path doesn't offer them again
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writeAtomic } from "./plugin-store.js";

export interface StoreSettings {
  autoUpdate(): boolean;
  setAutoUpdate(on: boolean): void;
  /** Versions of `id` whose automatic update failed to start (`start_failed`). */
  failed(id: string): string[];
  markFailed(id: string, version: string): void;
}

interface StoreSettingsFile { autoUpdate?: boolean; failed?: Record<string, string[]> }

export function openStoreSettings(dataDir: string, workspaceId: string): StoreSettings {
  const root = join(dataDir, "plugins", workspaceId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, "store.json");
  const s = readJsonFile<StoreSettingsFile>(path, {});
  const save = () => writeAtomic(path, JSON.stringify(s));
  return {
    autoUpdate: () => s.autoUpdate !== false,
    setAutoUpdate(on) { s.autoUpdate = on; save(); },
    failed: (id) => [...(s.failed?.[id] ?? [])],
    markFailed(id, version) {
      const list = ((s.failed ??= {})[id] ??= []);
      if (list.includes(version)) return;
      list.push(version);
      save();
    },
  };
}
