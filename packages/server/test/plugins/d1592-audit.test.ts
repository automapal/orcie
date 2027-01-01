// #1592 acceptance audit (Q38), server half [automapal-orcie-fe-3]: one test per criterion of the issue's item 1, against main as it
// is. A plain `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it. The route hands the
// host's status and code straight to the page (`pluginSend`), so the host is tested here; the web half is
// apps/web/test/plugins/d1592-audit.test.tsx.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPluginHost } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";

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
const pkg = () => tar([
  ["orcie-plugin.json", JSON.stringify({ id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js",
    runtime: "node20", ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"] })],
  ["dist/", null], ["dist/main.js", "export {};\n"],
]);

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const T0 = Date.parse("2026-12-30T10:00:00Z");
let clock = T0;
/** One server process over the data dir; calling it again is a restart. */
const boot = () => createPluginHost({
  store: openPluginStore(dir, "w1", () => Buffer.alloc(32, 7)),
  audit: { record: () => {}, recent: () => [], page: () => [] } as never,
  notifier: { unregister: () => true } as never,
  prefs: { forgetChannel: () => {} } as never,
  now: () => new Date(clock),
});
const approve = async (h: ReturnType<typeof boot>, id: string, pendingId: string) => {
  const r = await h.approve(id, { pendingId, acceptUnsigned: true }, "owner");
  return r.ok ? { status: r.status } : { status: r.status, code: r.code };
};
const fresh = () => { dir = mkdtempSync(join(tmpdir(), "orcie-d1592-")); clock = T0; };
async function upload(h: ReturnType<typeof boot>) {
  const up = await h.upload(pkg());
  if (!up.ok) throw new Error(up.code);
  return up.value.pendingId;
}

describe("#1592 audit, item 1: approving an expired upload", () => {
  it("1. approving a first install more than 30 minutes after upload is 410 expired (the page's expired copy), not 404, also after a restart", async () => {
    fresh();
    const h = boot();
    const inTime = await upload(h);
    clock += 29 * 60_000;
    expect(await approve(h, "acme-chat", inTime)).toEqual({ status: 200 }); // control: within 30 minutes it installs
    fresh();
    const a = boot();
    const late = await upload(a);
    clock += 31 * 60_000;
    expect(a.list().plugins).toEqual([]); // the record is gone, as the issue says
    expect(await approve(a, "acme-chat", late)).toEqual({ status: 410, code: "expired" });
    expect(await approve(a, "acme-chat", late)).toEqual({ status: 410, code: "expired" });
    const b = boot();
    expect(await approve(b, "acme-chat", late)).toEqual({ status: 410, code: "expired" });
    // The marker is for that upload of that id only: anything else stays 404.
    expect(await approve(b, "other-chat", late)).toEqual({ status: 404, code: "not_found" });
    expect(await approve(b, "acme-chat", "0".repeat(late.length))).toEqual({ status: 404, code: "not_found" });
    // A new upload of the same id still installs.
    expect(await approve(b, "acme-chat", await upload(b))).toEqual({ status: 200 });
  });

  it("2. a test covers it: the approve route answers 410 expired after 31 minutes, and the tombstone after a restart", () => {
    const routes = readFileSync(resolve(__dirname, "../notify/1440-s5-plugin-routes.test.ts"), "utf8");
    const test = routes.match(/it\("#1592: approving a first install after its 30 minutes[\s\S]*?\n {2}\}\);/)?.[0] ?? "";
    expect(test).toContain("await advance(31 * 60_000);");
    expect(test).toContain('call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: first.pendingId, acceptUnsigned: true })');
    expect(test).toContain("expect(r.status).toBe(410);");
    expect(test).toContain('expect(await j(r)).toEqual({ error: "expired", code: "expired" });');
    const restart = readFileSync(resolve(__dirname, "1592-expired-tombstone-restart.test.ts"), "utf8");
    expect(restart).toMatch(/const b = boot\(\); \/\/ restart\n\s+expect\(await approve\(b\.h, "acme-chat", pendingId\)\)\.toEqual\(\{ status: 410, code: "expired" \}\);/);
  });
});
