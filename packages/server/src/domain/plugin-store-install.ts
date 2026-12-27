// #1538 [automapal-orcie-be-4]: `POST /api/plugins/store/:id/install {version?}` (docs/design/plugin-store.md §5, §7). The version is
// the one asked for or the newest whose orcieApi fits this server; its package is downloaded from the index's `url` and its size
// and sha256 checked against the index before anything else, then it goes through the same upload as a file, with the index's
// signature and `via: "store"`, so approve marks the install `source: "store"`. The answer is the upload's plus `store: {version,
// seq}`. The index and the download are injected: fetching, caching and serving the index live in the store index module.
// Audit: `plugin.store.download <id> <version> <host> <status|code> <ms>` (hosts only, never a URL) and, for a package that isn't the
// one the index lists (other bytes, or a package whose manifest is another id or version), `plugin.refused <id> digest_mismatch`.
import { PLUGIN_API_VERSION, PLUGIN_LIMITS, type PluginSignatureFile } from "@orcie/contract";
import { apiSatisfies, encodeSignatureFile, parseApiRange, sha256Hex } from "@orcie/plugin-sdk";
import type { AuditLog } from "../ports.js";
import { compareVersions, type PluginHost, type PluginResult, type PluginUpload } from "./plugins.js";

/** What this module needs of one index version (the same fields as the store index's). */
export interface StoreInstallVersion {
  readonly version: string; readonly orcieApi: string; readonly url: string; readonly sha256: string; readonly size: number;
  readonly sig: PluginSignatureFile;
}
export interface StoreInstallPlugin { readonly id: string; readonly versions: readonly StoreInstallVersion[] }
export interface StoreInstallIndex { readonly seq: number; readonly plugins: readonly StoreInstallPlugin[] }

/** The store fetch's failure codes (adapters/plugin-store-fetch.ts). */
export type StoreDownloadCode =
  | "store_host_refused" | "private_address" | "unreachable" | "timeout" | "too_big" | "bad_status" | "too_many_redirects";
/** What the download throws; the store fetch's error has the same `code` and `host`. */
export class StoreDownloadError extends Error {
  constructor(readonly code: StoreDownloadCode, readonly host?: string) { super(code); this.name = "StoreDownloadError"; }
}
export interface StoreDownloadResult { readonly bytes: Uint8Array; readonly host: string; readonly status: number; readonly ms: number }
/** Downloads `url`, at most `maxBytes` (more is `too_big`), from a store host only. */
export type StoreDownload = (url: string, maxBytes: number) => Promise<StoreDownloadResult>;

export interface StoreInstallerOptions {
  readonly host: PluginHost;
  /** The current index (a stale one still allows a manual install), or undefined when there is none, fetched or cached. */
  index(): StoreInstallIndex | undefined | Promise<StoreInstallIndex | undefined>;
  readonly download: StoreDownload;
  readonly audit: Pick<AuditLog, "record">;
  readonly now?: () => number;
}
export type StoreInstallAnswer = PluginUpload & { readonly store: { readonly version: string; readonly seq: number } };
export interface StoreInstaller {
  /** `body` is the parsed JSON body, or undefined when there was none. */
  install(id: string, body: unknown): Promise<PluginResult<StoreInstallAnswer>>;
}

const fits = (orcieApi: string) => {
  const range = parseApiRange(orcieApi);
  return range !== undefined && apiSatisfies(range, PLUGIN_API_VERSION);
};
const RANGE = `^${PLUGIN_API_VERSION.split(".")[0]}`;
const fail = (status: number, code: string, extra: { range?: string } = {}) => ({ ok: false as const, status, code, ...extra });

/** undefined or `{}` (the newest that fits), `{version}`, or false for anything else. */
function wanted(body: unknown): { version?: string } | false {
  if (body === undefined) return {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  if (keys.length === 0) return {};
  const v = (body as { version?: unknown }).version;
  return keys.length === 1 && typeof v === "string" && v !== "" ? { version: v } : false;
}

export function createStoreInstaller(o: StoreInstallerOptions): StoreInstaller {
  const now = o.now ?? Date.now;
  const audit = (kind: string, detail: string) => o.audit.record({ kind, detail }, new Date(now()));

  return {
    install: async (id, body) => {
      const want = wanted(body);
      if (!want) return fail(400, "bad_body");
      const index = await o.index();
      if (!index) return fail(503, "store_offline");
      const entry = index.plugins.find((p) => p.id === id);
      if (!entry) return fail(404, "not_in_store");
      let v: StoreInstallVersion | undefined;
      if (want.version !== undefined) {
        v = entry.versions.find((x) => x.version === want.version);
        if (!v) return fail(404, "not_in_store");
        if (!fits(v.orcieApi)) return fail(400, "api_mismatch", { range: RANGE });
      } else {
        v = entry.versions.filter((x) => fits(x.orcieApi)).sort((a, b) => compareVersions(b.version, a.version))[0];
        if (!v) return fail(400, "api_mismatch", { range: RANGE });
      }
      if (!Number.isSafeInteger(v.size) || v.size <= 0 || v.size > PLUGIN_LIMITS.packageBytes) return fail(413, "too_big");

      const mismatch = () => { audit("plugin.refused", `${id} digest_mismatch`); return fail(502, "digest_mismatch"); };
      const t0 = now();
      let got: StoreDownloadResult;
      try {
        got = await o.download(v.url, v.size);
      } catch (e) {
        const code = e instanceof StoreDownloadError ? e.code : "unreachable";
        const host = e instanceof StoreDownloadError && e.host ? e.host : "-";
        audit("plugin.store.download", `${id} ${v.version} ${host} ${code} ${now() - t0}`);
        if (code === "too_big") return mismatch();
        if (code === "store_host_refused" || code === "too_many_redirects") return fail(502, "store_host_refused");
        return fail(502, "download_failed");
      }
      audit("plugin.store.download", `${id} ${v.version} ${got.host} ${got.status} ${got.ms}`);
      if (got.bytes.length !== v.size || sha256Hex(got.bytes) !== v.sha256.toLowerCase()) return mismatch();

      const up = await o.host.upload(got.bytes, encodeSignatureFile(v.sig), "store");
      if (!up.ok) return up;
      // A well-signed package that is another plugin's or another version's than the index entry says: cancel what the upload left
      // pending (it may sit on another plugin's record) and refuse it like other bytes, as the auto-update does.
      if (up.value.manifest.id !== id || up.value.manifest.version !== v.version) {
        await o.host.cancel(up.value.pendingId);
        return mismatch();
      }
      return { ok: true, status: up.status, value: { ...up.value, store: { version: v.version, seq: index.seq } } };
    },
  };
}
