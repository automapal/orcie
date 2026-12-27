// #1538 §5 (docs/design/plugin-store.md): installing from the store. The version is the one asked for or the newest whose orcieApi
// fits; the package is downloaded, its size and sha256 checked against the index before anything is uploaded, then it goes through
// the same upload as a file, with the index's signature, and answers the upload's shape plus `store: {version, seq}`. Approve marks
// the install `source: "store"`. The index and the download are injected (the store index module owns fetching and caching them).
// [automapal-orcie-be-4]
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countersignPackage, sha256Hex, signPackage } from "@orcie/plugin-sdk";
import type { PluginSignatureFile } from "@orcie/contract";
import { createPluginHost, type PluginHost } from "../../src/domain/plugins.js";
import { openPluginStore, type PluginStore } from "../../src/adapters/plugin-store.js";
import {
  createStoreInstaller, StoreDownloadError, type StoreDownload, type StoreInstallIndex, type StoreInstallVersion,
} from "../../src/domain/plugin-store-install.js";
import type { AuditEvent } from "../../src/ports.js";

// ---- a tiny ustar writer (as in 1538-auto-update.test.ts) ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
function tar(files: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
const ID = "acme-chat";
const manifest = (version: string, orcieApi: string, id = ID) => ({
  id, name: "Acme Chat", version, author: "Acme", orcieApi, entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
});
const pkg = (version: string, orcieApi: string, id = ID) =>
  tar([["orcie-plugin.json", JSON.stringify(manifest(version, orcieApi, id))], ["dist/", null], ["dist/main.js", `export {}; // ${version}\n`]]);

const author = generateKeyPairSync("ed25519"), orcie = generateKeyPairSync("ed25519");
const KID = "plugins-2026";
const HOST = "release-assets.githubusercontent.com";
/** One index version and the bytes its URL serves. */
/** `as` makes the package (and its signature) another id's or version's while the index entry still says `version` of ID. */
function published(version: string, orcieApi = "^1", as: { id?: string; version?: string } = {}): { v: StoreInstallVersion; bytes: Uint8Array } {
  const pid = as.id ?? ID, pver = as.version ?? version;
  const bytes = pkg(pver, orcieApi, pid);
  const s = signPackage({ id: pid, version: pver, bytes, privateKey: author.privateKey });
  const sig: PluginSignatureFile = countersignPackage({ id: pid, version: pver, bytes, signature: s, kid: KID, privateKey: orcie.privateKey });
  return { v: { version, orcieApi, url: `https://github.com/acme/chat/releases/download/v${version}/${ID}-${version}.tgz`, sha256: sha256Hex(bytes), size: bytes.length, sig }, bytes };
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface World { host: PluginHost; store: PluginStore; log: AuditEvent[]; fetched: Array<{ url: string; maxBytes: number }> }
function world(): World {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1538-install-")); dirs.push(dir);
  const log: AuditEvent[] = [];
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const host = createPluginHost({
    store, audit: { record: (e: AuditEvent) => log.push(e), recent: () => [], page: () => [] } as never,
    notifier: { register: () => true, unregister: () => true } as never, prefs: { forgetChannel: () => {} } as never,
    now: () => new Date("2026-12-27T10:00:00Z"), orcieKeys: [{ kid: KID, key: orcie.publicKey }], hooks: { start: () => {} },
  });
  return { host, store, log, fetched: [] };
}
const lines = (w: World, kind: string) => w.log.filter((e) => e.kind === kind).map((e) => e.detail);
/** An installer over an index of `pubs`, whose download serves each URL's bytes (or what `serve` says instead). */
function installer(w: World, pubs: Array<ReturnType<typeof published>>, o: { index?: StoreInstallIndex | null; serve?: (url: string, real: Uint8Array) => Uint8Array; fail?: StoreDownloadError } = {}) {
  const index: StoreInstallIndex | undefined = o.index === null ? undefined : o.index ?? { seq: 42, plugins: [{ id: ID, versions: pubs.map((p) => p.v) }] };
  const download: StoreDownload = async (url, maxBytes) => {
    w.fetched.push({ url, maxBytes });
    if (o.fail) throw o.fail;
    const real = pubs.find((p) => p.v.url === url)!.bytes;
    return { bytes: o.serve ? o.serve(url, real) : real, host: HOST, status: 200, ms: 12 };
  };
  return createStoreInstaller({ host: w.host, index: () => index, download, audit: { record: (e: AuditEvent) => w.log.push(e) } as never, now: () => 0 });
}

describe("#1538 §5 POST /api/plugins/store/:id/install (the module)", () => {
  it("installs the newest version that fits: the upload's answer plus store, and approve marks it source store", async () => {
    const w = world();
    const pubs = [published("2.0.0", "^2"), published("1.2.0"), published("1.1.0")];
    const r = await installer(w, pubs).install(ID, undefined);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.status).toBe(201); // as an upload answers
    expect(r.value).toMatchObject({ manifest: { id: ID, version: "1.2.0" }, badge: "verified", store: { version: "1.2.0", seq: 42 } });
    expect(typeof r.value.pendingId).toBe("string");
    // The same answer GET packages/:pendingId gives, plus store.
    const again = w.host.getPending(r.value.pendingId);
    expect(again.ok && { ...again.value, store: r.value.store }).toEqual(r.value);
    expect(w.fetched).toEqual([{ url: pubs[1]!.v.url, maxBytes: pubs[1]!.v.size }]);
    expect(lines(w, "plugin.store.download")).toEqual([`${ID} 1.2.0 ${HOST} 200 12`]);
    expect(lines(w, "plugin.installed")).toEqual([`${ID} 1.2.0 verified store`]);
    const ap = await w.host.approve(ID, { pendingId: r.value.pendingId }, "owner");
    expect(ap.ok).toBe(true);
    expect(w.store.get(ID)).toMatchObject({ source: "store", current: { version: "1.2.0" } });
  });

  it("installs the version asked for, and {} is the same as no body", async () => {
    const w = world();
    const pubs = [published("1.2.0"), published("1.1.0")];
    const r = await installer(w, pubs).install(ID, { version: "1.1.0" });
    expect(r.ok && r.value.store).toEqual({ version: "1.1.0", seq: 42 });
    const w2 = world();
    const r2 = await installer(w2, pubs).install(ID, {});
    expect(r2.ok && r2.value.store).toEqual({ version: "1.2.0", seq: 42 });
  });

  it("an id or a version the index doesn't list is 404 not_in_store, nothing downloaded", async () => {
    const w = world();
    const i = installer(w, [published("1.1.0")]);
    expect(await i.install("other-plugin", undefined)).toEqual({ ok: false, status: 404, code: "not_in_store" });
    expect(await i.install(ID, { version: "9.9.9" })).toEqual({ ok: false, status: 404, code: "not_in_store" });
    expect(w.fetched).toEqual([]);
  });

  it("no version that fits, or asking for one that doesn't, is 400 api_mismatch with the range this server takes", async () => {
    const w = world();
    const i = installer(w, [published("2.0.0", "^2")]);
    expect(await i.install(ID, undefined)).toEqual({ ok: false, status: 400, code: "api_mismatch", range: "^1" });
    expect(await i.install(ID, { version: "2.0.0" })).toEqual({ ok: false, status: 400, code: "api_mismatch", range: "^1" });
    expect(w.fetched).toEqual([]);
  });

  it("no index (never fetched, nothing cached) is 503 store_offline", async () => {
    const w = world();
    expect(await installer(w, [], { index: null }).install(ID, undefined)).toEqual({ ok: false, status: 503, code: "store_offline" });
  });

  it("a body that isn't {} or {version: string} is 400 bad_body", async () => {
    const w = world();
    const i = installer(w, [published("1.1.0")]);
    for (const b of [null, [], "1.1.0", { version: 1 }, { version: "" }, { version: "1.1.0", extra: 1 }]) {
      expect(await i.install(ID, b), JSON.stringify(b)).toEqual({ ok: false, status: 400, code: "bad_body" });
    }
    expect(w.fetched).toEqual([]);
  });

  const mismatches: Array<[string, (url: string, real: Uint8Array) => Uint8Array]> = [
    ["other bytes of the same size", (_u, real) => { const b = Uint8Array.from(real); b[b.length - 1] = b[b.length - 1]! ^ 1; return b; }],
    ["a different size", (_u, real) => Buffer.concat([real, new Uint8Array(512)])],
  ];
  for (const [name, serve] of mismatches) {
    it(`a download with ${name} is 502 digest_mismatch, audited, and nothing is uploaded`, async () => {
      const w = world();
      const r = await installer(w, [published("1.1.0")], { serve }).install(ID, undefined);
      expect(r).toEqual({ ok: false, status: 502, code: "digest_mismatch" });
      expect(lines(w, "plugin.refused")).toEqual([`${ID} digest_mismatch`]);
      expect(lines(w, "plugin.installed")).toEqual([]);
      expect(w.store.get(ID)).toBeUndefined();
    });
  }

  it("a download bigger than the index says (the fetch's too_big) is digest_mismatch too", async () => {
    const w = world();
    const r = await installer(w, [published("1.1.0")], { fail: new StoreDownloadError("too_big", HOST) }).install(ID, undefined);
    expect(r).toEqual({ ok: false, status: 502, code: "digest_mismatch" });
    expect(lines(w, "plugin.refused")).toEqual([`${ID} digest_mismatch`]);
  });

  it("a host off the list (or too many redirects) is 502 store_host_refused; another failure is 502 download_failed; both audited", async () => {
    const w = world();
    const off = await installer(w, [published("1.1.0")], { fail: new StoreDownloadError("store_host_refused", "evil.example") }).install(ID, undefined);
    expect(off).toEqual({ ok: false, status: 502, code: "store_host_refused" });
    const hops = await installer(w, [published("1.1.0")], { fail: new StoreDownloadError("too_many_redirects", HOST) }).install(ID, undefined);
    expect(hops).toEqual({ ok: false, status: 502, code: "store_host_refused" });
    const down = await installer(w, [published("1.1.0")], { fail: new StoreDownloadError("timeout", HOST) }).install(ID, undefined);
    expect(down).toEqual({ ok: false, status: 502, code: "download_failed" });
    const odd = await installer(w, [published("1.1.0")], { fail: new Error("boom") as never }).install(ID, undefined);
    expect(odd).toEqual({ ok: false, status: 502, code: "download_failed" });
    // Hosts only, never a URL.
    expect(lines(w, "plugin.store.download")).toEqual([
      `${ID} 1.1.0 evil.example store_host_refused 0`, `${ID} 1.1.0 ${HOST} too_many_redirects 0`, `${ID} 1.1.0 ${HOST} timeout 0`, `${ID} 1.1.0 - unreachable 0`,
    ]);
    expect(w.log.some((e) => e.detail.includes("https://"))).toBe(false);
    expect(w.store.get(ID)).toBeUndefined();
  });

  it("an index size over the package limit is 413 too_big before any download", async () => {
    const w = world();
    const p = published("1.1.0");
    const r = await installer(w, [{ ...p, v: { ...p.v, size: 37 * 1024 * 1024 } }]).install(ID, undefined);
    expect(r).toEqual({ ok: false, status: 413, code: "too_big" });
    expect(w.fetched).toEqual([]);
  });

  const others: Array<[string, { id?: string; version?: string }]> = [["another plugin's", { id: "other-plugin" }], ["another version's", { version: "1.0.9" }]];
  for (const [name, as] of others) {
    it(`a well-signed package that is ${name} is 502 digest_mismatch, audited, and its pending upload cancelled`, async () => {
      const w = world();
      const r = await installer(w, [published("1.1.0", "^1", as)]).install(ID, undefined);
      expect(r).toEqual({ ok: false, status: 502, code: "digest_mismatch" });
      expect(lines(w, "plugin.refused")).toEqual([`${ID} digest_mismatch`]);
      expect(lines(w, "plugin.cancelled")).toEqual([`${as.id ?? ID} ${as.version ?? "1.1.0"}`]);
      for (const pid of [ID, "other-plugin"]) expect(w.store.get(pid)?.pending, pid).toBeUndefined();
    });
  }

  it("the index's signature is what upload checks: a sig for other bytes is refused by upload as for a file", async () => {
    const w = world();
    const a = published("1.1.0"), b = published("1.2.0");
    const r = await installer(w, [{ ...a, v: { ...a.v, sig: b.v.sig } }]).install(ID, undefined);
    expect(r.ok).toBe(false);
    expect(w.store.get(ID)?.pending).toBeUndefined();
  });
});
