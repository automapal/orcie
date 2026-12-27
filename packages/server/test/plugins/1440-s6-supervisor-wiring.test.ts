// #1440 slice 6: the routes (slice 5) start and stop plugins through the supervisor (slice 2). Approve and Enable unpack the
// package and wait for the plugin's `ready`; Disable and Remove stop it; an update swaps it; a restart brings back the ones that
// were on. A fake process stands in for the container. [automapal-orcie-be-2]
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost } from "../../src/domain/plugin-host.js";
import { runStatus } from "../../src/domain/plugin-supervisor-hooks.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

// ---- a tiny ustar writer ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o600, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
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
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"], ...over,
});
const pkg = (over: Record<string, unknown> = {}) =>
  tar([["orcie-plugin.json", JSON.stringify(manifest(over))], ["dist/", null], ["dist/main.js", `// ${String(over.version ?? "1.0.0")}\n`]]);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

// ---- a fake container ----
type Mode = "boot" | "die" | "silent";
class FakePlugin implements PluginProcess {
  /** Killed by the host, or exited on its own. */
  killed = false;
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  constructor(readonly spec: PluginProcessSpec, private readonly mode: Mode) {}
  write(line: string) {
    const m = JSON.parse(line) as { id?: number; method?: string };
    if (m.method !== "initialize") return;
    this.send({ jsonrpc: "2.0", id: m.id, result: {} });
    if (this.mode === "die") { setTimeout(() => { this.killed = true; this.exit?.(1); }, 0); return; }
    if (this.mode === "boot") setTimeout(() => {
      this.send({ jsonrpc: "2.0", id: this.next++, method: "register", params: { port: "notify", id: "dm", label: "Acme DM" } });
      this.send({ jsonrpc: "2.0", id: this.next++, method: "ready", params: {} });
    }, 0);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* nothing */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { if (this.killed) return; this.killed = true; this.exit?.(null); }
}

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("#1440 slice 6: the plugin store unpacks a version for the read-only mount", () => {
  it("checks the digest, writes files 0644 and folders 0755, reuses the folder, and drops it with the package", () => {
    const store = openPluginStore(tmp("orcie-1440s6-store-"), "w1", () => Buffer.alloc(32, 1));
    const bytes = pkg();
    store.savePackage("acme-chat", "1.0.0", bytes);
    expect(() => store.unpack("acme-chat", "1.0.0", "0".repeat(64))).toThrow(/doesn't match its digest/);
    const out = store.unpack("acme-chat", "1.0.0", sha(bytes));
    expect(readFileSync(join(out, "dist", "main.js"), "utf8")).toBe("// 1.0.0\n");
    expect(statSync(join(out, "dist", "main.js")).mode & 0o777).toBe(0o644);
    expect(statSync(join(out, "orcie-plugin.json")).mode & 0o777).toBe(0o644);
    expect(statSync(join(out, "dist")).mode & 0o777).toBe(0o755);
    expect(statSync(out).mode & 0o777).toBe(0o755);
    expect(store.unpack("acme-chat", "1.0.0", "ignored once unpacked")).toBe(out);
    store.dropPackage("acme-chat", "1.0.0");
    expect(existsSync(out)).toBe(false);
  });

  it("refuses a package the SDK refuses, leaving nothing behind", () => {
    const root = tmp("orcie-1440s6-bad-");
    const store = openPluginStore(root, "w1", () => Buffer.alloc(32, 1));
    const bad = tar([["orcie-plugin.json", "{}"], ["../escape.js", "x"]]);
    store.savePackage("acme-chat", "1.0.0", bad);
    expect(() => store.unpack("acme-chat", "1.0.0", sha(bad))).toThrow(/acme-chat 1\.0\.0/);
    expect(existsSync(join(root, "plugins", "w1", "acme-chat", "1.0.0"))).toBe(false);
  });
});

describe("#1440 slice 6: the supervisor's ready and set", () => {
  const host = (mode: () => Mode) => {
    const d = tmp("orcie-1440s6-host-");
    const prefs = openSqliteNotificationPrefs(d, "w1");
    const audit = { record: () => undefined, recent: () => [] } as never;
    const procs: FakePlugin[] = [];
    const h = createPluginHost({
      notifier: createNotifier({ prefs, audit, now: () => new Date() }), prefs, store: openSqlitePlugins(d, "w1"), audit, now: () => new Date(),
      serverKey: { load: () => Buffer.alloc(32, 7) }, processes: (spec) => { const p = new FakePlugin(spec, mode()); procs.push(p); return p; },
    });
    return { h, procs };
  };
  const grants = { ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: [], secrets: [], people: [] };
  const plugin = (packageDir = "/p/1") => ({ pluginId: "acme-chat", packageDir, entry: "dist/main.js", grants });

  it("ready resolves on the plugin's ready, rejects when it exits first or is stopped, and when it isn't running", async () => {
    let mode: Mode = "boot";
    const { h } = host(() => mode);
    await expect(h.ready("acme-chat")).rejects.toThrow(/not running/);
    h.add(plugin());
    await h.ready("acme-chat");
    expect(h.status("acme-chat")).toBe("running");
    await h.ready("acme-chat"); // already ready
    h.disable("acme-chat");
    mode = "die";
    h.start("acme-chat");
    await expect(h.ready("acme-chat")).rejects.toThrow(/exited before ready/);
    h.disable("acme-chat");
    mode = "silent";
    h.start("acme-chat");
    const waiting = h.ready("acme-chat");
    h.disable("acme-chat");
    await expect(waiting).rejects.toThrow(/stopped before ready/);
    h.stopAll();
  });

  it("set adds a plugin turned off, and replaces a running one with the new definition, stopped", async () => {
    const { h, procs } = host(() => "boot");
    h.set(plugin("/p/1"));
    expect(h.status("acme-chat")).toBe("disabled");
    expect(procs).toHaveLength(0);
    h.start("acme-chat");
    await h.ready("acme-chat");
    h.set(plugin("/p/2"));
    expect(procs[0]!.killed).toBe(true);
    expect(h.status("acme-chat")).toBe("disabled");
    h.start("acme-chat");
    await h.ready("acme-chat");
    expect(procs.map((p) => p.spec.packageDir)).toEqual(["/p/1", "/p/2"]);
    h.stopAll();
  });

  it("maps the supervisor's states to the Settings row's", () => {
    expect(runStatus("starting")).toEqual({ state: "starting" });
    expect(runStatus("running")).toEqual({ state: "running" });
    expect(runStatus("stopped")).toEqual({ state: "restarting" });
    expect(runStatus("failing")).toEqual({ state: "failing" });
    expect(runStatus(undefined)).toEqual({ state: "failing" });
  });
});

describe("#1440 slice 6: the routes drive the supervisor", () => {
  type Who = { cookie: string; csrf: string };
  const j = async (r: Response) => (await r.json()) as any;
  const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
    method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const upload = (who: Who, bytes: Uint8Array, sig: Uint8Array) => {
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([sig as Uint8Array<ArrayBuffer>]), "plugin.sig");
    return fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: who.cookie, "x-csrf-token": who.csrf }, body: fd });
  };
  const { privateKey } = generateKeyPairSync("ed25519");
  const sigOf = (bytes: Uint8Array, version: string) =>
    Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version, bytes, privateKey })));
  const install = async (o: Who, version: string) => {
    const bytes = pkg({ version });
    const up = await upload(o, bytes, sigOf(bytes, version));
    if (![200, 201].includes(up.status)) throw new Error(`upload ${up.status} ${await up.text()}`);
    return call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: (await j(up)).pendingId });
  };
  const row = async (o: Who) => ((await j(await call(o, "GET", "/api/plugins"))).plugins as any[])[0];

  let mode: Mode = "boot";
  const procs: FakePlugin[] = [];
  // The first boot signs the owner in with two-step; a restart keeps that session (the web sessions are on disk).
  const boot = async (dataDir: string, keyDir: string) => {
    srv = await startServer({
      port: 0, dataDir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { processes: (spec) => { const p = new FakePlugin(spec, mode); procs.push(p); return p; } },
    });
  };
  const first = async (dataDir: string, keyDir: string) => { await boot(dataDir, keyDir); return ownerSession(srv!.url, dataDir, true); };
  const live = () => procs.filter((p) => !p.killed);

  it("approve starts the unpacked package; disable, enable, update and remove start and stop it; a restart brings it back", async () => {
    mode = "boot"; procs.length = 0;
    const dataDir = tmp("orcie-1440s6-"), keyDir = tmp("orcie-1440s6-key-");
    const o = await first(dataDir, keyDir);
    const ap = await install(o, "1.0.0");
    expect(ap.status).toBe(200);
    expect(await j(ap)).toMatchObject({ state: "running", version: "1.0.0" });
    expect(live()).toHaveLength(1);
    expect(procs[0]!.spec.packageDir).toMatch(/acme-chat[/\\]1\.0\.0$/);
    expect(readFileSync(join(procs[0]!.spec.packageDir, "dist", "main.js"), "utf8")).toBe("// 1.0.0\n");
    expect(procs[0]!.spec.entry).toBe("dist/main.js");

    expect((await call(o, "POST", "/api/plugins/acme-chat/disable", {})).status).toBe(200);
    expect(live()).toHaveLength(0);
    expect(await row(o)).toMatchObject({ state: "off" });
    const en = await call(o, "POST", "/api/plugins/acme-chat/enable", {});
    expect(en.status).toBe(200);
    expect(await j(en)).toMatchObject({ state: "running" });
    expect(live()).toHaveLength(1);

    // An update swaps the running plugin for the new version's folder.
    expect((await install(o, "1.1.0")).status).toBe(200);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.spec.packageDir).toMatch(/acme-chat[/\\]1\.1\.0$/);
    expect(await row(o)).toMatchObject({ state: "running", version: "1.1.0" });

    // A restart starts the plugin that was on, from the folder already unpacked.
    await srv!.stop(); srv = undefined;
    expect(live()).toHaveLength(0);
    await boot(dataDir, keyDir);
    await expect.poll(async () => (await row(o)).state).toBe("running");
    expect(live()).toHaveLength(1);
    expect(live()[0]!.spec.packageDir).toMatch(/acme-chat[/\\]1\.1\.0$/);

    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(204);
    expect(live()).toHaveLength(0);
    expect((await j(await call(o, "GET", "/api/plugins"))).plugins).toEqual([]);
    expect(existsSync(procs[0]!.spec.packageDir)).toBe(false);
  });

  it("a plugin that exits before ready fails the approve, isn't left on, and is off after a restart", async () => {
    mode = "die"; procs.length = 0;
    const dataDir = tmp("orcie-1440s6-"), keyDir = tmp("orcie-1440s6-key-");
    const o = await first(dataDir, keyDir);
    const ap = await install(o, "1.0.0");
    expect(ap.status).toBe(502);
    expect(live()).toHaveLength(0);
    expect(await row(o)).toMatchObject({ state: "off" });
    await srv!.stop(); srv = undefined;
    procs.length = 0;
    await boot(dataDir, keyDir);
    expect(await row(o)).toMatchObject({ state: "off" });
    expect(procs).toHaveLength(0);
  });
});
