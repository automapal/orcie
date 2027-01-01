// #1440 acceptance audit, server half (plugin API) [automapal-orcie-be-2]: one test per box of issue 1440's acceptance list that the
// server owns, on main as it stands. A box main meets is a plain test; a box it misses is `it.fails` with its reason in the title.
// The web half (install screen permissions, Settings disable, the docs box) is Q123. The store gap reads the live store release, so
// it needs the network; offline it also fails, as expected. A fake process stands in for the plugin's container.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ed25519PublicKey } from "@orcie/plugin-sdk";
import type { PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { createPluginFetch } from "../../src/adapters/plugin-fetch.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import { STORE_HOSTS } from "../../src/adapters/plugin-store-fetch.js";
import { STORE_DEFAULT_KEY, STORE_DEFAULT_URL, validateIndex, type IndexCheck } from "../../src/domain/plugin-store-index.js";
import { index, keys, plugin as storePlugin, release } from "../../test-support/plugin-store-fixture.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type Handler = (params: Record<string, unknown>, fp: FakePlugin) => unknown;
/** A fake plugin (as in 1440-plugin-host.test.ts): answers the host's calls from `handlers` and can call the host. */
class FakePlugin implements PluginProcess {
  killed = false;
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  private waiting = new Map<number, (m: Record<string, unknown>) => void>();
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, Handler>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method === "string") {
      const h = this.handlers[m.method];
      if (!h) return;
      void Promise.resolve().then(async () => {
        try { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); } catch (e) {
          this.reply({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: String((e as Error).message), data: { code: (e as Error).message } } });
        }
      });
    } else this.waiting.get(m.id as number)?.(m);
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.reply({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { if (this.killed) return; this.killed = true; this.exit?.(null); }
}

const grants = (extra: Partial<PluginGrants> = {}): PluginGrants => ({
  ports: { notify: [{ id: "bot", label: "Bot" }] }, net: ["open.example.com"], secrets: [], people: [], ...extra,
});
const installed = (pluginId: string, g = grants()): InstalledPlugin => ({ pluginId, packageDir: `/srv/plugins/${pluginId}`, entry: "index.js", grants: g });
const code = (m: unknown) => (m as { error?: { data?: { code?: string } } }).error?.data?.code ?? "ok";

let dir = "";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** A host whose plugins all run `initialize`; `fetch` goes through the real allowlist with a wire that only records. */
function setup(initialize: Handler) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1440-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const store = openSqlitePlugins(dir, "w1");
  const log: AuditEvent[] = [];
  const audit = { record: (e: AuditEvent) => { log.push(e); }, recent: () => [], page: () => [] } as never;
  const clock = new Date("2027-01-01T10:00:00Z");
  const notifier = createNotifier({ prefs, audit, now: () => clock });
  const procs = new Map<string, FakePlugin>();
  const wire: string[] = [];
  const host = createPluginHost({
    notifier, prefs, store, audit, now: () => clock, serverKey: { load: () => Buffer.alloc(32, 7) },
    processes: (spec) => { const p = new FakePlugin(spec, { initialize }); procs.set(spec.pluginId, p); return p; },
    fetcher: (p) => createPluginFetch({
      pluginId: p.pluginId, grants: { net: p.grants.net, secrets: [] }, secretValue: () => undefined,
      resolve: async () => ["93.184.216.34"], audit, own: new Set(),
      request: async (_a, u) => { wire.push(u.href); return new Response("ok", { status: 200 }); },
    }) as never,
  });
  return { host, notifier, procs, wire };
}
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
/** Registers its `bot` notify channel and says ready. */
const boot: Handler = (_p, fp) => {
  void (async () => { await fp.call("register", { port: "notify", id: "bot", label: "Bot" }); await fp.call("ready", {}); })();
  return {};
};

