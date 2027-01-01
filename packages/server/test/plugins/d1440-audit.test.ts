// #1440 acceptance audit, server half (Q122) [automapal-orcie-fe-2]: one test per criterion of issue 1440 (the plugin API), on main as
// it stands. A criterion main meets is a plain test; a gap is `it.fails` with its reason in the title. The web half (the install
// screen's permission list, the zh-CN/en docs) is apps/web/test/plugins/d1440-audit.test.tsx. Drivers: the real plugin host and
// pluginFetcher with a fake process in place of the container, a fake wire and a fake DNS lookup. Feishu itself lives in the pilot
// user's repo (owner's call on #1440), so criterion 3 is checked by proxy: core has the sign-in and notify ports an outside plugin
// needs, the guide's example plugins use only them, and core source names no vendor. Phase 2 points at the #1538 store audit.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { validateManifest } from "@orcie/plugin-sdk";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { grantsWithin, requestedGrants } from "../../src/domain/plugins.js";
import { pluginFetcher } from "../../src/adapters/plugin-fetch.js";
import { pluginDockerArgs } from "../../src/adapters/plugin-docker.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const ROOT = join(__dirname, "../../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const CANARY = "d1440-canary-3b9e";

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };
type Boot = (fp: FakePlugin) => Promise<void>;
/** A fake plugin run: answers the host's calls with {ok: true} (after `boot` on initialize) and lets the test call the host. */
class FakePlugin implements PluginProcess {
  calls: string[] = [];
  killed = false;
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  constructor(readonly spec: PluginProcessSpec, private readonly boot: Boot) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    this.calls.push(m.method);
    this.send({ jsonrpc: "2.0", id: m.id, result: m.method === "initialize" ? {} : { ok: true } });
    if (m.method === "initialize") void this.boot(this);
  }
  private send(m: object) { if (!this.killed) this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { if (this.killed) return; this.killed = true; this.exit?.(null); }
}
const codeOf = (m: Msg) => m.error?.data?.code ?? "ok";

let dir = "";
const t = Date.parse("2027-01-01T10:00:00Z");
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

/** A host with the real fetcher. Each plugin's run is a FakePlugin that runs `boots[pluginId]` after initialize. */
function setup(boots: Record<string, Boot>) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d1440-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const log: string[] = [];
  const audit = { record: (e: AuditEvent) => { log.push(`${e.kind} ${e.detail}`); }, recent: () => [] } as never;
  const sent: Array<{ host: string; headers: Record<string, string> }> = [];
  const fetcher = pluginFetcher({
    audit, own: new Set(), now: () => t, resolve: async () => ["93.184.216.34"],
    secretValue: (_id, name) => (name === "APP_SECRET" || name === "OTHER" ? CANARY : undefined),
    request: async (a, _u, init) => { sent.push({ host: a.host, headers: { ...(init.headers ?? {}) } }); return new Response("{}", { status: 200 }); },
  });
  const notifier = createNotifier({ prefs, audit, now: () => new Date(t) });
  const procs: FakePlugin[] = [];
  const host = createPluginHost({
    notifier, prefs, store: openSqlitePlugins(dir, "w1"), audit, now: () => new Date(t), serverKey: { load: () => Buffer.alloc(32, 7) },
    processes: (spec) => { const p = new FakePlugin(spec, boots[spec.pluginId] ?? (async (fp) => { await fp.call("ready", {}); })); procs.push(p); return p; },
    fetcher,
  });
  const run = (id: string) => procs.filter((p) => p.spec.pluginId === id).at(-1)!;
  return { host, notifier, prefs, log, sent, run };
}
const chat = (g: Partial<PluginGrants> = {}): InstalledPlugin => ({
  pluginId: "chat", packageDir: "/srv/plugins/chat", entry: "main.js",
  grants: { ports: { notify: [{ id: "bot", label: "Bot" }], signin: [{ id: "main", label: "Chat sign-in" }] }, net: ["open.chat.example"], secrets: ["APP_SECRET"], people: [], ...g },
  secretSlots: [{ name: "APP_SECRET", hosts: ["open.chat.example"] }, { name: "OTHER", hosts: ["open.chat.example"] }],
});
const hello = (): InstalledPlugin => ({ pluginId: "hello", packageDir: "/srv/plugins/hello", entry: "main.js", grants: { ports: { notify: [{ id: "notes", label: "Notes" }] }, net: [], secrets: [], people: [] } });
const registerAll = (ids: Array<[string, string]>): Boot => async (fp) => {
  for (const [port, id] of ids) await fp.call("register", { port, id, label: id });
  await fp.call("ready", {});
};

