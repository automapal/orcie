/**
 * #1538 step 2 [automapal-orcie-be]: the plugin store's index on the server (docs/design/plugin-store.md §2–§7).
 * The index is fetched from the store (an allowlisted host), checked against the index key and the §2.2 rules, and cached under
 * `<dataDir>/plugin-store/`. A refused or failed refresh keeps the last good index. Install downloads a listed package, checks its
 * size and SHA-256 against the index and hands it to the same upload path as a sideload. The update check (§5.1) and the
 * auto-update rule (§5.2) run after each refresh.
 */
import { verify, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { PluginBadge, PluginGrants, PluginSignatureFile } from "@orcie/contract";
import { PLUGIN_API_VERSION, PLUGIN_ID, PLUGIN_ID_MAX, PLUGIN_ID_MIN, PLUGIN_LIMITS, PLUGIN_UNSAFE_TEXT, pluginIndexMessage } from "@orcie/contract";
import {
  apiSatisfies, encodeSignatureFile, isSemver, parseApiRange, parseSignatureFile, sha256Hex, verifyPackageSignatures, type OrciePluginKey,
} from "@orcie/plugin-sdk";
import { writeAtomic, type PluginRecord } from "../adapters/plugin-store.js";
import { STORE_FETCH_LIMITS, StoreFetchError, storeUrlHost, type StoreFetch } from "../adapters/plugin-store-fetch.js";
import { compareVersions, requestedGrants, type PluginFailure, type PluginHost, type PluginResult, type PluginUpload } from "./plugins.js";

export const STORE_DEFAULT_URL = "https://github.com/automapal/orcie-plugins/releases/download/store/index.json";
export const STORE_TIMING = { dueMs: 6 * 3600_000, throttleMs: 60_000, maxLifeMs: 14 * 86400_000 } as const;
const LIMITS = { plugins: 500, versions: 20, summary: 200, text: 64, url: 512, sigBytes: 1024 } as const;
const CATEGORIES = new Set(["notify", "signin", "hooks"]);
const PORTS = new Set(["notify", "signin", "hooks"]);

export type StoreCategory = "notify" | "signin" | "hooks";
export interface StoreGrantsHint {
  readonly net: readonly string[];
  readonly secrets: readonly { readonly name: string; readonly url?: true }[];
  readonly ports: readonly StoreCategory[];
  readonly people: readonly string[];
}
export interface StoreVersion {
  readonly version: string; readonly orcieApi: string; readonly url: string; readonly sha256: string; readonly size: number;
  readonly sig: PluginSignatureFile; readonly grants: StoreGrantsHint; readonly publishedAt: string;
  /** Computed here (§6), never read from the index. */
  readonly badge: Exclude<PluginBadge, "unsigned">;
}
export interface StorePlugin {
  readonly id: string; readonly name: string; readonly author: string; readonly summary: Readonly<Record<string, string>>;
  readonly categories: readonly StoreCategory[]; readonly source: string; readonly authorKey: string; readonly versions: readonly StoreVersion[];
}
export interface StoreIndex { readonly seq: number; readonly generatedAt: string; readonly expiresAt: string; readonly plugins: readonly StorePlugin[] }

/** §7. */
export interface StoreRow {
  readonly id: string; readonly name: string; readonly author: string; readonly summary: Readonly<Record<string, string>>;
  readonly categories: readonly StoreCategory[]; readonly source: string;
  readonly latest: { readonly version: string; readonly badge: PluginBadge; readonly grants: StoreGrantsHint; readonly size: number; readonly publishedAt: string };
  readonly installed?: { readonly version: string; readonly badge: PluginBadge };
  readonly update?: { readonly version: string; readonly auto: boolean };
}
export interface StoreView {
  readonly seq: number | null; readonly generatedAt: string | null; readonly fetchedAt: string | null; readonly stale: boolean;
  readonly offline?: true; readonly lastError?: string; readonly autoUpdate: boolean; readonly plugins: readonly StoreRow[];
}

export type IndexCode = "index_version" | "index_rollback" | "index_signature" | "index_malformed" | "too_big";
export type IndexCheck = { ok: true; index: StoreIndex; dropped: string[] } | { ok: false; code: IndexCode; detail?: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: readonly string[], optional: readonly string[] = []) =>
  keys.every((k) => k in o) && Object.keys(o).every((k) => keys.includes(k) || optional.includes(k));
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !PLUGIN_UNSAFE_TEXT.test(v);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isoMs = (v: unknown): number | undefined => (typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : undefined);
const strList = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every((x) => text(x, 255)) && new Set(v).size === v.length;
const KID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[0-9a-f]{64}$/;
const SIG64 = (s: unknown) => typeof s === "string" && /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s, "base64url").length === 64 && Buffer.from(s, "base64url").toString("base64url") === s;
const validId = (id: unknown): id is string => typeof id === "string" && id.length >= PLUGIN_ID_MIN && id.length <= PLUGIN_ID_MAX && PLUGIN_ID.test(id);

