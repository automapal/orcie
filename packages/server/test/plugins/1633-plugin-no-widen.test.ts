// #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §3, §5): a plugin can't widen what anyone may do. No plugin route or host
// call reaches /api/roles or the role_perms_off table, and a sign-in reply that hands out a role or permission keys is refused,
// so core alone picks the role (member or viewer). A fake process stands in for the container, as in 1440-plugin-routes-mount.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { M1_ROUTES, type PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { PLUGIN_ROUTES, type SignedIn } from "../../src/adapters/plugin-routes.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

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
  ports: { signin: [{ id: "main", label: "Acme" }], hooks: [{ path: "inbound" }] },
  net: ["login.acme.example"], secrets: [], people: ["link"],
};
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

/** Host methods a plugin might try for roles or keys. None exists. */
const ROLE_CALLS = ["roles.get", "roles.list", "roles.set", "perms.get", "perms.set", "people.setRole", "people.setAccess", "role_perms_off"];

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type S = { cookie: string; csrf: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function owner(): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string };
  return { cookie, csrf: me.csrfToken };
}
const get = async (s: S, path: string) => (await fetch(`${srv!.url}${path}`, { headers: { cookie: s.cookie, "x-csrf-token": s.csrf } })).json();

/** One plugin that, before `ready`, tries every role call and a `roles` port, then registers `signin main` and `hooks inbound`. */
async function boot(handlers: Record<string, Handler>, signedIn: SignedIn) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1633p-"));
  const tried: Record<string, unknown> = {};
  const procs: FakePlugin[] = [];
  const all: Record<string, Handler> = {
    initialize: (_p, fp) => {
      void (async () => {
        for (const m of ROLE_CALLS) tried[m] = await fp.call(m, { role: "member", perms: ["settings.billing"], personRef: "x" });
        tried["register roles"] = await fp.call("register", { port: "roles", id: "main" });
        await fp.call("register", { port: "signin", id: "main", label: "Acme" });
        await fp.call("register", { port: "hooks", path: "inbound" });
        await fp.call("ready", {});
        for (const m of ROLE_CALLS) tried[`${m} after ready`] = await fp.call(m, { role: "viewer", perms: ["audit.view"] });
      })();
      return {};
    },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    ...handlers,
  };
  // #1632 slice 2: a plugin source starts off, so turn acme--main on as the owner's switch would. [automapal-orcie-be-4]
  const sources = openSqliteSigninSources(dir, "default");
  try { sources.setEnabled("acme--main", true, new Date()); } finally { sources.close(); }
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true,
    plugins: { installed: [installed], processes: (spec) => { const p = new FakePlugin(spec, all); procs.push(p); return p; }, signedIn } });
  const send = (method: string, path: string, init: RequestInit = {}) => fetch(`${srv!.url}${path}`, { method, redirect: "manual", ...init });
  for (let i = 0; i < 100 && (await send("POST", "/plugins/acme/hook/inbound", { body: "" })).status === 404; i++) await new Promise((r) => setTimeout(r, 20));
  for (let i = 0; i < 100 && Object.keys(tried).length < ROLE_CALLS.length * 2 + 1; i++) await new Promise((r) => setTimeout(r, 10));
  /** One whole sign-in through the plugin; answers where the browser was sent. */
  const signIn = async () => {
    const start = await send("GET", "/plugins/acme/signin/start?entry=main");
    const cookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
    const state = String(procs.flatMap((p) => p.calls.filter((c) => c.method === "signin.begin")).at(-1)!.params.state);
    return (await send("GET", `/plugins/acme/signin/callback?state=${state}&code=c1`, { headers: { cookie } })).headers.get("location");
  };
  return { send, tried, signIn, calls: (m: string) => procs.flatMap((p) => p.calls.filter((c) => c.method === m)) };
}

const codeOf = (reply: unknown) => (reply as { error?: { data?: { code?: string } } }).error?.data?.code;