function files(d: string, keep: (n: string) => boolean): string[] {
  return readdirSync(join(ROOT, d)).flatMap((n) => {
    const p = join(d, n);
    return statSync(join(ROOT, p)).isDirectory() ? files(p, keep) : keep(n) ? [p] : [];
  });
}

describe("#1440 acceptance audit (server half)", () => {
  it("1. a plugin can't act outside its requested permissions: no ungranted port, host or secret, no network of its own, and a wider update waits", async () => {
    const got: string[] = [];
    const { host, notifier, sent, log } = setup({ chat: async (fp) => {
      for (const [port, id] of [["notify", "bot"], ["notify", "other"], ["signin", "main"], ["signin", "admin"], ["hooks", "events"], ["messages", "room"]]) {
        got.push(`${port}:${id} ${codeOf(await fp.call("register", port === "hooks" || port === "messages" ? { port, path: id } : { port, id, label: id }))}`);
      }
      await fp.call("ready", {});
      for (const params of [
        { url: "https://evil.example/x" },
        { url: "https://open.chat.example/x", headers: { authorization: "{{secret:OTHER}}" } },
        { url: "https://open.chat.example/x", headers: { authorization: "{{secret:APP_SECRET}}" } },
      ]) got.push(`fetch ${codeOf(await fp.call("fetch", params))}`);
    } });
    host.add(chat());
    await settle(); await settle(); await settle();
    expect(got).toEqual([
      "notify:bot ok", "notify:other not_granted", "signin:main ok", "signin:admin not_granted", "hooks:events not_granted", "messages:room not_granted",
      "fetch host_not_granted", "fetch unknown_secret", "fetch ok",
    ]);
    // Only the granted call went out, to the granted host, with the granted slot filled in on the wire.
    expect(sent).toEqual([{ host: "open.chat.example", headers: expect.objectContaining({ authorization: CANARY }) }]);
    expect(log).toContain("plugin.refused chat host_not_granted");
    expect(notifier.list("p1").map((c) => c.id)).toContain("chat--bot");
    expect(notifier.list("p1").map((c) => c.id)).not.toContain("chat--other");
    // The container has no network, no capabilities and a read-only root: fetch through core is its only way out.
    const args = pluginDockerArgs({ pluginId: "chat", packageDir: "/srv/plugins/chat", entry: "main.js" } as never, { workspaceId: "w1" }, "r1").join(" ");
    expect(args).toContain("--network none");
    expect(args).toContain("--cap-drop ALL");
    expect(args).toContain("--read-only");
    // An update that asks for more than was approved is held for the owner.
    const m = (net: string[]) => { const r = validateManifest({ id: "chat", name: "Chat", version: "1.0.0", author: "A", orcieApi: "^1", entry: "main.js", runtime: "node20", ports: { notify: [{ id: "bot", label: "Bot" }] }, net, secrets: [] }); if (!r.ok) throw new Error("manifest"); return requestedGrants(r.manifest); };
    expect(grantsWithin(m(["open.chat.example"]), m(["open.chat.example"]))).toBe(true);
    expect(grantsWithin(m(["open.chat.example", "evil.example"]), m(["open.chat.example"]))).toBe(false);
    host.stopAll();
  });

  it("2. disable and uninstall stop a plugin at once, and Orcie and other plugins keep working", async () => {
    const { host, notifier, prefs, run } = setup({ chat: registerAll([["notify", "bot"], ["signin", "main"]]), hello: registerAll([["notify", "notes"]]) });
    host.add(chat()); host.add(hello());
    await settle(); await settle();
    expect([host.status("chat"), host.status("hello")]).toEqual(["running", "running"]);
    notifier.setOn("p1", "chat--bot", true); notifier.setOn("p1", "hello--notes", true);
    expect(host.signinSources().map((s) => s.pluginId)).toContain("chat");

    host.disable("chat");
    expect(run("chat").killed).toBe(true);
    expect(host.status("chat")).toBe("disabled");
    expect(notifier.list("p1").map((c) => c.id)).not.toContain("chat--bot");
    expect(host.signinSources().map((s) => s.pluginId)).not.toContain("chat");
    // The rest keeps working: a notice still reaches the other plugin, and none reaches the disabled one.
    const before = run("chat").calls.length;
    await notifier.notify(["p1"], { title: "T", text: "X" });
    await settle();
    expect(run("hello").calls).toContain("notify.send");
    expect(run("chat").calls).toHaveLength(before);
    expect(host.status("hello")).toBe("running");
    expect(prefs.get("p1", "chat--bot")).toBe(true); // disable keeps members' choices

    host.remove("chat");
    expect(prefs.get("p1", "chat--bot")).toBeUndefined();
    expect(host.signinSources().map((s) => s.pluginId)).not.toContain("chat");
    expect(host.status("hello")).toBe("running");
    host.stopAll();
  });

  it("3. Feishu-style sign-in and notifications need no core change: the signin and notify ports, the guide's examples on them, no vendor in core", () => {
    // The two example plugins in the guide are outside core and use only the ports (criterion 2 drives the host side of both).
    for (const ex of ["example-signin", "hello-notify"]) {
      const r = validateManifest(JSON.parse(read(`docs/guide/examples/${ex}/orcie-plugin.json`)));
      expect([ex, r.ok]).toEqual([ex, true]);
    }
    expect(Object.keys(JSON.parse(read("docs/guide/examples/example-signin/orcie-plugin.json")).ports)).toEqual(["signin"]);
    expect(Object.keys(JSON.parse(read("docs/guide/examples/hello-notify/orcie-plugin.json")).ports)).toEqual(["notify"]);
    // Core code names no vendor (comments stripped, as in d1444 test 3).
    const src = ["packages/server/src", "apps/web/src", "packages/contract/src"].flatMap((d) => files(d, (n) => /\.(ts|tsx|json)$/.test(n)));
    expect(src.length).toBeGreaterThan(100);
    const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src.filter((f) => /\b(feishu|lark(suite)?)\b|飞书|飛書/i.test(code(f)))).toEqual([]);
  });

  it("4a. Phase 2 plumbing: the server has store install and update (d1538 boxes 2 and 5 met), and an update is checked against the approved grants", () => {
    const d1538 = read("packages/server/test/plugins/d1538-audit.test.ts");
    expect(d1538).toMatch(/\n {2}it\("2\. the server has the store routes/);
    expect(d1538).toMatch(/\n {2}it\("5\. an e2e installs from a store and takes its update/);
    expect(read("packages/server/src/domain/plugins.ts")).toMatch(/grantsWithin\(/);
  });

  // Gap: the d1538 goal test is still it.fails, since the live default store index lists no plugin. Until the orcie-plugins release
  // publishes one, no second workspace can install from the store or get its updates.
  it.fails("4b. Phase 2: a second workspace installs a plugin published from the store and gets updates: d1538's goal is still a gap (the live index lists 0 plugins)", () => {
    expect(read("packages/server/test/plugins/d1538-audit.test.ts")).not.toMatch(/it\.fails\("goal:/);
  });
});