function grantsHint(v: unknown): StoreGrantsHint | undefined {
  if (!isObj(v) || !only(v, ["net", "secrets", "ports", "people"])) return undefined;
  if (!strList(v.net, 64) || !strList(v.people, 8) || !Array.isArray(v.ports) || !Array.isArray(v.secrets) || v.secrets.length > 32) return undefined;
  if (!v.ports.every((p) => typeof p === "string" && PORTS.has(p)) || new Set(v.ports).size !== v.ports.length) return undefined;
  for (const s of v.secrets) {
    if (!isObj(s) || !only(s, ["name"], ["url"]) || !text(s.name, 64) || (s.url !== undefined && s.url !== true)) return undefined;
  }
  return { net: v.net, secrets: v.secrets as StoreGrantsHint["secrets"], ports: v.ports as StoreCategory[], people: v.people };
}

/**
 * The §2.2 and §2.3 checks. Any rule broken refuses the whole index; a version whose download host isn't allowed, or whose
 * signature doesn't hold, is dropped (named in `dropped`) and a plugin left with no versions isn't listed.
 */
export function validateIndex(o: {
  bytes: Uint8Array; sigBytes: Uint8Array; key: KeyObject; cachedSeq?: number; hosts: ReadonlySet<string>;
  orcieKeys?: readonly OrciePluginKey[];
}): IndexCheck {
  const bad = (detail: string): IndexCheck => ({ ok: false, code: "index_malformed", detail });
  if (o.bytes.byteLength > STORE_FETCH_LIMITS.indexBytes) return { ok: false, code: "too_big" };
  if (o.sigBytes.byteLength > LIMITS.sigBytes) return { ok: false, code: "index_signature" };
  let j: unknown, s: unknown;
  try { j = JSON.parse(Buffer.from(o.bytes).toString("utf8")); } catch { return bad("json"); }
  try { s = JSON.parse(Buffer.from(o.sigBytes).toString("utf8")); } catch { return { ok: false, code: "index_signature" }; }
  if (!isObj(j)) return bad("json");
  if (j.v !== 1) return { ok: false, code: "index_version" };
  if (!only(j, ["v", "seq", "generatedAt", "expiresAt", "plugins"])) return bad("keys");
  if (typeof j.seq !== "number" || !Number.isSafeInteger(j.seq) || j.seq < 0) return bad("seq");
  if (!isObj(s) || !only(s, ["v", "kid", "sig"]) || s.v !== 1 || typeof s.kid !== "string" || !KID.test(s.kid) || !SIG64(s.sig)) {
    return { ok: false, code: "index_signature" };
  }
  // The signed line names the seq, so a signature over one index can't be moved to another with the JSON seq changed.
  const msg = Buffer.from(pluginIndexMessage(j.seq, sha256Hex(o.bytes)));
  if (!verify(null, msg, o.key, Buffer.from(s.sig as string, "base64url"))) return { ok: false, code: "index_signature" };
  if (o.cachedSeq !== undefined && j.seq < o.cachedSeq) return { ok: false, code: "index_rollback" };
  const gen = isoMs(j.generatedAt), exp = isoMs(j.expiresAt);
  if (gen === undefined || exp === undefined || exp < gen || exp - gen > STORE_TIMING.maxLifeMs) return bad("dates");
  if (!Array.isArray(j.plugins) || j.plugins.length > LIMITS.plugins) return bad("plugins");
  const ids = new Set<string>(), plugins: StorePlugin[] = [], dropped: string[] = [];
  for (const p of j.plugins as unknown[]) {
    if (!isObj(p) || !only(p, ["id", "name", "author", "summary", "categories", "source", "authorKey", "versions"])) return bad("plugin");
    if (!validId(p.id) || ids.has(p.id)) return bad("id");
    ids.add(p.id);
    const id = p.id;
    if (!text(p.name, LIMITS.text) || !text(p.author, LIMITS.text)) return bad(`${id} name`);
    if (!isObj(p.summary) || !only(p.summary, ["en"], ["zh-CN"]) || !Object.values(p.summary).every((x) => text(x, LIMITS.summary))) return bad(`${id} summary`);
    if (!Array.isArray(p.categories) || !p.categories.every((c) => typeof c === "string" && CATEGORIES.has(c)) || new Set(p.categories).size !== p.categories.length) return bad(`${id} categories`);
    if (!text(p.source, LIMITS.url) || !p.source.startsWith("https://")) return bad(`${id} source`);
    if (typeof p.authorKey !== "string") return bad(`${id} authorKey`);
    if (!Array.isArray(p.versions) || p.versions.length === 0 || p.versions.length > LIMITS.versions) return bad(`${id} versions`);
    const versions: StoreVersion[] = [];
    let prev: string | undefined;
    for (const v of p.versions as unknown[]) {
      if (!isObj(v) || !only(v, ["version", "orcieApi", "url", "sha256", "size", "sig", "grants", "publishedAt"])) return bad(`${id} version`);
      if (typeof v.version !== "string" || !isSemver(v.version) || v.version.includes("-") || v.version.includes("+")) return bad(`${id} version`);
      if (prev !== undefined && compareVersions(v.version, prev) >= 0) return bad(`${id} order`);
      prev = v.version;
      if (typeof v.orcieApi !== "string" || !parseApiRange(v.orcieApi)) return bad(`${id} orcieApi`);
      if (typeof v.sha256 !== "string" || !SHA.test(v.sha256)) return bad(`${id} sha256`);
      if (typeof v.size !== "number" || !Number.isSafeInteger(v.size) || v.size < 1 || v.size > PLUGIN_LIMITS.packageBytes) return bad(`${id} size`);
      if (isoMs(v.publishedAt) === undefined) return bad(`${id} publishedAt`);
      if (typeof v.url !== "string" || v.url.length > LIMITS.url) return bad(`${id} url`);
      const grants = grantsHint(v.grants);
      if (!grants) return bad(`${id} grants`);
      const sig = isObj(v.sig) ? parseSignatureFile(Buffer.from(JSON.stringify(v.sig))) : undefined;
      if (!sig || sig.author.key !== p.authorKey) return bad(`${id} sig`);
      const host = storeUrlHost(v.url);
      if (!host || !o.hosts.has(host)) { dropped.push(`${id} ${v.version} host`); continue; }
      const c = verifyPackageSignatures({ id, version: v.version, digest: v.sha256, signature: Buffer.from(JSON.stringify(sig)), orcieKeys: o.orcieKeys });
      if (!c.ok || c.badge === "unsigned") { dropped.push(`${id} ${v.version} signature`); continue; }
      versions.push({
        version: v.version, orcieApi: v.orcieApi, url: v.url, sha256: v.sha256, size: v.size, sig, grants,
        publishedAt: v.publishedAt as string, badge: c.badge,
      });
    }
    if (versions.length === 0) continue;
    plugins.push({
      id, name: p.name, author: p.author, summary: p.summary as Record<string, string>, categories: p.categories as StoreCategory[],
      source: p.source, authorKey: p.authorKey, versions,
    });
  }
  return { ok: true, index: { seq: j.seq, generatedAt: j.generatedAt as string, expiresAt: j.expiresAt as string, plugins }, dropped };
}

