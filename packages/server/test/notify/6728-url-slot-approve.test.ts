// #6728: the approve side of a URL secret slot (plugin-host.md §2). Approve (first install and update) checks each granted
// `"url": true` slot given a value: a bad URL is 400 `url_refused` {field, reason} with nothing granted or stored; a good one's host
// becomes the version's `urlHosts`, shows as the slot's `urlHost`, goes on the `plugin.approved` line (host only, never the path)
// and reaches `start` as the slot's `urlHost`. [automapal-orcie-be-4]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginHost, type PluginStartArgs } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent, PluginProcess } from "../../src/ports.js";

/** A plugin that answers `initialize` and says `ready`: approve now really starts the plugin (#1440 slice 6). [automapal-orcie-be-2] */
const readyProcess = (): PluginProcess => {
  let out: ((c: string) => void) | undefined; let exit: ((c: number | null) => void) | undefined; let dead = false;
  return {
    write(line: string) {
      const m = JSON.parse(line) as { id?: number; method?: string };
      if (m.method !== "initialize") return;
      out?.(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} })}\n`);
      setTimeout(() => out?.(`${JSON.stringify({ jsonrpc: "2.0", id: 1000, method: "ready", params: {} })}\n`), 0);
    },
    onStdout(cb) { out = cb; }, onStderr() { /* nothing */ }, onExit(cb) { exit = cb; },
    kill() { if (dead) return; dead = true; exit?.(null); },
  };
};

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

function host() {
  dir = mkdtempSync(join(tmpdir(), "orcie-6728-ap-"));
  const log: AuditEvent[] = [];
  const starts: PluginStartArgs[] = [];
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const h = createPluginHost({
    store,
    audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never,
    prefs: { forgetChannel: () => {} } as never,
    now: () => new Date("2026-12-27T10:00:00Z"),
    urlSlot: { resolve },
    hooks: { start: (p) => { starts.push(p); } },
  });
  const lines = (kind: string) => log.filter((e) => e.kind === kind).map((e) => e.detail);
  const upload = async (over: Record<string, unknown> = {}) => {
    const v = await h.upload(pkg(over));
    if (!v.ok) throw new Error(v.code);
    return v.value.pendingId;
  };
  return { h, store, log, lines, starts, upload };
}

describe("#6728: approve a URL slot (plugin-host.md §2)", () => {
  it("a good URL's host is stored, shown, audited (host only) and passed to start", async () => {
    const { h, store, log, lines, starts, upload } = host();
    const ap = await h.approve("acme-chat", {
      pendingId: await upload(), acceptUnsigned: true, secrets: { ACME_TOKEN: "t0k", ACME_URL: "https://chat.acme.example/hooks/s3cret?k=v" },
    }, "owner");
    expect(ap).toMatchObject({ ok: true, status: 200 });
    expect(store.get("acme-chat")!.current!.urlHosts).toEqual({ ACME_URL: "chat.acme.example" });
    expect(store.secret("acme-chat", "ACME_URL")).toBe("https://chat.acme.example/hooks/s3cret?k=v");
    expect(h.list().plugins[0]!.slots.find((s) => s.name === "ACME_URL")).toMatchObject({ hosts: [], url: true, urlHost: "chat.acme.example", set: true });
    expect(lines("plugin.approved")).toEqual(["acme-chat 1.0.0 net: api.acme.example; secrets: 2; url: ACME_URL=chat.acme.example; ports: notify"]);
    expect(JSON.stringify(log)).not.toContain("s3cret");
    expect(starts).toHaveLength(1);
    expect(starts[0]!.secretSlots).toEqual([
      { name: "ACME_TOKEN", hosts: ["api.acme.example"] }, { name: "ACME_URL", hosts: [], urlHost: "chat.acme.example" },
    ]);
  });

  it("a bad URL is url_refused with its field and reason, and nothing is approved, stored or started", async () => {
    const { h, store, lines, starts, upload } = host();
    const pendingId = await upload();
    for (const [value, reason] of [
      ["http://chat.acme.example/x", "not_https"], ["https://u:p@chat.acme.example/", "userinfo"], ["https://93.184.216.34/", "ip_literal"],
      ["https://lan.acme.example/", "private_address"], ["not a url", "bad_url"],
    ] as const) {
      expect(await h.approve("acme-chat", { pendingId, acceptUnsigned: true, secrets: { ACME_TOKEN: "t0k", ACME_URL: value } }, "owner"))
        .toEqual({ ok: false, status: 400, code: "url_refused", field: "ACME_URL", reason });
    }
    const r = store.get("acme-chat")!;
    expect(r.current).toBeUndefined();
    expect(r.pending?.pendingId).toBe(pendingId);
    expect(store.secretNames("acme-chat")).toEqual([]);
    expect(lines("plugin.approved")).toEqual([]);
    expect(lines("plugin.secret.set")).toEqual([]);
    expect(starts).toEqual([]);
  });

  it("an approve without a URL value leaves the slot unapproved; an ungranted URL slot is not checked", async () => {
    const { h, store, lines, starts, upload } = host();
    expect(await h.approve("acme-chat", { pendingId: await upload(), acceptUnsigned: true, grants: { secrets: ["ACME_TOKEN"] } }, "owner"))
      .toMatchObject({ ok: true, status: 200 });
    expect(store.get("acme-chat")!.current!.urlHosts).toBeUndefined();
    expect(lines("plugin.approved")).toEqual(["acme-chat 1.0.0 net: api.acme.example; secrets: 1; ports: notify"]);
    expect(starts[0]!.secretSlots).toEqual([{ name: "ACME_TOKEN", hosts: ["api.acme.example"] }]);
  });

  it("an update approval keeps the approved host, replaces it with a new URL, and drops it with the grant", async () => {
    const { h, store, lines, starts, upload } = host();
    await h.approve("acme-chat", { pendingId: await upload(), acceptUnsigned: true, secrets: { ACME_URL: "https://chat.acme.example/a" } }, "owner");
    // Kept: no new value.
    expect(await h.approve("acme-chat", { pendingId: await upload({ version: "1.1.0" }), acceptUnsigned: true }, "owner")).toMatchObject({ status: 200 });
    expect(store.get("acme-chat")!.current!.urlHosts).toEqual({ ACME_URL: "chat.acme.example" });
    // A refused URL on an update leaves the running version and its host as they were.
    const p2 = await upload({ version: "1.2.0" });
    expect(await h.approve("acme-chat", { pendingId: p2, acceptUnsigned: true, secrets: { ACME_URL: "https://lan.acme.example/" } }, "owner"))
      .toMatchObject({ status: 400, code: "url_refused", field: "ACME_URL", reason: "private_address" });
    expect(store.get("acme-chat")!.current).toMatchObject({ version: "1.1.0", urlHosts: { ACME_URL: "chat.acme.example" } });
    expect(store.secret("acme-chat", "ACME_URL")).toBe("https://chat.acme.example/a");
    // Replaced: a new URL's host.
    expect(await h.approve("acme-chat", { pendingId: p2, acceptUnsigned: true, secrets: { ACME_URL: "https://new.acme.example/b" } }, "owner"))
      .toMatchObject({ status: 200 });
    expect(store.get("acme-chat")!.current!.urlHosts).toEqual({ ACME_URL: "new.acme.example" });
    expect(starts.at(-1)!.secretSlots).toContainEqual({ name: "ACME_URL", hosts: [], urlHost: "new.acme.example" });
    // Dropped with the grant.
    expect(await h.approve("acme-chat", { pendingId: await upload({ version: "1.3.0" }), acceptUnsigned: true, grants: { secrets: ["ACME_TOKEN"] } }, "owner"))
      .toMatchObject({ status: 200 });
    expect(store.get("acme-chat")!.current!.urlHosts).toBeUndefined();
    expect(lines("plugin.approved")).toEqual([
      "acme-chat 1.0.0 net: api.acme.example; secrets: 2; url: ACME_URL=chat.acme.example; ports: notify",
      "acme-chat 1.1.0 net: api.acme.example; secrets: 2; url: ACME_URL=chat.acme.example; ports: notify",
      "acme-chat 1.2.0 net: api.acme.example; secrets: 2; url: ACME_URL=new.acme.example; ports: notify",
      "acme-chat 1.3.0 net: api.acme.example; secrets: 1; ports: notify",
    ]);
  });

  it("after approval the PUT of the same host saves (the approve and PUT sides meet)", async () => {
    const { h, upload } = host();
    await h.approve("acme-chat", { pendingId: await upload(), acceptUnsigned: true, secrets: { ACME_URL: "https://chat.acme.example/a" } }, "owner");
    expect(await h.setSecret("acme-chat", "ACME_URL", { value: "https://chat.acme.example/rotated" })).toMatchObject({ ok: true, status: 200 });
  });
});

describe("#6728: the approve route's wire shape (what the web reads, #1529)", () => {
  it("400 {error, code, field, reason} for a bad URL; 200 with urlHost for a good one", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-6728-ap-"));
    keyDir = mkdtempSync(join(tmpdir(), "orcie-6728-ap-key-"));
    srv = await startServer({
      port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { installed: [], processes: readyProcess, resolve },
    });
    const owner = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
      method, headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const fd = new FormData();
    fd.append("file", new Blob([pkg() as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf }, body: fd });
    expect(up.status).toBe(201);
    const pendingId = ((await up.json()) as any).pendingId as string;

    const bad = await call("POST", "/api/plugins/acme-chat/approve", { pendingId, acceptUnsigned: true, secrets: { ACME_URL: "https://lan.acme.example/x" } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "url_refused", code: "url_refused", field: "ACME_URL", reason: "private_address" });

    const ok = await call("POST", "/api/plugins/acme-chat/approve", { pendingId, acceptUnsigned: true, secrets: { ACME_URL: "https://chat.acme.example/hooks/abc" } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).slots.find((s: { name: string }) => s.name === "ACME_URL")).toMatchObject({ hosts: [], url: true, urlHost: "chat.acme.example", set: true });
    const audit = ((await (await call("GET", "/api/audit?kind=plugin.approved&limit=50")).json()) as any).entries as Array<{ detail: string }>;
    expect(audit.map((e) => e.detail)).toEqual(["acme-chat 1.0.0 net: api.acme.example; secrets: 2; url: ACME_URL=chat.acme.example; ports: notify"]);
  });
});
