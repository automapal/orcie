// #1632 slice 2 (d1632-signin-plugins.md §1, §9) [automapal-orcie-be-4]: the sign-in source registry, the signin_sources table,
// /api/auth/methods.sources and the owner's on/off switch for each source. An off source can't start or finish a sign-in; a plugin
// source starts off; one its plugin can't serve is `unavailable` and its start answers 503 without calling the plugin; the last enabled
// source that reaches the owner can't be turned off.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { createSigninSources, type SigninSourceKind, type SigninSourceStore } from "../../src/domain/signin-sources.js";
import type { PluginSigninSource, InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let root = "", dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [root, dir]) if (d) rmSync(d, { recursive: true, force: true }); root = dir = ""; });

const NOW = new Date("2026-12-28T00:00:00Z");
const memStore = (): SigninSourceStore & { rows: Map<string, boolean> } => {
  const rows = new Map<string, boolean>();
  return { rows, enabled: (id) => rows.get(id), setEnabled: (id, on) => { rows.set(id, on); }, groupRoles: () => [], setGroupRoles: () => {},
    join: () => undefined, setJoin: () => {}, takeAutoJoin: () => true, signinGroups: () => [], setSigninGroups: () => {}, dropPersonGroups: () => {}, dropPluginGroups: () => {} };
};

describe("#1632 signin_sources table", () => {
  it("has no row until the owner sets one, keeps the switch across a restart, and keeps workspaces apart", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1632s-"));
    let s = openSqliteSigninSources(dir, "default");
    expect(s.enabled("google")).toBeUndefined();
    s.setEnabled("google", false, NOW);
    s.setEnabled("acme--main", true, NOW);
    s.setEnabled("acme--main", false, NOW); // an upsert, not a second row
    s.close();
    s = openSqliteSigninSources(dir, "default");
    expect([s.enabled("google"), s.enabled("acme--main"), s.enabled("password")]).toEqual([false, false, undefined]);
    s.close();
    const other = openSqliteSigninSources(dir, "other");
    expect(other.enabled("google")).toBeUndefined();
    other.close();
  });
});