const fits = (v: StoreVersion) => { const r = parseApiRange(v.orcieApi); return !!r && apiSatisfies(r, PLUGIN_API_VERSION); };
const major = (v: string) => v.split(".")[0];

/** The approve ticks for an auto-update: what the new version asks for that the current version already has (§5.2). */
export function currentTicks(want: PluginGrants, cur: PluginGrants) {
  const keep = (a: readonly string[], b: readonly string[]) => a.filter((x) => b.includes(x));
  const ids = (k: "signin" | "notify") => keep((want.ports[k] ?? []).map((e) => e.id), (cur.ports[k] ?? []).map((e) => e.id));
  return {
    net: keep(want.net, cur.net), secrets: keep(want.secrets, cur.secrets), people: keep(want.people as string[], cur.people as string[]),
    ports: { signin: ids("signin"), notify: ids("notify"), hooks: keep((want.ports.hooks ?? []).map((e) => e.path), (cur.ports.hooks ?? []).map((e) => e.path)) },
  };
}

export interface PluginStoreIndex {
  view(refresh: boolean): Promise<StoreView>;
  install(id: string, body: unknown): Promise<PluginResult<PluginUpload & { store: { version: string; seq: number } }>>;
  setAutoUpdate(body: unknown): PluginResult<{ autoUpdate: boolean }>;
  /** A refresh if one is due, then the update check; the server calls it every 6 hours. */
  tick(): Promise<void>;
  /** The refresh in flight and the auto-updates it started, for tests. */
  settled(): Promise<void>;
}

