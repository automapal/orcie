// #1592 item 1, follow-up: the tombstone of an expired first install is on disk, so a late approve after a server restart is still
// 410 "expired" (the page's "This upload expired after 30 minutes" copy), not 404; each tombstone is pruned after
// PLUGIN_EXPIRED_KEEP_MS so the file doesn't grow forever. [automapal-orcie-be-4]
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPluginHost } from "../../src/domain/plugins.js";
import { openPluginStore, PLUGIN_EXPIRED_KEEP_MS, PLUGIN_EXPIRED_MAX } from "../../src/adapters/plugin-store.js";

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
const pkg = (id = "acme-chat") => tar([
  ["orcie-plugin.json", JSON.stringify({ id, name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20", ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"] })],
  ["dist/", null], ["dist/main.js", "export {};\n"],
]);

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const T0 = Date.parse("2026-12-28T10:00:00Z");
let clock = T0;
/** One server process: a fresh store and host over the same data dir, as after a restart. */
const boot = () => {
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const h = createPluginHost({
    store,
    audit: { record: () => {}, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never,
    prefs: { forgetChannel: () => {} } as never,
    now: () => new Date(clock),
  });
  return { h, store };
};
const approve = async (h: ReturnType<typeof boot>["h"], id: string, pendingId: string) => {
  const r = await h.approve(id, { pendingId, acceptUnsigned: true }, "owner");
  return r.ok ? { status: r.status } : { status: r.status, code: r.code };
};
async function expiredUpload(id = "acme-chat") {
  const a = boot();
  const up = await a.h.upload(pkg(id));
  if (!up.ok) throw new Error(up.code);
  clock += 31 * 60_000;
  expect(a.h.list().plugins).toEqual([]); // this process drops the record (expiry is lazy)
  return up.value.pendingId;
}

describe("#1592: an expired first install's tombstone survives a restart", () => {
  it("after a restart a late approve is 410 expired; an unknown pendingId or another id stays 404", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1592-")); clock = T0;
    const pendingId = await expiredUpload();
    const b = boot(); // restart
    expect(await approve(b.h, "acme-chat", pendingId)).toEqual({ status: 410, code: "expired" });
    expect(await approve(b.h, "acme-chat", pendingId)).toEqual({ status: 410, code: "expired" });
    expect(await approve(b.h, "other-chat", pendingId)).toEqual({ status: 404, code: "not_found" });
    expect(await approve(b.h, "acme-chat", "0".repeat(pendingId.length))).toEqual({ status: 404, code: "not_found" });
    // A fresh upload of the same id still installs.
    const again = await b.h.upload(pkg());
    if (!again.ok) throw new Error(again.code);
    expect(await approve(b.h, "acme-chat", again.value.pendingId)).toEqual({ status: 200 });
  });

  it("a tombstone is pruned after PLUGIN_EXPIRED_KEEP_MS: then the approve is 404 and the file no longer holds it", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1592-")); clock = T0;
    const pendingId = await expiredUpload();
    const file = join(dir, "plugins", "w1", "expired.json");
    expect(readFileSync(file, "utf8")).toContain(pendingId);
    clock += PLUGIN_EXPIRED_KEEP_MS - 60_000;
    expect(await approve(boot().h, "acme-chat", pendingId)).toEqual({ status: 410, code: "expired" });
    clock += 2 * 60_000;
    expect(await approve(boot().h, "acme-chat", pendingId)).toEqual({ status: 404, code: "not_found" });
    expect(readFileSync(file, "utf8")).not.toContain(pendingId);
  });

  it(`keeps at most PLUGIN_EXPIRED_MAX tombstones, dropping the oldest`, async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1592-")); clock = T0;
    const { store } = boot();
    for (let i = 0; i <= PLUGIN_EXPIRED_MAX; i++) store.markExpired(`p${i}`, "acme-chat", new Date(T0 + i));
    const later = new Date(T0 + PLUGIN_EXPIRED_MAX + 1);
    const reopened = boot().store;
    expect(reopened.expiredId("p0", later)).toBeUndefined();
    expect(reopened.expiredId("p1", later)).toBe("acme-chat");
    expect(reopened.expiredId(`p${PLUGIN_EXPIRED_MAX}`, later)).toBe("acme-chat");
    expect(Object.keys(JSON.parse(readFileSync(join(dir, "plugins", "w1", "expired.json"), "utf8")))).toHaveLength(PLUGIN_EXPIRED_MAX);
  });

  it("an upload that was approved in time leaves no tombstone", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1592-")); clock = T0;
    const a = boot();
    const up = await a.h.upload(pkg());
    if (!up.ok) throw new Error(up.code);
    expect(await approve(a.h, "acme-chat", up.value.pendingId)).toEqual({ status: 200 });
    clock += 31 * 60_000;
    a.h.list();
    expect(existsSync(join(dir, "plugins", "w1", "expired.json"))).toBe(false);
  });
});
