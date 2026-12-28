// #1538 [automapal-orcie-be-4]: the plugin store's update check and auto-update rule (docs/design/plugin-store.md §5.1, §5.2).
// Pure decisions over a view of the store index (`updateFor`, `autoUpdateFor`, `storeRowUpdate`) plus `runAutoUpdates`, which acts
// on them through the plugin host (upload, then approve with the current grants). Fetching and caching the index, the timer and
// the store routes live elsewhere and call in here.
import { PLUGIN_API_VERSION } from "@orcie/contract";
import { apiSatisfies, parseApiRange } from "@orcie/plugin-sdk";
import type { PluginRecord, PluginStore } from "../adapters/plugin-store.js";
import type { StoreSettings } from "../adapters/plugin-store-settings.js";
import { compareVersions, type PluginHost } from "./plugins.js";

/** §3.1 a version's `grants` summary: a hint only (ports by category); the upload's `moreGrants` is the check that counts. */
export interface StoreGrantsHint {
  readonly net: readonly string[];
  readonly secrets: readonly { readonly name: string; readonly url?: true }[];
  readonly ports: readonly ("notify" | "signin" | "hooks")[];
  readonly people: readonly string[];
}
export interface StoreIndexVersion {
  readonly version: string; readonly orcieApi: string; readonly badge: "verified" | "unverified"; readonly grants?: StoreGrantsHint;
}
export interface StoreIndexPlugin { readonly id: string; readonly authorKey: string; readonly versions: readonly StoreIndexVersion[] }
/** What this module needs of the store index: its plugins, and whether the cached copy is stale (§5.2 rule 7). */
export interface StoreIndexView { readonly stale: boolean; readonly plugins: readonly StoreIndexPlugin[] }
/** The workspace's switch and, for one plugin, the versions whose automatic update failed to start and those whose downloaded
 *  package asked for more grants than the index hint said (`StoreSettings.moreGrants`). */
export interface AutoUpdateSettings { readonly autoUpdate: boolean; readonly failed: readonly string[]; readonly moreGrants?: readonly string[] }

export type AutoUpdateSkip =
  | "not_store" | "owner_reviewing" | "switch_off" | "stale" | "author_key" | "no_update" | "major" | "not_verified" | "failed_before" | "more_grants";
export type AutoUpdateDecision = { ok: true; version: string } | { ok: false; reason: AutoUpdateSkip };

export type AutoUpdateOutcome =
  | { id: string; outcome: "skipped"; reason: Exclude<AutoUpdateSkip, "no_update"> }
  | { id: string; version: string; outcome: "updated" }
  | { id: string; version: string; outcome: "refused"; reason: "not_verified" }
  | { id: string; version: string; outcome: "failed"; reason: string };

const major = (v: string) => Number(v.split(".")[0]);
const fits = (orcieApi: string) => {
  const range = parseApiRange(orcieApi);
  return range !== undefined && apiSatisfies(range, PLUGIN_API_VERSION);
};
const entryFor = (r: PluginRecord, index: StoreIndexView) => index.plugins.find((p) => p.id === r.id);
/** Newer versions whose orcieApi fits this server, highest first (any author key). */
const newer = (r: PluginRecord, index: StoreIndexView): StoreIndexVersion[] => {
  const cur = r.current?.version;
  const e = entryFor(r, index);
  if (!cur || !e) return [];
  return e.versions.filter((v) => compareVersions(v.version, cur) > 0 && fits(v.orcieApi)).sort((a, b) => compareVersions(b.version, a.version));
};
/** §5.2 rule 6, ahead of any download: whether the index's hint asks for a host, secret, port category or people grant the
 *  current version doesn't hold. No hint, no answer here; the upload's `moreGrants` still decides. */
const hintAsksMore = (r: PluginRecord, v: StoreIndexVersion): boolean => {
  const h = v.grants, g = r.current?.grants;
  if (!h) return false;
  if (!g) return true;
  return h.net.some((n) => !g.net.includes(n)) || h.secrets.some((x) => !g.secrets.includes(x.name))
    || h.ports.some((c) => !(g.ports[c]?.length)) || h.people.some((p) => !(g.people as readonly string[]).includes(p));
};
const sameKey = (r: PluginRecord, index: StoreIndexView) => r.authorKey !== undefined && entryFor(r, index)?.authorKey === r.authorKey;

/** §5.1: the update the row offers (store install or upload, Verified or not), or undefined. */
export function updateFor(r: PluginRecord, index: StoreIndexView): { version: string } | undefined {
  if (!sameKey(r, index)) return undefined;
  const top = newer(r, index)[0];
  return top ? { version: top.version } : undefined;
}

/** §5.2 with, for `more_grants`, the held version (#1538 [automapal-orcie-be]). */
type Decision = { ok: true; version: string } | { ok: false; reason: AutoUpdateSkip; held?: string };
function decide(r: PluginRecord, index: StoreIndexView, s: AutoUpdateSettings): Decision {
  const no = (reason: AutoUpdateSkip): Decision => ({ ok: false, reason });
  if (r.source !== "store") return no("not_store");
  if (r.pending) return no("owner_reviewing");
  if (!s.autoUpdate) return no("switch_off");
  if (index.stale) return no("stale");
  const all = newer(r, index);
  if (all.length && !sameKey(r, index)) return no("author_key");
  if (!all.length) return no("no_update");
  const same = all.filter((v) => major(v.version) === major(r.current!.version));
  if (!same.length) return no("major");
  const verified = same.filter((v) => v.badge === "verified");
  if (!verified.length) return no("not_verified");
  const fresh = verified.filter((v) => !s.failed.includes(v.version));
  if (!fresh.length) return no("failed_before");
  if (hintAsksMore(r, fresh[0]!) || s.moreGrants?.includes(fresh[0]!.version)) return { ok: false, reason: "more_grants", held: fresh[0]!.version };
  return { ok: true, version: fresh[0]!.version };
}