interface Prefs { autoUpdate: boolean; failed: string[] }

export function createPluginStoreIndex(o: {
  dataDir: string; prefsDir: string; url?: string; key?: KeyObject; hosts: readonly string[]; fetch: StoreFetch;
  now: () => Date; audit: (kind: string, detail: string) => void; plugins: PluginHost; records: () => PluginRecord[];
  orcieKeys?: readonly OrciePluginKey[]; log?: (line: string) => void;
}): PluginStoreIndex {
  const url = o.url ?? STORE_DEFAULT_URL;
  const root = join(o.dataDir, "plugin-store");
  const indexPath = join(root, "index.json"), sigPath = join(root, "index.json.sig"), prefsPath = join(o.prefsDir, "store.json");
  const hosts = new Set(o.hosts.map((h) => h.toLowerCase()));
  const log = o.log ?? (() => undefined);
  let index: StoreIndex | undefined, fetchedAt: number | undefined, lastError: string | undefined, lastTry = -Infinity;
  let inflight: Promise<void> | undefined, updating: Promise<void> | undefined;
  let prefs: Prefs = { autoUpdate: true, failed: [] };
  try {
    if (existsSync(prefsPath)) {
      const p = JSON.parse(readFileSync(prefsPath, "utf8")) as Partial<Prefs>;
      prefs = { autoUpdate: p.autoUpdate !== false, failed: Array.isArray(p.failed) ? p.failed.filter((x) => typeof x === "string") : [] };
    }
  } catch { /* a broken prefs file reads as the defaults */ }
  const savePrefs = () => { mkdirSync(o.prefsDir, { recursive: true, mode: 0o700 }); writeAtomic(prefsPath, JSON.stringify(prefs)); };

  if (o.key && existsSync(indexPath) && existsSync(sigPath)) {
    const c = validateIndex({ bytes: readFileSync(indexPath), sigBytes: readFileSync(sigPath), key: o.key, hosts, orcieKeys: o.orcieKeys });
    if (c.ok) { index = c.index; fetchedAt = statSync(indexPath).mtimeMs; }
    else log(`plugin store: the cached index is refused (${c.code})`);
  }

  const nowMs = () => o.now().getTime();
  const stale = () => !!index && nowMs() > Date.parse(index.expiresAt);
  const due = () => fetchedAt === undefined || nowMs() - fetchedAt >= STORE_TIMING.dueMs;

  async function doRefresh(): Promise<void> {
    const key = o.key!;
    lastTry = nowMs();
    try {
      const [a, b] = await Promise.all([o.fetch(url, STORE_FETCH_LIMITS.indexBytes), o.fetch(`${url}.sig`, LIMITS.sigBytes)]);
      const c = validateIndex({ bytes: a.bytes, sigBytes: b.bytes, key, cachedSeq: index?.seq, hosts, orcieKeys: o.orcieKeys });
      if (!c.ok) throw new Error(c.code);
      for (const d of c.dropped) log(`plugin store: dropped ${d}`);
      mkdirSync(root, { recursive: true, mode: 0o700 });
      writeAtomic(sigPath, b.bytes);
      writeAtomic(indexPath, a.bytes);
      const t = o.now();
      utimesSync(indexPath, t, t);
      index = c.index; fetchedAt = t.getTime(); lastError = undefined;
      o.audit("plugin.store.refreshed", `seq ${c.index.seq}`);
    } catch (e) {
      lastError = e instanceof StoreFetchError ? e.code : e instanceof Error && /^[a-z_]+$/.test(e.message) ? e.message : "unreachable";
      o.audit("plugin.store.refreshed", `failed ${lastError}`);
      return;
    }
    kickUpdates();
  }
  /** One refresh at a time, and at most one attempt a minute. */
  function refresh(force: boolean): Promise<void> {
    if (!o.key) return Promise.resolve();
    if (inflight) return inflight;
    if (!force && !due()) return Promise.resolve();
    if (nowMs() - lastTry < STORE_TIMING.throttleMs) return Promise.resolve();
    inflight = doRefresh().finally(() => { inflight = undefined; });
    return inflight;
  }

  /** The newest version that fits this server's plugin API. */
  const newest = (p: StorePlugin, pred: (v: StoreVersion) => boolean = () => true) => p.versions.find((v) => fits(v) && pred(v));
  const updateFor = (p: StorePlugin, r: PluginRecord | undefined) =>
    r?.current && r.authorKey === p.authorKey ? newest(p, (v) => compareVersions(v.version, r.current!.version) > 0) : undefined;
  /** §5.2 less the grants check, which only the upload can answer. */
  const autoFits = (r: PluginRecord, v: StoreVersion) =>
    prefs.autoUpdate && !stale() && r.source === "store" && v.badge === "verified" && major(v.version) === major(r.current!.version)
    && !prefs.failed.includes(`${r.id}@${v.version}`);

  async function download(id: string, v: StoreVersion): Promise<Uint8Array | PluginFailure> {
    let got;
    try {
      got = await o.fetch(v.url, PLUGIN_LIMITS.packageBytes);
    } catch (e) {
      const code = e instanceof StoreFetchError ? e.code : "unreachable";
      o.audit("plugin.store.download", `${id} ${v.version} ${storeUrlHost(v.url) ?? "-"} ${code} -`);
      return { ok: false, status: 502, code };
    }
    o.audit("plugin.store.download", `${id} ${v.version} ${got.host} ${got.status} ${got.ms}`);
    if (got.bytes.byteLength !== v.size || sha256Hex(got.bytes) !== v.sha256) {
      o.audit("plugin.refused", `${id} digest_mismatch`);
      return { ok: false, status: 502, code: "digest_mismatch" };
    }
    return got.bytes;
  }

  async function autoUpdate(r: PluginRecord, v: StoreVersion) {
    const mark = (code?: string) => {
      if (code === "busy" || code === "needs_docker") return; // not this version's fault; the next check tries again
      prefs.failed = [...prefs.failed.filter((x) => x !== `${r.id}@${v.version}`), `${r.id}@${v.version}`].slice(-200);
      savePrefs();
    };
    const bytes = await download(r.id, v);
    if (!(bytes instanceof Uint8Array)) return;
    const up = await o.plugins.upload(bytes, Buffer.from(encodeSignatureFile(v.sig)), { source: "store", auto: true });
    if (!up.ok) { mark(up.code); return; }
    // The package's own check is the badge that counts; a held update (more grants) waits for the owner.
    if (up.value.badge !== "verified") { await o.plugins.cancel(up.value.pendingId); mark(); return; }
    if (!up.value.update || up.value.update.moreGrants) return;
    const want = o.records().find((x) => x.id === r.id)?.pending;
    if (!want?.manifest || !r.current?.grants) return;
    const ticks = currentTicks(requestedGrants(want.manifest), r.current.grants);
    const ok = await o.plugins.approve(r.id, { pendingId: up.value.pendingId, grants: ticks }, "auto");
    if (!ok.ok) {
      // A failed swap rolled back to the running version (the existing update path); this version isn't tried again by itself.
      await o.plugins.cancel(up.value.pendingId);
      mark(ok.code);
    }
  }
  async function runUpdates() {
    if (!index || stale() || !prefs.autoUpdate) return;
    for (const r of o.records()) {
      if (r.source !== "store" || !r.current || r.pending) continue;
      const p = index.plugins.find((x) => x.id === r.id);
      const v = p && updateFor(p, r);
      if (!v || !autoFits(r, v)) continue;
      try { await autoUpdate(r, v); } catch (e) { log(`plugin store: auto-update ${r.id} ${v.version} failed: ${String(e)}`); }
    }
  }
  function kickUpdates() {
    if (updating) return;
    updating = runUpdates().finally(() => { updating = undefined; });
  }

  return {
    async view(force) {
      await refresh(force);
      const recs = new Map(o.records().map((r) => [r.id, r]));
      const head = { autoUpdate: prefs.autoUpdate, fetchedAt: fetchedAt === undefined ? null : new Date(fetchedAt).toISOString() };
      if (!index) {
        return { seq: null, generatedAt: null, ...head, stale: false, offline: true, lastError: o.key ? lastError : "store_disabled", plugins: [] };
      }
      const rows: StoreRow[] = [];
      for (const p of index.plugins) {
        const v = newest(p);
        if (!v) continue;
        const r = recs.get(p.id);
        const u = updateFor(p, r);
        rows.push({
          id: p.id, name: p.name, author: p.author, summary: p.summary, categories: p.categories, source: p.source,
          latest: { version: v.version, badge: v.badge, grants: v.grants, size: v.size, publishedAt: v.publishedAt },
          ...(r?.current ? { installed: { version: r.current.version, badge: r.current.badge } } : {}),
          ...(u && r ? { update: { version: u.version, auto: autoFits(r, u) } } : {}),
        });
      }
      return { seq: index.seq, generatedAt: index.generatedAt, ...head, stale: stale(), ...(lastError ? { lastError } : {}), plugins: rows };
    },

    async install(id, body) {
      if (body !== undefined && (!isObj(body) || !only(body, [], ["version"]) || (body.version !== undefined && typeof body.version !== "string"))) {
        return { ok: false, status: 400, code: "bad_body" };
      }
      await refresh(false);
      if (!index) return { ok: false, status: 503, code: "store_offline" };
      const p = index.plugins.find((x) => x.id === id);
      const want = (body as { version?: string } | undefined)?.version;
      const listed = p && (want === undefined ? p.versions[0] : p.versions.find((v) => v.version === want));
      if (!p || !listed) return { ok: false, status: 404, code: "not_in_store" };
      const v = want === undefined ? newest(p) : fits(listed) ? listed : undefined;
      if (!v) return { ok: false, status: 400, code: "api_mismatch" };
      const bytes = await download(id, v);
      if (!(bytes instanceof Uint8Array)) return bytes;
      const up = await o.plugins.upload(bytes, Buffer.from(encodeSignatureFile(v.sig)), { source: "store" });
      if (!up.ok) return up;
      return { ok: true, status: up.status, value: { ...up.value, store: { version: v.version, seq: index.seq } } };
    },

    setAutoUpdate(body) {
      if (!isObj(body) || !only(body, ["on"]) || typeof body.on !== "boolean") return { ok: false, status: 400, code: "bad_body" };
      if (prefs.autoUpdate !== body.on) {
        prefs = { ...prefs, autoUpdate: body.on };
        savePrefs();
        o.audit("plugin.store.auto_update", body.on ? "on" : "off");
      }
      return { ok: true, status: 200, value: { autoUpdate: prefs.autoUpdate } };
    },

    async tick() {
      await refresh(false);
      kickUpdates();
      await updating;
    },
    async settled() {
      await inflight;
      await updating;
    },
  };
}
