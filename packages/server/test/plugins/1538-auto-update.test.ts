// #1538 §5.1 and §5.2 (docs/design/plugin-store.md): the update check and the auto-update rule, on a real plugin host and store.
// An auto-update fires only for a store install, with the switch on, a fresh index, a Verified version by the same author key, the
// same major and higher, and no new grants; it runs upload then approve, and a failed start rolls back and isn't retried.
// [automapal-orcie-be-4]
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countersignPackage, encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { createPluginHost, type PluginHost } from "../../src/domain/plugins.js";
import { openPluginStore, type PluginStore } from "../../src/adapters/plugin-store.js";
import { openStoreSettings, type StoreSettings } from "../../src/adapters/plugin-store-settings.js";
import {
  autoUpdateFor, heldFor, runAutoUpdates, storeRowUpdate, updateFor, type StoreGrantsHint, type StoreIndexView,
} from "../../src/domain/plugin-store-update.js";
import type { AuditEvent } from "../../src/ports.js";

// ---- a tiny ustar writer (as in notify/6728-url-slot-approve.test.ts) ----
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
const manifest = (version: string, over: Record<string, unknown> = {}) => ({
  id: ID, name: "Acme Chat", version, author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }], ...over,
});
const pkg = (version: string, over: Record<string, unknown> = {}) =>
  tar([["orcie-plugin.json", JSON.stringify(manifest(version, over))], ["dist/", null], ["dist/main.js", `export {}; // ${version}\n`]]);

const author = generateKeyPairSync("ed25519"), other = generateKeyPairSync("ed25519"), orcie = generateKeyPairSync("ed25519");
const KID = "plugins-2026";
/** A package and its `.sig`: author-signed, and counter-signed by Orcie when `verified`. */
function signed(version: string, o: { verified?: boolean; key?: KeyObject; over?: Record<string, unknown> } = {}) {
  const bytes = pkg(version, o.over);
  const s = signPackage({ id: ID, version, bytes, privateKey: o.key ?? author.privateKey });
  const sig = o.verified === false ? s : countersignPackage({ id: ID, version, bytes, signature: s, kid: KID, privateKey: orcie.privateKey });
  return { bytes, signature: encodeSignatureFile(sig), authorKey: sig.author.key };
}
const AUTHOR_KEY = signed("1.0.0").authorKey;
const OTHER_KEY = signed("1.0.0", { key: other.privateKey }).authorKey;

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