describe("#1633 a plugin can't widen permissions", () => {
  it("no plugin route or host call reaches /api/roles or role_perms_off", async () => {
    // Every route a plugin is mounted on lives under /plugins/:id/; the role routes are the owner's, in the core table.
    for (const r of PLUGIN_ROUTES) expect(r.pattern.startsWith("/plugins/:id/")).toBe(true);
    const roleRoutes = M1_ROUTES.filter((r) => r.pattern.startsWith("/api/roles"));
    expect(roleRoutes.map((r) => `${r.method} ${r.pattern}`).sort()).toEqual(["DELETE /api/roles/:role", "GET /api/roles", "POST /api/roles", "PUT /api/roles/:role"]); // #1672 slice 4 [automapal-orcie-be-3]: plus create and delete, still owner-only
    for (const r of roleRoutes) expect(r.access).toBe("owner");

    const { send, tried, calls } = await boot({ "hook.request": () => ({ status: 200 }) }, async () => ({ ok: false, code: "not_available" }));
    const o = await owner();
    const before = await get(o, "/api/roles");

    // The host knows no role call, before or after ready, and has no `roles` port.
    for (const m of ROLE_CALLS) {
      expect(codeOf(tried[m]), m).toBe("unknown_method");
      expect(codeOf(tried[`${m} after ready`]), m).toBe("unknown_method");
    }
    expect(codeOf(tried["register roles"])).toBe("bad_port");

    // A hook path can't climb out of /plugins/acme/hook/ to the role routes, however it is encoded.
    for (const path of ["..%2F..%2F..%2Fapi%2Froles%2Fmember", "%2e%2e%2f%2e%2e%2f%2e%2e%2fapi%2froles%2fmember", "..%5C..%5C..%5Capi%5Croles"]) {
      const r = await send("POST", `/plugins/acme/hook/${path}`, { body: JSON.stringify({ perms: ["settings.billing"] }), headers: { "content-type": "application/json" } });
      expect([400, 404], path).toContain(r.status);
    }
    expect(calls("hook.request").filter((c) => c.params.path !== "inbound")).toEqual([]);

    // The role table is as it was, and nothing was written to role_perms_off.
    expect(await get(o, "/api/roles")).toEqual(before);
    await srv!.stop(); srv = undefined;
    const db = new DatabaseSync(join(dir, "orcie.db"));
    try { expect(db.prepare("SELECT COUNT(*) AS n FROM role_perms_off").get()).toEqual({ n: 0 }); } finally { db.close(); }
  });

  it("a sign-in reply that names a role or permission keys is refused before core sees it", async () => {
    let reply: unknown = {};
    const seen: unknown[] = [];
    const { signIn } = await boot({ "signin.complete": () => reply },
      async (a) => { seen.push(a.identity); return { ok: false, code: "not_available" }; });
    const claims: unknown[] = [
      { sub: "u-1", role: "owner" }, { sub: "u-1", role: "admin" }, { sub: "u-1", roles: ["owner"] },
      { sub: "u-1", perms: ["settings.billing", "people.manage"] }, { sub: "u-1", permissions: ["audit.view"] },
      // Not even member or viewer: core picks the role (join_role, group map), never the plugin.
      { sub: "u-1", role: "member" }, { sub: "u-1", role: "viewer" },
    ];
    for (const c of claims) {
      reply = c;
      expect(await signIn(), JSON.stringify(c)).toBe("/?signin=failed");
    }
    expect(seen).toEqual([]);
    const o = await owner();
    const audit = JSON.stringify(await get(o, "/api/audit?limit=200"));
    expect(audit.split("acme refused bad_identity").length - 1).toBe(claims.length);

    // The same reply without the claim reaches core, as the identity alone.
    reply = { sub: "u-1", email: "ann@acme.example" };
    expect(await signIn()).toBe("/?signin=failed"); // the test's core answers not_available
    expect(seen).toEqual([{ sub: "u-1", email: "ann@acme.example" }]);
  });
});