/** §5.2: whether, and to which version, the plugin would update by itself now. */
export function autoUpdateFor(r: PluginRecord, index: StoreIndexView, s: AutoUpdateSettings): AutoUpdateDecision {
  const d = decide(r, index, s);
  return d.ok ? d : { ok: false, reason: d.reason };
}

/** #1538 [automapal-orcie-be] (plugin-store.md §8 item 8): the version held because it needs more grants, or undefined. */
export function heldFor(r: PluginRecord, index: StoreIndexView, s: AutoUpdateSettings): string | undefined {
  const d = decide(r, index, s);
  return d.ok ? undefined : d.held;
}

/** The store row's `update` field (§7): the offered version and whether it would install by itself. */
export function storeRowUpdate(r: PluginRecord, index: StoreIndexView, s: AutoUpdateSettings): { version: string; auto: boolean } | undefined {
  const u = updateFor(r, index);
  if (!u) return undefined;
  const a = autoUpdateFor(r, index, s);
  return { version: u.version, auto: a.ok && a.version === u.version };
}

export interface RunAutoUpdates {
  readonly host: PluginHost;
  readonly store: PluginStore;
  readonly settings: StoreSettings;
  readonly index: StoreIndexView;
  /** Downloads one version's package and `.sig` from the store; undefined (or a throw) when the download fails. */
  readonly fetchPackage: (id: string, version: string) => Promise<{ bytes: Uint8Array; signature: Uint8Array } | undefined>;
  /** #1538 [automapal-orcie-be]: writes `plugin.store.held <id> <version>` once per held version (`StoreSettings.held`). */
  readonly audit?: (kind: string, detail: string) => void;
}

/**
 * §5.2: applies every automatic update due now, one plugin at a time. A plugin with nothing newer is left out of the result. A
 * failed start rolls back (the host restarts the old version), the pending upload is cancelled and the version is remembered so the
 * automatic path doesn't offer it again. A package that asks for more grants than the index hint said is cancelled and its version
 * remembered the same way, so it isn't downloaded again; a failed download is simply tried on the next run. Each held version
 * (more grants, from the hint or the package) is audited once as `plugin.store.held <id> <version>`, not on every run.
 */
export async function runAutoUpdates(o: RunAutoUpdates): Promise<AutoUpdateOutcome[]> {
  const out: AutoUpdateOutcome[] = [];
  const held = (id: string, version: string) => {
    if (!o.audit || o.settings.held(id).includes(version)) return;
    o.settings.markHeld(id, version);
    o.audit("plugin.store.held", `${id} ${version}`);
  };
  for (const r of o.store.list()) {
    if (!r.current) continue;
    const d = decide(r, o.index, { autoUpdate: o.settings.autoUpdate(), failed: o.settings.failed(r.id), moreGrants: o.settings.moreGrants(r.id) });
    if (!d.ok) {
      if (d.held !== undefined) held(r.id, d.held);
      if (d.reason !== "no_update") out.push({ id: r.id, outcome: "skipped", reason: d.reason });
      continue;
    }
    const { version } = d;
    const failed = (reason: string) => out.push({ id: r.id, version, outcome: "failed", reason });
    const got = await o.fetchPackage(r.id, version).catch(() => undefined);
    if (!got) { failed("download_failed"); continue; }
    const up = await o.host.upload(got.bytes, got.signature, "store auto");
    if (!up.ok) { failed(up.code); continue; }
    const { pendingId, badge, manifest, update } = up.value;
    if (badge !== "verified" || manifest.id !== r.id || manifest.version !== version) {
      await o.host.cancel(pendingId);
      out.push({ id: r.id, version, outcome: "refused", reason: "not_verified" });
      continue;
    }
    // §5.2 rule 6: more grants is never automatic. Cancel the upload so nothing is held; the row offers the update to the owner.
    // The index hint undercounted, so remember the version: later runs skip it without downloading it again (#501).
    // No `update` means the host doesn't hold the installed version: that says nothing about grants, so cancel and retry next run.
    if (!update) {
      await o.host.cancel(pendingId);
      failed("not_installed");
      continue;
    }
    if (update.moreGrants) {
      // Remember the version only once the upload is really gone; a failed cancel leaves it pending (owner_reviewing next run).
      const c = await o.host.cancel(pendingId);
      if (!c.ok) { failed(c.code); continue; }
      o.settings.markMoreGrants(r.id, version);
      held(r.id, version);
      out.push({ id: r.id, outcome: "skipped", reason: "more_grants" });
      continue;
    }
    // No `grants`: everything requested, which is within the current grants (moreGrants is false). No secrets: the current ones stay.
    const ap = await o.host.approve(r.id, { pendingId }, "store auto");
    if (!ap.ok) {
      if (o.store.get(r.id)?.pending?.pendingId === pendingId) await o.host.cancel(pendingId);
      if (ap.code === "start_failed") o.settings.markFailed(r.id, version);
      failed(ap.code);
      continue;
    }
    out.push({ id: r.id, version, outcome: "updated" });
  }
  return out;
}