/** Every file under `d`, relative to ROOT, skipping node_modules and build output. */
function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(join(ROOT, d))) {
    if (n === "node_modules" || n === "dist" || n.startsWith(".")) continue;
    const p = join(d, n);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

async function liveIndex(): Promise<IndexCheck> {
  const get = async (url: string) => {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const key = ed25519PublicKey(STORE_DEFAULT_KEY.key);
  if (!key) throw new Error("STORE_DEFAULT_KEY is not an Ed25519 key");
  return validateIndex({ bytes: await get(STORE_DEFAULT_URL), sigBytes: await get(`${STORE_DEFAULT_URL}.sig`), key, hosts: new Set<string>(STORE_HOSTS) });
}

describe("#1440 acceptance audit (server half)", () => {
  it("1. a plugin can't act outside its granted permissions: ungranted ports, ids and hosts are refused, nothing leaves the wire", async () => {
    const got: unknown[] = [];
    const { host, notifier, wire } = setup((_p, fp) => {
      void (async () => {
        got.push(await fp.call("register", { port: "notify", id: "other", label: "x" })); // a notify id not granted
        got.push(await fp.call("register", { port: "signin", id: "main", label: "x" })); // a port not granted
        got.push(await fp.call("register", { port: "hooks", path: "/in" }));
        got.push(await fp.call("register", { port: "vault", id: "all" })); // no such port
        got.push(await fp.call("register", { port: "notify", id: "bot", label: "Bot" }));
        got.push(await fp.call("fetch", { url: "https://evil.example/steal" })); // a host not granted
        got.push(await fp.call("fetch", { url: "https://open.example.com/ok" }));
        await fp.call("ready", {});
      })();
      return {};
    });
    host.add(installed("acme"));
    await settle(); await settle();
    expect(got.map(code)).toEqual(["not_granted", "not_granted", "not_granted", "bad_port", "ok", "host_not_granted", "ok"]);
    expect(wire).toEqual(["https://open.example.com/ok"]);
    expect(notifier.list("p1").map((c) => c.id)).toEqual(["acme--bot"]);
    expect(host.signinSources()).toEqual([]);
    host.stopAll();
  });

  it("2. disabling or uninstalling a plugin stops it at once and the rest of Orcie keeps working", async () => {
    const { host, notifier, procs } = setup(boot);
    host.add(installed("acme"));
    host.add(installed("other"));
    await settle();
    expect(notifier.list("p1").map((c) => c.id).sort()).toEqual(["acme--bot", "other--bot"]);
    host.disable("acme");
    expect(procs.get("acme")!.killed).toBe(true); // synchronously: no await between the call and the kill
    expect(host.status("acme")).toBe("disabled");
    expect(notifier.list("p1").map((c) => c.id)).toEqual(["other--bot"]);
    expect(host.status("other")).toBe("running");
    host.remove("acme");
    expect(host.status("acme")).toBeUndefined();
    host.remove("other");
    expect(procs.get("other")!.killed).toBe(true);
    expect(notifier.list("p1")).toEqual([]);
    // Orcie still works after both are gone: a new install starts and registers as before.
    host.add(installed("third"));
    await settle();
    expect(host.status("third")).toBe("running");
    expect(notifier.list("p1").map((c) => c.id)).toEqual(["third--bot"]);
    host.stopAll();
  });

  it("3a. core has the sign-in and notification ports with no Feishu-specific code, and vendor-neutral plugins use both", async () => {
    const core = walk("packages/server/src").filter((p) => /\.(ts|js)$/.test(p));
    expect(core.length).toBeGreaterThan(50);
    expect(core.filter((p) => /feishu|lark/i.test(read(p)))).toEqual([]);
    const signin = JSON.parse(read("docs/guide/examples/example-signin/orcie-plugin.json"));
    expect(signin.ports.signin).toHaveLength(1);
    const notify = JSON.parse(read("packages/server/test/plugins/fixtures/webhook-notify/orcie-plugin.json"));
    expect(notify.ports.notify).toHaveLength(1);
    const { host, notifier } = setup((_p, fp) => {
      void (async () => {
        await fp.call("register", { port: "signin", id: "main", label: "Sign in" });
        await fp.call("register", { port: "notify", id: "bot", label: "Bot" });
        await fp.call("ready", {});
      })();
      return {};
    });
    host.add(installed("idp", grants({ ports: { signin: [{ id: "main", label: "Sign in" }], notify: [{ id: "bot", label: "Bot" }] } })));
    await settle();
    expect(host.signinSources()).toEqual([{ pluginId: "idp", signinId: "main", label: "Sign in", state: "ok" }]);
    expect(notifier.list("p1").map((c) => c.id)).toEqual(["idp--bot"]);
    host.stopAll();
  });

  it.fails("3b. Feishu sign-in and notifications work as an installed plugin: no Feishu plugin package exists (design §9 item 6 keeps it in the pilot user's repo)", () => {
    const manifests = [...walk("packages"), ...walk("docs")].filter((p) => p.endsWith("orcie-plugin.json"));
    expect(manifests.length).toBeGreaterThan(0);
    const feishu = manifests.map((p) => JSON.parse(read(p))).filter((m) => /feishu|lark/i.test(`${m.id} ${m.name}`));
    expect(feishu).toHaveLength(1);
    expect(feishu[0].ports.signin?.length).toBeGreaterThan(0);
    expect(feishu[0].ports.notify?.length).toBeGreaterThan(0);
  });

  it("4a. the server reads a signed store index with an update in it; install and update from it are 1538-store-install and 1538-auto-update", () => {
    for (const t of ["1538-store-install", "1538-auto-update"]) expect(read(`packages/server/test/plugins/${t}.test.ts`)).toMatch(/\bit\(/);
    const k = keys();
    const ix = index(k, { seq: 4, plugins: [storePlugin(k, [release(k, { version: "1.1.0" }), release(k, { version: "1.0.0" })])] });
    const ok = validateIndex({ bytes: ix.bytes, sigBytes: ix.sig, key: k.indexPub, hosts: new Set<string>(STORE_HOSTS), orcieKeys: k.orcieKeys });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.index.plugins[0]!.versions.map((v) => v.version)).toEqual(["1.1.0", "1.0.0"]); // newest first
  });

  it.fails("4b. a second workspace installs a plugin the first published, from the store: the live store lists 0 plugins (d1538 gap 3)", async () => {
    const c = await liveIndex();
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.index.plugins.length).toBeGreaterThan(0);
  }, 40_000);
});
