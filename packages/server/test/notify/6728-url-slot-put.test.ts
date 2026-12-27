// #6728: the PUT side of a URL secret slot (plugin-host.md §2, lead #517). A URL that fails a check is 400 `url_refused` with the
// field and reason; a host other than the approved one is 202 `{held: true}` with nothing saved and a `plugin.secret.held` line
// (host only); the same host saves. GET /api/plugins shows `url: true` and the approved `urlHost`. The approve side (filling
// `urlHosts`) is be-4's; here the approved host is seeded in the store. [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginHost } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent } from "../../src/ports.js";

// ---- a tiny ustar writer (the SDK's test fixture, cut down) ----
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
const manifest = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }, { name: "ACME_URL", label: "Server URL", url: true }], ...over,
});
const pkg = (over: Record<string, unknown> = {}) => tar([["orcie-plugin.json", JSON.stringify(manifest(over))], ["dist/", null], ["dist/main.js", "export {};\n"]]);

const PUBLIC = "93.184.216.34";
const resolve = async (h: string) => (h === "lan.acme.example" ? ["10.0.0.5"] : [PUBLIC]);

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});

// ---- the host on its own: the approved host is seeded in the store ----
async function host() {
  dir = mkdtempSync(join(tmpdir(), "orcie-6728-dom-"));
  const log: AuditEvent[] = [];
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const h = createPluginHost({
    store,
    audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never,
    prefs: { forgetChannel: () => {} } as never,
    now: () => new Date("2026-12-27T10:00:00Z"),
    urlSlot: { resolve },
  });
  const v = await h.upload(pkg());
  if (!v.ok) throw new Error(v.code);
  expect((await h.approve("acme-chat", { pendingId: v.value.pendingId, acceptUnsigned: true }, "owner")).status).toBe(200);
  const r = store.get("acme-chat")!;
  store.put({ ...r, current: { ...r.current!, urlHosts: { ACME_URL: "chat.acme.example" } } });
  const lines = (kind: string) => log.filter((e) => e.kind === kind).map((e) => e.detail);
  return { h, store, lines };
}

describe("#6728: PUT a URL slot (plugin-host.md §2)", () => {
  it("the approved host saves; another host is held with nothing saved; a bad URL is url_refused", async () => {
    const { h, store, lines } = await host();
    const ok = await h.setSecret("acme-chat", "ACME_URL", { value: "https://chat.acme.example/hooks/abc" });
    expect(ok).toMatchObject({ ok: true, status: 200, value: { name: "ACME_URL", set: true } });
    expect(store.secretNames("acme-chat")).toContain("ACME_URL");
    const at = store.secretSetAt("acme-chat", "ACME_URL");

    const held = await h.setSecret("acme-chat", "ACME_URL", { value: "https://other.acme.example/hooks/secret-path" });
    expect(held).toEqual({ ok: true, status: 202, value: { held: true } });
    expect(store.secretSetAt("acme-chat", "ACME_URL")).toBe(at);
    expect(lines("plugin.secret.held")).toEqual(["acme-chat ACME_URL other.acme.example"]);
    expect(lines("plugin.secret.set")).toEqual(["acme-chat ACME_URL"]);

    for (const [value, reason] of [
      ["http://chat.acme.example/x", "not_https"], ["https://u:p@chat.acme.example/", "userinfo"], ["https://93.184.216.34/", "ip_literal"],
      ["https://lan.acme.example/", "private_address"], ["not a url", "bad_url"],
    ] as const) {
      expect(await h.setSecret("acme-chat", "ACME_URL", { value })).toMatchObject({ ok: false, status: 400, code: "url_refused", field: "ACME_URL", reason });
    }
    expect(lines("plugin.secret.held")).toHaveLength(1);
    expect(lines("plugin.secret.set")).toHaveLength(1);
    // A host slot is not URL-checked.
    expect(await h.setSecret("acme-chat", "ACME_TOKEN", { value: "not a url" })).toMatchObject({ ok: true, status: 200 });
  });

  it("GET shows url: true and the approved urlHost on a URL slot only", async () => {
    const { h } = await host();
    expect(h.list().plugins[0]!.slots).toEqual([
      { name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"], set: false },
      { name: "ACME_URL", label: "Server URL", hosts: [], url: true, urlHost: "chat.acme.example", set: false },
    ]);
  });
});

describe("#6728: the PUT route's wire shape (what the web reads, #1529)", () => {
  it("202 {held:true} for an unapproved host and 400 {error, code, field, reason} for a bad URL", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-6728-"));
    keyDir = mkdtempSync(join(tmpdir(), "orcie-6728-key-"));
    srv = await startServer({
      port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { installed: [], processes: () => { throw new Error("no processes here"); }, resolve },
      // #1440 slice 6: with `plugins` set, approve starts the plugin through the supervisor; this test runs none.
      pluginHooks: {},
    });
    const owner = await ownerSession(srv.url, dir, true);
    const csrf = owner.csrf;
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
      method, headers: { cookie: owner.cookie, "x-csrf-token": csrf, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const fd = new FormData();
    fd.append("file", new Blob([pkg() as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: owner.cookie, "x-csrf-token": csrf }, body: fd });
    expect(up.status).toBe(201);
    const pendingId = ((await up.json()) as any).pendingId as string;
    expect((await call("POST", "/api/plugins/acme-chat/approve", { pendingId, acceptUnsigned: true })).status).toBe(200);

    // No host is approved for ACME_URL yet, so any good URL is held.
    const held = await call("PUT", "/api/plugins/acme-chat/secrets/ACME_URL", { value: "https://chat.acme.example/hooks/abc" });
    expect(held.status).toBe(202);
    expect(await held.json()).toEqual({ held: true });
    const bad = await call("PUT", "/api/plugins/acme-chat/secrets/ACME_URL", { value: "http://chat.acme.example/" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "url_refused", code: "url_refused", field: "ACME_URL", reason: "not_https" });
    const view = ((await (await call("GET", "/api/plugins")).json()) as any).plugins[0].slots;
    expect(view).toContainEqual({ name: "ACME_URL", label: "Server URL", hosts: [], url: true, set: false });
    const audit = ((await (await call("GET", "/api/audit?kind=plugin.secret.&limit=50")).json()) as any).entries as Array<{ kind: string; detail: string }>;
    expect(audit.map((e) => `${e.kind} ${e.detail}`)).toEqual(["plugin.secret.held acme-chat ACME_URL chat.acme.example"]);
  });
});
