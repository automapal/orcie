// #1440 slice 4: the plugin hook and sign-in routes mounted in server.ts and served from the plugin host's live runs
// (plugin-host.md §4, §10 item 4). A fake process stands in for the container. [automapal-orcie-be-4]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer } from "../../src/adapters/http/server.js";
import type { SignedIn } from "../../src/adapters/plugin-routes.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Handler = (params: Record<string, unknown>, fp: FakePlugin) => unknown;
/** Answers the host's calls from `handlers` and can call the host. */
class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  private waiting = new Map<number, (m: Record<string, unknown>) => void>();
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, Handler>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
    const h = this.handlers[m.method];
    if (!h || m.id === undefined) return;
    void Promise.resolve().then(async () => {
      try { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); } catch (e) {
        this.reply({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: (e as Error).message, data: { code: (e as Error).message } } });
      }
    });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.reply({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

const grants: PluginGrants = {
  ports: { signin: [{ id: "main", label: "Acme" }], hooks: [{ path: "inbound" }, { path: "quiet" }] },
  net: ["login.acme.example"], secrets: [], people: ["link"],
};
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

/** Starts the server with one plugin that registers `signin main` and `hooks inbound` (not `quiet`), then `ready`. */
async function boot(handlers: Record<string, Handler>, signedIn?: SignedIn, readyGate?: Promise<void>) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440m-"));
  const refused: unknown[] = [];
  const procs: FakePlugin[] = [];
  const all: Record<string, Handler> = {
    initialize: (_p, fp) => {
      void (async () => {
        await fp.call("register", { port: "signin", id: "main", label: "Plugin's own label" });
        await fp.call("register", { port: "hooks", path: "inbound" });
        refused.push(await fp.call("register", { port: "hooks", path: "nope" }));
        await readyGate;
        await fp.call("ready", {});
      })();
      return {};
    },
    ...handlers,
  };
  // #1632 slice 2 [automapal-orcie-be-4]: a plugin source starts off; these tests are about the mounted routes, so the owner has it on.
  const sources = openSqliteSigninSources(dir, "default");
  sources.setEnabled("acme--main", true, new Date());
  sources.close();
  const srv = await startServer({ port: 0, dataDir: dir,
    plugins: { installed: [installed], processes: (spec) => { const p = new FakePlugin(spec, all); procs.push(p); return p; }, ...(signedIn ? { signedIn } : {}) } });
  const send = (method: string, path: string, init: RequestInit = {}) => fetch(`${srv.url}${path}`, { method, redirect: "manual", ...init });
  const live = async () => { for (let i = 0; i < 100 && (await send("POST", "/plugins/acme/hook/inbound", { body: "" })).status === 404; i++) await new Promise((r) => setTimeout(r, 20)); };
  return { srv, procs, send, live, refused, calls: (m: string) => procs.flatMap((p) => p.calls.filter((c) => c.method === m)) };
}

describe("#1440 plugin routes mounted on the server's live runs", () => {
  it("POST /plugins/:id/hook/:path reaches the ready run's hook.request and serves its reply; nothing before ready or ungranted", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const { srv, send, live, refused, calls } = await boot({
      "hook.request": (p) => ({ status: 201, body: Buffer.from(`got ${Buffer.from(String(p.body), "base64").toString()}`).toString("base64") }),
    }, undefined, gate);
    try {
      for (let i = 0; i < 100 && refused.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect((refused[0] as { error: { data: { code: string } } }).error.data.code).toBe("not_granted");
      // Registered but not ready: not mounted.
      expect((await send("POST", "/plugins/acme/hook/inbound", { body: "x" })).status).toBe(404);
      open();
      await live();
      // No Origin, as from another server; the cookie never reaches the plugin.
      const r = await send("POST", "/plugins/acme/hook/inbound", { body: "hello", headers: { cookie: "orcie_sid=secret", "x-acme-sig": "s1" } });
      expect(r.status).toBe(201);
      expect(await r.text()).toBe("got hello");
      const last = calls("hook.request").at(-1)!.params;
      expect(last).toMatchObject({ path: "inbound", headers: { "x-acme-sig": "s1" } });
      expect(JSON.stringify(last.headers)).not.toContain("secret");
      // Granted but never registered, and a path not granted at all.
      expect((await send("POST", "/plugins/acme/hook/quiet", { body: "x" })).status).toBe(404);
      expect((await send("POST", "/plugins/acme/hook/nope", { body: "x" })).status).toBe(404);
    } finally { await srv.stop(); }
  });

  it("GET /plugins/:id/signin/start sends the browser to the plugin's https URL with a state cookie", async () => {
    const { srv, send, live, calls } = await boot({ "signin.begin": (p) => ({ url: `https://login.acme.example/auth?state=${String(p.state)}` }) });
    try {
      await live();
      const r = await send("GET", "/plugins/acme/signin/start?entry=main");
      expect(r.status).toBe(302);
      const begin = calls("signin.begin").at(-1)!.params;
      expect(begin).toMatchObject({ id: "main", redirect: `${srv.url}/plugins/acme/signin/callback` });
      expect(r.headers.get("location")).toBe(`https://login.acme.example/auth?state=${String(begin.state)}`);
      expect(r.headers.get("set-cookie")).toMatch(/^orcie_plugin_signin=[^;]+; Path=\/plugins\/acme\/signin\/; HttpOnly; SameSite=Lax/);
      expect(r.headers.get("set-cookie")).not.toContain("Secure"); // the local listener is plain http
      expect((await send("GET", "/plugins/acme/signin/start?entry=other")).status).toBe(404);
    } finally { await srv.stop(); }
  });

  it("GET /plugins/:id/signin/callback completes through the plugin, hands the identity to core, then sends signin.linked", async () => {
    const seen: unknown[] = [];
    const signedIn: SignedIn = async (a) => { seen.push({ pluginId: a.pluginId, signinId: a.signinId, identity: a.identity }); return { ok: true, personRef: "ref-1" }; };
    const { srv, send, live, calls } = await boot({
      "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
      "signin.complete": () => ({ sub: "u-42", email: "ann@acme.example" }),
      "signin.linked": () => ({ ok: true }),
    }, signedIn);
    try {
      await live();
      const start = await send("GET", "/plugins/acme/signin/start?entry=main");
      const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
      const state = String(calls("signin.begin").at(-1)!.params.state);
      const r = await send("GET", `/plugins/acme/signin/callback?state=${state}&code=c1`, { headers: { cookie } });
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe("/");
      expect(calls("signin.complete").at(-1)!.params).toEqual({ id: "main", query: `state=${state}&code=c1` });
      expect(seen).toEqual([{ pluginId: "acme", signinId: "main", identity: { sub: "u-42", email: "ann@acme.example" } }]);
      for (let i = 0; i < 50 && calls("signin.linked").length === 0; i++) await new Promise((res) => setTimeout(res, 10));
      expect(calls("signin.linked").at(-1)!.params).toEqual({ id: "main", sub: "u-42", personRef: "ref-1" });
      // The state is spent: a replay is refused.
      expect((await send("GET", `/plugins/acme/signin/callback?state=${state}&code=c1`, { headers: { cookie } })).headers.get("location")).toBe("/?signin=failed");
    } finally { await srv.stop(); }
  });

  // #1632 slice 3 [automapal-orcie-be-4]: core's own step now answers; a plugin source needs an invite by default.
  it("core refuses a stranger as not_invited when the source keeps its default join policy", async () => {
    const { srv, send, live, calls } = await boot({
      "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
      "signin.complete": () => ({ sub: "u-42" }),
    });
    try {
      await live();
      const start = await send("GET", "/plugins/acme/signin/start?entry=main");
      const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
      const state = String(calls("signin.begin").at(-1)!.params.state);
      const r = await send("GET", `/plugins/acme/signin/callback?state=${state}`, { headers: { cookie } });
      expect(r.headers.get("location")).toBe("/?signin=not_invited");
      expect(calls("signin.linked")).toEqual([]);
    } finally { await srv.stop(); }
  });
});