describe("#1632 sign-in source registry", () => {
  const plugin = (pluginId: string, signinId: string, state: "ok" | "unavailable" = "ok"): PluginSigninSource => ({ pluginId, signinId, label: `${pluginId} ${signinId}`, state });
  const reg = (o: { google?: boolean; plugins?: PluginSigninSource[]; reaches?: string[] } = {}) => {
    const store = memStore();
    const reaches = new Set(o.reaches ?? []);
    return { store, r: createSigninSources({ store, googleConfigured: () => o.google ?? true, plugins: () => o.plugins ?? [], ownerReaches: (id: string, _k: SigninSourceKind) => reaches.has(id) }) };
  };

  it("lists google (only when set up), password and each plugin entry once; built-ins default on, a plugin source off", () => {
    const { r } = reg({ plugins: [plugin("acme", "main"), plugin("acme", "main"), plugin("acme", "sso", "unavailable")] });
    expect(r.list().map(({ id, kind, enabled, state }) => [id, kind, enabled, state])).toEqual([
      ["google", "google", true, "ok"], ["password", "password", true, "ok"], ["acme--main", "plugin", false, "ok"], ["acme--sso", "plugin", false, "unavailable"],
    ]);
    expect(r.get("acme--sso")).toMatchObject({ pluginId: "acme", signinId: "sso", label: "acme sso" });
    expect(reg({ google: false }).r.list().map((x) => x.id)).toEqual(["password"]);
    // LAN and local sign-in are never sources.
    expect(r.get("lan")).toBeUndefined();
    expect(r.get("local")).toBeUndefined();
    expect([r.enabled("google"), r.enabled("password"), r.enabled("acme--main"), r.enabled("nope")]).toEqual([true, true, false, false]);
  });

  it("stores the switch; an unknown id is not_found and stores nothing", () => {
    const { r, store } = reg({ plugins: [plugin("acme", "main")] });
    expect(r.set("acme--main", true, NOW)).toMatchObject({ ok: true, row: { id: "acme--main", enabled: true } });
    expect(r.enabled("acme--main")).toBe(true);
    expect(r.set("lan", false, NOW)).toEqual({ ok: false, code: "not_found" });
    expect(r.set("other--main", true, NOW)).toEqual({ ok: false, code: "not_found" });
    expect([...store.rows.keys()]).toEqual(["acme--main"]);
  });

  it("refuses to turn off the last enabled source that reaches the owner; an unavailable or off source is no way in", () => {
    const { r, store } = reg({ plugins: [plugin("acme", "main", "unavailable")], reaches: ["password", "acme--main"] });
    // Google doesn't reach the owner: it can go. Password is then their only way in.
    expect(r.set("google", false, NOW).ok).toBe(true);
    expect(r.set("password", false, NOW)).toEqual({ ok: false, code: "last_owner_source" });
    // The owner's plugin link is on but its plugin is down: still no way in.
    expect(r.set("acme--main", true, NOW).ok).toBe(true);
    expect(r.set("password", false, NOW)).toEqual({ ok: false, code: "last_owner_source" });
    expect(store.rows.get("password")).toBeUndefined();
    // With Google reaching the owner and on again, password can go; then Google is the last.
    const two = reg({ reaches: ["google", "password"] });
    expect(two.r.set("password", false, NOW).ok).toBe(true);
    expect(two.r.set("google", false, NOW)).toEqual({ ok: false, code: "last_owner_source" });
    // Switching an off source off again, or a source on, is always allowed.
    expect(two.r.set("password", false, NOW).ok).toBe(true);
    expect(two.r.set("password", true, NOW).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The server: the switch, the routes it gates, and what /api/auth/methods offers.

type Handler = (params: Record<string, unknown>, fp: FakePlugin) => unknown;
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
    void Promise.resolve().then(async () => { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); });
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
const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

type Who = { cookie: string; csrf: string };
const PW = "correct horse battery staple";
const JSONH = { "content-type": "application/json" };

/** A server with Google set up (testLogin's fake issuer) and, if asked, the acme plugin; `ready: false` keeps the plugin from ever saying ready. */
async function boot(o: { plugin?: boolean; ready?: boolean } = {}) {
  // The server key must sit outside the data folder: both live under one temp root that afterEach removes.
  root = mkdtempSync(join(tmpdir(), "orcie-1632s-"));
  dir = join(root, "data");
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  const procs: FakePlugin[] = [];
  const handlers: Record<string, Handler> = {
    initialize: (_p, fp) => {
      void (async () => { await fp.call("register", { port: "signin", id: "main", label: "Acme" }); if (o.ready !== false) await fp.call("ready", {}); })();
      return {};
    },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => ({ sub: "u-42", email: "ann@acme.example" }),
    "signin.linked": () => ({ ok: true }),
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    ...(o.plugin ? { plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; }, signedIn: async () => ({ ok: true, personRef: "ref-1" }) } } : {}),
  });
  const s = srv;
  const owner = await ownerSession(s.url, dir, true);
  const h = (w: Who) => ({ ...JSONH, cookie: w.cookie, "x-csrf-token": w.csrf });
  const api = (w: Who, method: string, path: string, body?: unknown) => fetch(`${s.url}${path}`, { method, headers: h(w), ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
  const put = (id: string, body: unknown, w: Who = owner) => api(w, "PUT", `/api/settings/signin/${id}`, body);
  const settings = async () => ((await (await api(owner, "GET", "/api/settings/signin")).json()) as { sources: any[] }).sources;
  const methods = async () => (await (await fetch(`${s.url}/api/auth/methods`)).json()) as { google: boolean; sources?: any[] };
  const audit = async () => ((await (await api(owner, "GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries;
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  /** Starts a Google sign-in from this machine; `finish` brings back a code for `sub`. */
  const googleStart = async () => {
    const st = await get("/api/auth/google/start");
    const loc = st.headers.get("location") ?? "";
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = /[?&]signin=/.test(loc) ? "" : new URL(loc, s.url).searchParams.get("state") ?? "";
    const finish = async (sub: string, email: string) => {
      // testLogin's stand-in for the user at Google hands back the callback path.
      const a = await fetch(`${s.url}/api/test/google/authorize?${new URLSearchParams({ state, sub, email })}`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } });
      expect(a.status).toBe(200);
      return get(((await a.json()) as { callback: string }).callback, pre);
    };
    return { st, loc, state, finish };
  };
  const setOwnerPassword = async () => expect((await api(owner, "PUT", "/api/owner/password", { email: "boss@example.com", password: PW })).status).toBe(204);
  /** The owner's first Google sign-in binds their Google account (ownerEmail), so Google reaches them. */
  const bindOwnerGoogle = async () => {
    expect(sidOf(await (await googleStart()).finish("sub-boss", "boss@example.com"))).toBeDefined();
    expect((await settings()).find((x) => x.id === "google")?.reachesOwner).toBe(true);
  };
  const calls = (m: string) => procs.flatMap((p) => p.calls.filter((x) => x.method === m));
  const pluginState = async (want: string) => { for (let i = 0; i < 100; i++) { const r = (await settings()).find((x) => x.id === "acme--main"); if (r?.state === want) return r; await new Promise((res) => setTimeout(res, 20)); } throw new Error(`acme--main never ${want}`); };
  return { s, owner, api, put, settings, methods, audit, get, googleStart, setOwnerPassword, bindOwnerGoogle, calls, pluginState };
}
const sidOf = (r: Response) => r.headers.getSetCookie().find((c) => /^(__Host-)?sid=/.test(c));

describe("#1632 sign-in sources on the server", { timeout: 60_000 }, () => {
  it("GET /api/settings/signin lists google and password on; methods.sources offers the enabled ones", async () => {
    const w = await boot();
    expect((await w.settings()).map(({ id, kind, label, enabled, state }) => ({ id, kind, label, enabled, state }))).toEqual([
      { id: "google", kind: "google", label: "Google", enabled: true, state: "ok" },
      { id: "password", kind: "password", label: "Password", enabled: true, state: "ok" },
    ]);
    const m = await w.methods();
    expect(m.google).toBe(true);
    expect(m.sources).toEqual([{ id: "google", kind: "google", label: "Google", state: "ok" }, { id: "password", kind: "password", label: "Password", state: "ok" }]);
  });

  it("PUT needs a passed second step and a body of exactly {enabled: boolean}; an unknown id is 404; a change is audited", async () => {
    const w = await boot();
    const noTwo = await ownerSession(w.s.url, dir, false);
    const r0 = await w.put("google", { enabled: false }, noTwo);
    // The server's two-step gate answers before the route does.
    expect([r0.status, await r0.json()]).toEqual([403, { error: "2fa_required" }]);
    for (const bad of [{}, { enabled: "no" }, { enabled: false, extra: 1 }, [], "nope"]) expect((await w.put("google", bad)).status).toBe(400);
    for (const id of ["lan", "local", "acme--main"]) {
      const r = await w.put(id, { enabled: true });
      expect([r.status, ((await r.json()) as any).code]).toEqual([404, "not_found"]);
    }
    expect((await w.settings()).every((x) => x.enabled)).toBe(true);
    await w.setOwnerPassword();
    const ok = await w.put("google", { enabled: false });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ id: "google", kind: "google", enabled: false });
    expect((await w.audit()).some((e) => e.kind === "signin.source" && e.detail === "google off")).toBe(true);
    // Without a session the route is not reached at all.
    expect((await fetch(`${w.s.url}/api/settings/signin/google`, { method: "PUT", headers: JSONH, body: JSON.stringify({ enabled: true }) })).status).toBe(401);
  });

  it("an off Google source is not offered, starts no sign-in and doesn't finish one started before it went off", async () => {
    const w = await boot();
    await w.setOwnerPassword();
    const before = await w.googleStart();
    expect(before.state).not.toBe("");
    expect((await w.put("google", { enabled: false })).status).toBe(200);
    const m = await w.methods();
    expect(m.google).toBe(false);
    expect(m.sources?.map((x) => x.id)).toEqual(["password"]);
    const off = await w.googleStart();
    expect([off.st.status, off.loc]).toEqual([302, "/?signin=failed"]);
    const late = await before.finish("9009", "ann@example.com");
    expect(late.headers.get("location")).toMatch(/signin=failed/);
    expect(sidOf(late)).toBeUndefined();
    expect((await w.audit()).some((e) => e.kind === "google.signin_refused" && e.detail === "source_off")).toBe(true);
    // On again: the same start works.
    expect((await w.put("google", { enabled: true })).status).toBe(200);
    expect((await w.googleStart()).state).not.toBe("");
  });

  it("an off password source refuses a password sign-in and a join with a password; on again, the password works", async () => {
    const w = await boot();
    await w.setOwnerPassword();
    await w.bindOwnerGoogle();
    const link = (await (await w.api(w.owner, "POST", "/api/invite-links", { letInWithoutAsking: true })).json()) as { url: string };
    const t = link.url.split("/join/")[1]!;
    const signIn = () => fetch(`${w.s.url}/api/auth/password`, { method: "POST", headers: JSONH, body: JSON.stringify({ email: "boss@example.com", password: PW }) });
    expect((await w.put("password", { enabled: false })).status).toBe(200);
    const r = await signIn();
    expect([r.status, ((await r.json()) as any).code, sidOf(r)]).toEqual([403, "source_off", undefined]);
    const j = await fetch(`${w.s.url}/api/join/${t}/password`, { method: "POST", headers: JSONH, body: JSON.stringify({ email: "ann@example.com", password: PW }) });
    expect([j.status, ((await j.json()) as any).code]).toEqual([403, "source_off"]);
    expect((await w.methods()).sources?.map((x) => x.id)).toEqual(["google"]);
    // The owner's session made before stays.
    expect((await w.api(w.owner, "GET", "/api/settings/signin")).status).toBe(200);
    expect((await w.put("password", { enabled: true })).status).toBe(200);
    expect((await signIn()).status).toBe(200);
  });

  it("the last enabled source that reaches the owner stays on: 409 last_owner_source", async () => {
    const w = await boot();
    await w.setOwnerPassword();
    expect((await w.settings()).find((x) => x.id === "password")?.reachesOwner).toBe(true);
    expect((await w.put("google", { enabled: false })).status).toBe(200);
    const r = await w.put("password", { enabled: false });
    expect([r.status, ((await r.json()) as any).code]).toEqual([409, "last_owner_source"]);
    expect((await w.settings()).find((x) => x.id === "password")?.enabled).toBe(true);
  });

  it("a plugin source starts off: not offered, its start refused with no call to the plugin; the owner turns it on", async () => {
    const w = await boot({ plugin: true });
    expect(await w.pluginState("ok")).toMatchObject({ id: "acme--main", kind: "plugin", label: "Acme", enabled: false });
    expect((await w.methods()).sources?.map((x) => x.id)).toEqual(["google", "password"]);
    const off = await w.get("/plugins/acme/signin/start?entry=main");
    expect([off.status, off.headers.get("location")]).toEqual([302, "/?signin=failed"]);
    expect(w.calls("signin.begin")).toEqual([]);
    expect((await w.audit()).some((e) => e.kind === "plugin.signin" && e.detail === "acme refused source_off")).toBe(true);
    expect((await w.put("acme--main", { enabled: true })).status).toBe(200);
    expect((await w.methods()).sources).toContainEqual({ id: "acme--main", kind: "plugin", label: "Acme", state: "ok" });
    const on = await w.get("/plugins/acme/signin/start?entry=main");
    expect(on.headers.get("location")).toBe("https://login.acme.example/auth");
    expect(w.calls("signin.begin")).toHaveLength(1);
  });

  it("a plugin source turned off after the start doesn't finish: the plugin is never asked to complete it", async () => {
    const w = await boot({ plugin: true });
    await w.pluginState("ok");
    expect((await w.put("acme--main", { enabled: true })).status).toBe(200);
    const start = await w.get("/plugins/acme/signin/start?entry=main");
    const cookie = (start.headers.getSetCookie().find((c) => c.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(w.calls("signin.begin").at(-1)!.params.state);
    expect((await w.put("acme--main", { enabled: false })).status).toBe(200);
    const r = await w.get(`/plugins/acme/signin/callback?state=${state}&code=c1`, cookie);
    expect(r.headers.get("location")).toBe("/?signin=failed");
    expect(w.calls("signin.complete")).toEqual([]);
    expect((await w.audit()).some((e) => e.kind === "plugin.signin" && e.detail === "acme refused source_off")).toBe(true);
  });

  it("a plugin that can't serve its source is unavailable: on or not, its start answers 503 without calling it", async () => {
    const w = await boot({ plugin: true, ready: false });
    expect(await w.pluginState("unavailable")).toMatchObject({ enabled: false });
    expect((await w.put("acme--main", { enabled: true })).status).toBe(200);
    expect((await w.methods()).sources).toContainEqual({ id: "acme--main", kind: "plugin", label: "Acme", state: "unavailable" });
    const r = await w.get("/plugins/acme/signin/start?entry=main");
    expect([r.status, await r.json()]).toEqual([503, { error: "unavailable", code: "unavailable" }]);
    expect(w.calls("signin.begin")).toEqual([]);
    // An entry the plugin was never granted is still unknown.
    expect((await w.get("/plugins/acme/signin/start?entry=other")).status).toBe(404);
  });
});