interface World { host: PluginHost; store: PluginStore; settings: StoreSettings; log: AuditEvent[]; starts: string[]; failOn: Set<string> }
function world(): World {
  dir = mkdtempSync(join(tmpdir(), "orcie-1538-auto-"));
  const log: AuditEvent[] = [], starts: string[] = [], failOn = new Set<string>();
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const host = createPluginHost({
    store, audit: { record: (e: AuditEvent) => log.push(e), recent: () => [], page: () => [] } as never,
    notifier: { register: () => true, unregister: () => true } as never, prefs: { forgetChannel: () => {} } as never,
    now: () => new Date("2026-12-27T10:00:00Z"), orcieKeys: [{ kid: KID, key: orcie.publicKey }],
    hooks: { start: (p) => { starts.push(p.version); if (failOn.has(p.version)) throw new Error("no ready"); } },
  });
  return { host, store, settings: openStoreSettings(dir, "w1"), log, starts, failOn };
}
/** Installs and approves `version`: from the store (`source: "store"`) or as an uploaded file. */
async function install(w: World, version: string, via: "store" | "file" = "store", o: Parameters<typeof signed>[1] = {}) {
  const p = signed(version, o);
  const up = await w.host.upload(p.bytes, p.signature, via === "store" ? "store" : undefined);
  if (!up.ok) throw new Error(`upload ${up.code}`);
  const ap = await w.host.approve(ID, { pendingId: up.value.pendingId }, "owner");
  if (!ap.ok) throw new Error(`approve ${ap.code}`);
}
type V = { version: string; badge?: "verified" | "unverified"; orcieApi?: string; grants?: StoreGrantsHint };
const index = (versions: V[], o: { stale?: boolean; authorKey?: string } = {}): StoreIndexView => ({
  stale: o.stale ?? false,
  plugins: [{ id: ID, authorKey: o.authorKey ?? AUTHOR_KEY, versions: versions.map((v) => ({ version: v.version, orcieApi: v.orcieApi ?? "^1", badge: v.badge ?? "verified", ...(v.grants ? { grants: v.grants } : {}) })) }],
});
/** What the store would download: each version's package, built as `make` says. */
const fetcher = (make: Record<string, Parameters<typeof signed>[1]> = {}, seen: string[] = []) => async (id: string, version: string) => {
  seen.push(`${id}@${version}`);
  const p = signed(version, make[version] ?? {});
  return { bytes: p.bytes, signature: p.signature };
};
/** The §3.1 hint for 1.0.0's grants, with `over` on top. */
const hint = (over: Partial<StoreGrantsHint> = {}): StoreGrantsHint =>
  ({ net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN" }], ports: ["notify"], people: [], ...over });
const lines = (w: World, kind: string) => w.log.filter((e) => e.kind === kind).map((e) => e.detail);

describe("#1538 §5.1 the update check", () => {
  it("offers the highest newer version by the same key whose orcieApi fits, for store and uploaded installs alike", async () => {
    const w = world();
    await install(w, "1.0.0", "file");
    const r = w.store.get(ID)!;
    expect(updateFor(r, index([{ version: "3.0.0", orcieApi: "^2" }, { version: "2.0.0" }, { version: "1.1.0" }]))).toEqual({ version: "2.0.0" });
    expect(updateFor(r, index([{ version: "1.0.0" }, { version: "0.9.0" }]))).toBeUndefined();
    expect(updateFor(r, index([{ version: "1.1.0" }], { authorKey: OTHER_KEY }))).toBeUndefined();
    expect(updateFor(r, { stale: false, plugins: [] })).toBeUndefined();
    // An unverified version is still an update the button offers.
    expect(updateFor(r, index([{ version: "1.0.1", badge: "unverified" }]))).toEqual({ version: "1.0.1" });
  });

  it("storeRowUpdate says whether the update would install by itself", async () => {
    const w = world();
    await install(w, "1.0.0");
    const r = w.store.get(ID)!;
    const s = { autoUpdate: true, failed: [] as string[] };
    expect(storeRowUpdate(r, index([{ version: "1.1.0" }]), s)).toEqual({ version: "1.1.0", auto: true });
    expect(storeRowUpdate(r, index([{ version: "2.0.0" }]), s)).toEqual({ version: "2.0.0", auto: false });
    expect(storeRowUpdate(r, index([{ version: "1.1.0" }]), { ...s, autoUpdate: false })).toEqual({ version: "1.1.0", auto: false });
    expect(storeRowUpdate(r, index([{ version: "1.0.0" }]), s)).toBeUndefined();
  });
});

describe("#1538 §5.2 the auto-update rule", () => {
  it("fires for a verified minor update with no new grants: upload then approve, audited `verified store auto`", async () => {
    const w = world();
    await install(w, "1.0.0");
    expect(w.store.get(ID)).toMatchObject({ source: "store", enabled: true, current: { version: "1.0.0" } });
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0" }]), fetchPackage: fetcher() });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "updated" }]);
    const r = w.store.get(ID)!;
    expect(r).toMatchObject({ source: "store", enabled: true, current: { version: "1.1.0", badge: "verified" } });
    expect(r.pending).toBeUndefined();
    expect(r.current!.grants).toEqual(expect.objectContaining({ net: ["api.acme.example"], secrets: ["ACME_TOKEN"] }));
    expect(lines(w, "plugin.updated")).toEqual([`${ID} 1.1.0 verified store auto`]);
    expect(w.starts).toEqual(["1.0.0", "1.1.0"]);
  });

  it("picks the highest version of the same major, skipping a new major", async () => {
    const w = world();
    await install(w, "1.0.0");
    const seen: string[] = [];
    const out = await runAutoUpdates({
      host: w.host, store: w.store, settings: w.settings, index: index([{ version: "2.0.0" }, { version: "1.2.1" }, { version: "1.2.0" }]), fetchPackage: fetcher({}, seen),
    });
    expect(out).toEqual([{ id: ID, version: "1.2.1", outcome: "updated" }]);
    expect(seen).toEqual([`${ID}@1.2.1`]);
  });

  const cases: Array<[string, (w: World) => Promise<{ index: StoreIndexView; make?: Record<string, Parameters<typeof signed>[1]> }>, string]> = [
    ["unverified", async () => ({ index: index([{ version: "1.1.0", badge: "unverified" }]) }), "not_verified"],
    ["a new major", async () => ({ index: index([{ version: "2.0.0" }]) }), "major"],
    ["another author key", async () => ({ index: index([{ version: "1.1.0" }], { authorKey: OTHER_KEY }) }), "author_key"],
    ["the switch off", async (w) => { w.settings.setAutoUpdate(false); return { index: index([{ version: "1.1.0" }]) }; }, "switch_off"],
    ["a stale index", async () => ({ index: index([{ version: "1.1.0" }], { stale: true }) }), "stale"],
  ];
  for (const [name, setup, reason] of cases) {
    it(`does not fire for ${name}`, async () => {
      const w = world();
      await install(w, "1.0.0");
      const s = await setup(w);
      const seen: string[] = [];
      const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: s.index, fetchPackage: fetcher(s.make, seen) });
      expect(out).toEqual([{ id: ID, outcome: "skipped", reason }]);
      expect(seen).toEqual([]);
      expect(w.store.get(ID)).toMatchObject({ current: { version: "1.0.0" } });
      expect(w.store.get(ID)!.pending).toBeUndefined();
      expect(lines(w, "plugin.updated")).toEqual([]);
    });
  }

  it("does not fire for a sideloaded install (no `source`), though the update is still offered", async () => {
    const w = world();
    await install(w, "1.0.0", "file");
    expect(w.store.get(ID)!.source).toBeUndefined();
    const ix = index([{ version: "1.1.0" }]);
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher() });
    expect(out).toEqual([{ id: ID, outcome: "skipped", reason: "not_store" }]);
    expect(storeRowUpdate(w.store.get(ID)!, ix, { autoUpdate: true, failed: [] })).toEqual({ version: "1.1.0", auto: false });
  });

  // fe-3 on PR 1574 (seq 4): a Verified 1.2.0 adding a net host showed auto:true and was uploaded and held as "store auto".
  it("an update whose index hint asks for more grants is not automatic: auto:false, no download, no held upload, one held line", async () => {
    const w = world();
    await install(w, "1.0.0");
    const more = { over: { net: ["api.acme.example", "api.ntfy.sh"] } };
    const ix = index([{ version: "1.2.0", grants: hint({ net: ["api.acme.example", "api.ntfy.sh"] }) }]);
    const s = { autoUpdate: true, failed: [] as string[] };
    expect(autoUpdateFor(w.store.get(ID)!, ix, s)).toEqual({ ok: false, reason: "more_grants" });
    expect(storeRowUpdate(w.store.get(ID)!, ix, s)).toEqual({ version: "1.2.0", auto: false });
    const seen: string[] = [];
    const before = w.log.length;
    const audited: string[] = [];
    const out = await runAutoUpdates({
      host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher({ "1.2.0": more }, seen), audit: (k, d) => audited.push(`${k} ${d}`),
    });
    expect(out).toEqual([{ id: ID, outcome: "skipped", reason: "more_grants" }]);
    expect(seen).toEqual([]);
    const r = w.store.get(ID)!;
    expect(r.current!.version).toBe("1.0.0");
    expect(r.pending).toBeUndefined();
    expect(w.log.slice(before)).toEqual([]);
    // #1538 [automapal-orcie-be] (lead #538): the held version leaves one audit line.
    expect(audited).toEqual([`plugin.store.held ${ID} 1.2.0`]);
    expect(heldFor(r, ix, s)).toBe("1.2.0");
    // The owner still gets the update offered.
    expect(updateFor(r, ix)).toEqual({ version: "1.2.0" });
  });

  const asks: Array<[string, Partial<StoreGrantsHint>]> = [
    ["a new secret", { secrets: [{ name: "ACME_TOKEN" }, { name: "WEBHOOK_URL", url: true }] }],
    ["a new port category", { ports: ["notify", "signin"] }],
    ["a people grant", { people: ["link"] }],
  ];
  for (const [name, over] of asks) {
    it(`an index hint asking for ${name} is not automatic`, async () => {
      const w = world();
      await install(w, "1.0.0");
      expect(autoUpdateFor(w.store.get(ID)!, index([{ version: "1.1.0", grants: hint(over) }]), { autoUpdate: true, failed: [] }))
        .toEqual({ ok: false, reason: "more_grants" });
    });
  }

  it("a hint within the current grants still updates by itself", async () => {
    const w = world();
    await install(w, "1.0.0");
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0", grants: hint() }]), fetchPackage: fetcher() });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "updated" }]);
  });

  it("a package asking for more than its hint said is cancelled, not left held", async () => {
    const w = world();
    await install(w, "1.0.0");
    const more = { over: { net: ["api.acme.example", "more.acme.example"] } };
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0", grants: hint() }]), fetchPackage: fetcher({ "1.1.0": more }) });
    expect(out).toEqual([{ id: ID, outcome: "skipped", reason: "more_grants" }]);
    const r = w.store.get(ID)!;
    expect(r.current!.version).toBe("1.0.0");
    expect(r.pending).toBeUndefined();
    expect(w.host.list().plugins[0]!.held).toBeUndefined();
    expect(lines(w, "plugin.approved")).toHaveLength(1);
    expect(lines(w, "plugin.cancelled")).toEqual([`${ID} 1.1.0`]);
  });

  // #501 [automapal-orcie-be-4]: the hint undercounted, so the run downloaded, uploaded and cancelled it; the next must not do it again.
  it("a version found to ask for more grants after download isn't downloaded again on later runs", async () => {
    const w = world();
    await install(w, "1.0.0");
    const more = { over: { net: ["api.acme.example", "more.acme.example"] } };
    const ix = index([{ version: "1.1.0", grants: hint() }]);
    const seen: string[] = [];
    const run = () => runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher({ "1.1.0": more }, seen) });
    expect(await run()).toEqual([{ id: ID, outcome: "skipped", reason: "more_grants" }]);
    expect(seen).toEqual([`${ID}@1.1.0`]);
    expect(await run()).toEqual([{ id: ID, outcome: "skipped", reason: "more_grants" }]);
    expect(seen).toEqual([`${ID}@1.1.0`]);
    expect(lines(w, "plugin.cancelled")).toEqual([`${ID} 1.1.0`]);
    expect(w.settings.moreGrants(ID)).toEqual(["1.1.0"]);
    // It persists, the row offers it but not as automatic, and a newer version is still tried.
    expect(openStoreSettings(dir, "w1").moreGrants(ID)).toEqual(["1.1.0"]);
    const s = { autoUpdate: true, failed: [], moreGrants: w.settings.moreGrants(ID) };
    expect(storeRowUpdate(w.store.get(ID)!, ix, s)).toEqual({ version: "1.1.0", auto: false });
    expect(autoUpdateFor(w.store.get(ID)!, index([{ version: "1.2.0" }, { version: "1.1.0" }]), s)).toEqual({ ok: true, version: "1.2.0" });
  });

  // #1538 [automapal-orcie-be] (lead #538): a held update is audited once per version, across runs and restarts, not every refresh.
  it("a held version is audited once as plugin.store.held, across runs and a reopened settings file; a newer held version again", async () => {
    const w = world();
    await install(w, "1.0.0");
    const audited: string[] = [];
    const audit = (k: string, d: string) => audited.push(`${k} ${d}`);
    const more = hint({ net: ["api.acme.example", "api.ntfy.sh"] });
    const ix1 = index([{ version: "1.2.0", grants: more }]);
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix1, fetchPackage: fetcher(), audit });
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix1, fetchPackage: fetcher(), audit });
    await runAutoUpdates({ host: w.host, store: w.store, settings: openStoreSettings(dir, "w1"), index: ix1, fetchPackage: fetcher(), audit });
    expect(audited).toEqual([`plugin.store.held ${ID} 1.2.0`]);
    expect(openStoreSettings(dir, "w1").held(ID)).toEqual(["1.2.0"]);
    const ix2 = index([{ version: "1.3.0", grants: more }, { version: "1.2.0", grants: more }]);
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix2, fetchPackage: fetcher(), audit });
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix2, fetchPackage: fetcher(), audit });
    expect(audited).toEqual([`plugin.store.held ${ID} 1.2.0`, `plugin.store.held ${ID} 1.3.0`]);
  });

  it("a package found to ask for more grants after download is audited held once, after its cancel", async () => {
    const w = world();
    await install(w, "1.0.0");
    const audited: string[] = [];
    const audit = (k: string, d: string) => audited.push(`${k} ${d}`);
    const more = { over: { net: ["api.acme.example", "more.acme.example"] } };
    const ix = index([{ version: "1.1.0", grants: hint() }]);
    const run = () => runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher({ "1.1.0": more }), audit });
    await run(); await run();
    expect(audited).toEqual([`plugin.store.held ${ID} 1.1.0`]);
    expect(heldFor(w.store.get(ID)!, ix, { autoUpdate: true, failed: [], moreGrants: w.settings.moreGrants(ID) })).toBe("1.1.0");
  });

  it("nothing is audited held when the update isn't held: a failed cancel, an automatic update, the switch off", async () => {
    const w = world();
    await install(w, "1.0.0");
    const audited: string[] = [];
    const audit = (k: string, d: string) => audited.push(`${k} ${d}`);
    const host: PluginHost = { ...w.host, cancel: async () => ({ ok: false, status: 500, code: "cancel_failed" }) };
    const more = { over: { net: ["api.acme.example", "more.acme.example"] } };
    await runAutoUpdates({ host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0", grants: hint() }]), fetchPackage: fetcher({ "1.1.0": more }), audit });
    expect(audited).toEqual([]);
    w.settings.setAutoUpdate(false);
    const ix = index([{ version: "1.2.0", grants: hint({ net: ["api.ntfy.sh"] }) }]);
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher(), audit });
    expect(heldFor(w.store.get(ID)!, ix, { autoUpdate: false, failed: [] })).toBeUndefined();
    w.settings.setAutoUpdate(true);
    w.store.get(ID)!.pending && await w.host.cancel(w.store.get(ID)!.pending!.pendingId);
    await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0" }]), fetchPackage: fetcher(), audit });
    expect(w.store.get(ID)!.current!.version).toBe("1.1.0");
    expect(audited).toEqual([]);
  });

  // be-2 QA of 1583+1586: only a real moreGrants answer is remembered, and only once the cancel worked. [automapal-orcie-be-4]
  it("an upload without `update` is cancelled and failed, not remembered as more_grants", async () => {
    const w = world();
    await install(w, "1.0.0");
    const host: PluginHost = {
      ...w.host,
      upload: async (...a) => { const u = await w.host.upload(...a); return u.ok ? { ...u, value: { ...u.value, update: undefined } } : u; },
    };
    const out = await runAutoUpdates({ host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0" }]), fetchPackage: fetcher() });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "failed", reason: "not_installed" }]);
    expect(w.settings.moreGrants(ID)).toEqual([]);
    expect(w.store.get(ID)!.pending).toBeUndefined();
    expect(lines(w, "plugin.cancelled")).toEqual([`${ID} 1.1.0`]);
  });

  it("a moreGrants upload whose cancel fails is reported failed and not remembered", async () => {
    const w = world();
    await install(w, "1.0.0");
    const host: PluginHost = { ...w.host, cancel: async () => ({ ok: false, status: 500, code: "cancel_failed" }) };
    const more = { over: { net: ["api.acme.example", "more.acme.example"] } };
    const out = await runAutoUpdates({ host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0", grants: hint() }]), fetchPackage: fetcher({ "1.1.0": more }) });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "failed", reason: "cancel_failed" }]);
    expect(w.settings.moreGrants(ID)).toEqual([]);
  });

  it("a downloaded package that isn't Verified after all is cancelled, nothing installed", async () => {
    const w = world();
    await install(w, "1.0.0");
    const out = await runAutoUpdates({
      host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0" }]), fetchPackage: fetcher({ "1.1.0": { verified: false } }),
    });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "refused", reason: "not_verified" }]);
    expect(w.store.get(ID)).toMatchObject({ current: { version: "1.0.0" } });
    expect(w.store.get(ID)!.pending).toBeUndefined();
  });

  it("a failed start rolls back to the old version and isn't retried", async () => {
    const w = world();
    await install(w, "1.0.0");
    w.failOn.add("1.1.0");
    const ix = index([{ version: "1.1.0" }]);
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher() });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "failed", reason: "start_failed" }]);
    const r = w.store.get(ID)!;
    expect(r).toMatchObject({ enabled: true, current: { version: "1.0.0" } });
    expect(r.pending).toBeUndefined();
    expect(w.starts).toEqual(["1.0.0", "1.1.0", "1.0.0"]);
    expect(w.settings.failed(ID)).toEqual(["1.1.0"]);
    // The next run doesn't try it again; the row still offers it, not as automatic.
    const seen: string[] = [];
    expect(await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: ix, fetchPackage: fetcher({}, seen) }))
      .toEqual([{ id: ID, outcome: "skipped", reason: "failed_before" }]);
    expect(seen).toEqual([]);
    expect(storeRowUpdate(r, ix, { autoUpdate: true, failed: w.settings.failed(ID) })).toEqual({ version: "1.1.0", auto: false });
    // A newer version is tried.
    expect(autoUpdateFor(r, index([{ version: "1.2.0" }, { version: "1.1.0" }]), { autoUpdate: true, failed: ["1.1.0"] })).toEqual({ ok: true, version: "1.2.0" });
  });

  it("a download that fails installs nothing and is tried again next time", async () => {
    const w = world();
    await install(w, "1.0.0");
    const out = await runAutoUpdates({ host: w.host, store: w.store, settings: w.settings, index: index([{ version: "1.1.0" }]), fetchPackage: async () => undefined });
    expect(out).toEqual([{ id: ID, version: "1.1.0", outcome: "failed", reason: "download_failed" }]);
    expect(w.settings.failed(ID)).toEqual([]);
    expect(w.store.get(ID)).toMatchObject({ current: { version: "1.0.0" } });
  });
});

describe("#1538 the store settings file", () => {
  it("the switch defaults on and persists; failed versions persist per id", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1538-set-"));
    const a = openStoreSettings(dir, "w1");
    expect(a.autoUpdate()).toBe(true);
    a.setAutoUpdate(false);
    a.markFailed(ID, "1.1.0"); a.markFailed(ID, "1.1.0");
    a.markMoreGrants(ID, "1.2.0"); a.markMoreGrants(ID, "1.2.0");
    a.markHeld(ID, "1.2.0"); a.markHeld(ID, "1.2.0");
    const b = openStoreSettings(dir, "w1");
    expect(b.held(ID)).toEqual(["1.2.0"]);
    expect(b.held("other")).toEqual([]);
    expect(b.autoUpdate()).toBe(false);
    expect(b.failed(ID)).toEqual(["1.1.0"]);
    expect(b.moreGrants(ID)).toEqual(["1.2.0"]);
    expect(b.moreGrants("other")).toEqual([]);
    expect(b.failed("other")).toEqual([]);
    expect(openStoreSettings(dir, "w2").autoUpdate()).toBe(true);
  });
});
