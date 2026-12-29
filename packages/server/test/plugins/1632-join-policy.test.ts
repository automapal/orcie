// #1632 slice 3 (d1632 §3, §9.3) [automapal-orcie-be-4]: core's own step after a plugin sign-in, and each source's join policy.
// A person is found only by the (source, tenant, sub) link, never by email. `invite` refuses a stranger unless they came through an
// invite link, `pending` makes an "asks to join" card, `auto` approves them as member or viewer (never owner) up to a daily cap.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { AUTO_JOINS_PER_DAY } from "../../src/domain/signin-sources.js";

let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (root) rmSync(root, { recursive: true, force: true }); root = ""; });

class FakePlugin implements PluginProcess {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  constructor(readonly spec: PluginProcessSpec, readonly handlers: Record<string, (p: Record<string, unknown>, fp: FakePlugin) => unknown>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") return;
    this.calls.push({ method: m.method, params: m.params as Record<string, unknown> });
    const h = this.handlers[m.method];
    if (!h || m.id === undefined) return;
    void Promise.resolve().then(async () => { this.reply({ jsonrpc: "2.0", id: m.id, result: await h(m.params as Record<string, unknown>, this) }); });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object) { this.reply({ jsonrpc: "2.0", id: this.next++, method, params }); }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}
const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };
type Who = { cookie: string; csrf: string };
type Id = { sub: string; tenant?: string; email?: string; name?: string };

/** `prefill` runs on the data dir before the server starts (e.g. to use up the auto-join cap). */
async function boot(prefill?: (dataDir: string) => void) {
  root = mkdtempSync(join(tmpdir(), "orcie-1632s3-"));
  const dir = join(root, "data");
  const s0 = openSqliteSigninSources(dir, "default");
  s0.setEnabled("acme--main", true, new Date());
  s0.close();
  prefill?.(dir);
  const next: { id: Id } = { id: { sub: "u-1" } };
  const procs: FakePlugin[] = [];
  const handlers = {
    initialize: (_p: unknown, fp: FakePlugin) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return {}; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => next.id,
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } },
  });
  const s = srv;
  const owner = await ownerSession(s.url, dir, true);
  const json = async (w: Who, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.cookie, "x-csrf-token": w.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  const row = async () => ((await json(owner, "GET", "/api/settings/signin")).body.sources as any[]).find((x) => x.id === "acme--main");
  for (let i = 0; i < 100 && (await row())?.state !== "ok"; i++) await new Promise((res) => setTimeout(res, 20));
  /** A whole plugin sign-in as `id`, optionally through an invite link token. Returns the landing and the session cookie, if any. */
  const signIn = async (id: Id, token?: string) => {
    next.id = id;
    const start = await get(`/plugins/acme/signin/start?entry=main${token ? `&join=${token}` : ""}`);
    if (start.status !== 302 || !(start.headers.get("location") ?? "").startsWith("https://login.acme.example")) return { location: start.headers.get("location") ?? "", sid: undefined };
    const cookie = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(procs.flatMap((p) => p.calls).filter((x) => x.method === "signin.begin").at(-1)!.params.state);
    const r = await get(`/plugins/acme/signin/callback?state=${state}&code=c1`, cookie);
    expect(r.status).toBe(302);
    const sid = r.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => /^sid=./.test(c));
    return { location: r.headers.get("location") ?? "", sid };
  };
  const people = async () => (await json(owner, "GET", "/api/people")).body.people as any[];
  const requests = async () => (await json(owner, "GET", "/api/people/requests")).body.requests as any[];
  const audit = async () => (await json(owner, "GET", "/api/audit")).body.entries as Array<{ kind: string; detail?: string }>;
  const me = async (sid: string) => (await (await fetch(`${s.url}/api/session`, { headers: { cookie: sid } })).json()) as any;
  return { s, dir, owner, json, get, row, signIn, people, requests, audit, me };
}

describe("#1632 slice 3: join policy per sign-in source", { timeout: 60_000 }, () => {
  it("GET/PUT: the row carries joinPolicy and joinRole; owner is never a join role; password stays invite-only; audited", async () => {
    const w = await boot();
    expect(await w.row()).toMatchObject({ joinPolicy: "invite", joinRole: null });
    for (const bad of [{ joinPolicy: "auto", joinRole: "owner" }, { joinPolicy: "auto" }, { joinPolicy: "pending", joinRole: "member" }, { joinPolicy: "open" }, { joinPolicy: "invite", enabled: true }, {}]) {
      expect((await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", bad)).status).toBe(400);
    }
    expect(await w.json(w.owner, "PUT", "/api/settings/signin/password", { joinPolicy: "auto", joinRole: "viewer" })).toMatchObject({ status: 409, body: { code: "join_not_supported" } });
    expect((await w.json(w.owner, "PUT", "/api/settings/signin/nope--x", { joinPolicy: "pending" })).status).toBe(404);
    expect(await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "viewer" })).toMatchObject({ status: 200, body: { id: "acme--main", joinPolicy: "auto", joinRole: "viewer", enabled: true } });
    expect(await w.row()).toMatchObject({ joinPolicy: "auto", joinRole: "viewer" });
    expect((await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "pending" })).body).toMatchObject({ joinPolicy: "pending", joinRole: null });
    const kinds = (await w.audit()).filter((e) => e.kind === "signin.join").map((e) => e.detail);
    expect(kinds).toEqual(expect.arrayContaining(["acme--main auto viewer", "acme--main pending"]));
  });

  it("invite (the default): a stranger is refused as not_invited, no person made, no session", async () => {
    const w = await boot();
    const before = (await w.people()).length;
    const r = await w.signIn({ sub: "u-1", email: "ann@acme.example" });
    expect(r).toEqual({ location: "/?signin=not_invited", sid: undefined });
    expect((await w.people()).length).toBe(before);
    expect((await w.audit()).some((e) => e.kind === "plugin.signin" && e.detail === "acme refused not_invited")).toBe(true);
  });

  it("pending: one card and a pending person; signing in again finds the same person by the link, not a second card", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "pending" });
    const r = await w.signIn({ sub: "u-1", email: "ann@acme.example", name: "Ann" });
    expect(r.location).toBe("/");
    const ann = (await w.people()).find((p) => p.email === "ann@acme.example");
    expect(ann).toMatchObject({ state: "pending", displayName: "Ann" });
    expect((await w.requests()).filter((x) => x.id === ann.id)).toHaveLength(1);
    await w.signIn({ sub: "u-1", email: "ann@acme.example" });
    expect((await w.people()).filter((p) => p.email === "ann@acme.example")).toHaveLength(1);
    expect((await w.audit()).filter((e) => e.kind === "access.requested")).toHaveLength(1);
  });

  it("auto: approved at the source's role with the people.join audit; member and viewer", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
    const a = await w.signIn({ sub: "u-1", email: "ann@acme.example" });
    expect(a.location).toBe("/");
    expect(a.sid).toBeDefined();
    const ann = (await w.people()).find((p) => p.email === "ann@acme.example");
    expect(ann).toMatchObject({ state: "approved", role: "member" });
    expect(JSON.stringify(await w.me(a.sid!))).toContain(ann.id);
    expect((await w.audit()).some((e) => e.kind === "people.join" && e.detail === `${ann.id} auto acme--main member`)).toBe(true);
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "viewer" });
    await w.signIn({ sub: "u-2", email: "bob@acme.example" });
    const bob = (await w.people()).find((p) => p.email === "bob@acme.example");
    expect(bob).toMatchObject({ state: "approved", role: "viewer" });
    expect((await w.audit()).some((e) => e.kind === "people.join" && e.detail === `${bob.id} auto acme--main viewer`)).toBe(true);
    expect((await w.requests()).length).toBe(0);
  });

  it("the link is (source, tenant, sub): a new email is the same person, another tenant is another person, an email never links", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
    await w.signIn({ sub: "u-1", tenant: "t1", email: "ann@acme.example" });
    const ann = (await w.people()).find((p) => p.email === "ann@acme.example");
    await w.signIn({ sub: "u-1", tenant: "t1", email: "ann.new@acme.example" });
    expect((await w.people()).filter((p) => p.state === "approved" && p.role !== "owner").map((p) => p.id)).toEqual([ann.id]);
    await w.signIn({ sub: "u-1", tenant: "t2", email: "ann@acme.example" });
    const mine = (await w.people()).filter((p) => p.role !== "owner");
    expect(mine).toHaveLength(2);
    // The owner's own email from a plugin is a stranger, not the owner.
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "pending" });
    const boss = await w.signIn({ sub: "boss", email: "boss@example.com" });
    expect(boss.location).toBe("/");
    expect((await w.people()).filter((p) => p.role === "owner")).toHaveLength(1);
    expect((await w.requests()).some((x) => (x.email ?? "").toLowerCase() === "boss@example.com")).toBe(true);
  });

  it("an invite link through a plugin lets a stranger in on an invite-only source; a bad link lands on /?join=link_unknown", async () => {
    const w = await boot();
    const made = await w.json(w.owner, "POST", "/api/invite-links", {});
    expect(made.status).toBe(201);
    const token = String(made.body.url).split("/join/")[1]!;
    const r = await w.signIn({ sub: "u-9", email: "cat@acme.example" }, token);
    expect(r.location).toBe("/");
    expect((await w.people()).find((p) => p.email === "cat@acme.example")).toMatchObject({ state: "approved" });
    expect((await w.audit()).some((e) => e.kind === "invite.link_used")).toBe(true);
    // Used up: the start refuses it before the provider is ever asked.
    expect((await w.signIn({ sub: "u-10", email: "dan@acme.example" }, token)).location).toBe("/?join=link_unknown");
    expect((await w.signIn({ sub: "u-10", email: "dan@acme.example" }, "x".repeat(43))).location).toBe("/?join=link_unknown");
    expect((await w.people()).some((p) => p.email === "dan@acme.example")).toBe(false);
  });

  it("auto past the daily cap acts as pending (§7.5)", async () => {
    const w = await boot((d) => {
      const s = openSqliteSigninSources(d, "default");
      for (let i = 0; i < AUTO_JOINS_PER_DAY; i++) expect(s.takeAutoJoin("acme--main", new Date(), AUTO_JOINS_PER_DAY, 86_400_000)).toBe(true);
      s.close();
    });
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
    await w.signIn({ sub: "u-1", email: "ann@acme.example" });
    expect((await w.people()).find((p) => p.email === "ann@acme.example")).toMatchObject({ state: "pending" });
    expect((await w.audit()).some((e) => e.kind === "people.join")).toBe(false);
  });

  // #7581 [automapal-orcie-be-4]: the three refusals in pluginSignedIn that no test reached before.
  it("a member who uses an invite link is refused as already_member and spends no use of it", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
    expect((await w.signIn({ sub: "u-1", email: "ann@acme.example" })).location).toBe("/");
    const made = await w.json(w.owner, "POST", "/api/invite-links", {}); // one use
    const token = String(made.body.url).split("/join/")[1]!;
    expect(await w.signIn({ sub: "u-1", email: "ann@acme.example" }, token)).toEqual({ location: "/?join=already_member", sid: undefined });
    expect((await w.audit()).some((e) => e.kind === "invite.link_refused" && e.detail === "already_member")).toBe(true);
    // The one use is still there: a stranger gets in with it.
    expect((await w.signIn({ sub: "u-5", email: "eve@acme.example" }, token)).location).toBe("/");
    expect((await w.people()).find((p) => p.email === "eve@acme.example")).toMatchObject({ state: "approved" });
  });

  it("a disabled person who signs in again is refused as disabled, no session", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "auto", joinRole: "member" });
    expect((await w.signIn({ sub: "u-1", email: "ann@acme.example" })).location).toBe("/");
    const ann = (await w.people()).find((p) => p.email === "ann@acme.example");
    expect((await w.json(w.owner, "PATCH", `/api/people/${ann.id}`, { state: "disabled" })).status).toBe(200);
    expect(await w.signIn({ sub: "u-1", email: "ann@acme.example" })).toEqual({ location: "/?signin=disabled", sid: undefined });
    expect((await w.people()).filter((p) => p.email === "ann@acme.example")).toHaveLength(1);
  });

  it("an invite link that asks, past the hourly signup limit: rate_limited, and the use is given back", async () => {
    const w = await boot();
    await w.json(w.owner, "PUT", "/api/settings/signin/acme--main", { joinPolicy: "pending" });
    for (let i = 0; i < 5; i++) expect((await w.signIn({ sub: `s-${i}`, email: `s${i}@acme.example` })).location).toBe("/"); // SIGNUPS_PER_HOUR from this address
    const made = await w.json(w.owner, "POST", "/api/invite-links", { uses: 2 }); // more than one use and not letInWithoutAsking: the person asks
    expect(made.status).toBe(201);
    const token = String(made.body.url).split("/join/")[1]!;
    expect(await w.signIn({ sub: "u-9", email: "cat@acme.example" }, token)).toEqual({ location: "/?signin=rate_limited", sid: undefined });
    expect((await w.people()).some((p) => p.email === "cat@acme.example")).toBe(false);
    expect(((await w.json(w.owner, "GET", "/api/invite-links")).body.links as any[]).find((l) => l.id === made.body.id)).toMatchObject({ uses: 2, used: 0 });
  });

  it("an invite link that asks while the request list is full: requests_full, and the use is given back [automapal-orcie-be-4]", async () => {
    const w = await boot((dir) => {
      const p0 = openSqlitePeople(dir, "default", new Date());
      for (let i = 0; i < 20; i++) p0.markRequested(p0.create({ displayName: `w${i}`, email: `w${i}@example.com`, googleSub: null }, new Date()).id, new Date()); // REQUEST_CAP waiting
      p0.close();
    });
    expect(await w.requests()).toHaveLength(20);
    const made = await w.json(w.owner, "POST", "/api/invite-links", { uses: 2 }); // more than one use and not letInWithoutAsking: the person asks
    expect(made.status).toBe(201);
    const token = String(made.body.url).split("/join/")[1]!;
    expect(await w.signIn({ sub: "u-9", email: "cat@acme.example" }, token)).toEqual({ location: "/?signin=requests_full", sid: undefined });
    expect((await w.people()).some((p) => p.email === "cat@acme.example")).toBe(false);
    expect((await w.audit()).some((e) => e.kind === "access.requests_full")).toBe(true);
    expect(((await w.json(w.owner, "GET", "/api/invite-links")).body.links as any[]).find((l) => l.id === made.body.id)).toMatchObject({ uses: 2, used: 0 });
  });

  it("core sign-in code names no vendor", () => {
    const src = join(__dirname, "../../src");
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/signin|plugin-routes/.test(f)) files.push(p); } };
    walk(src);
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toMatch(/\b(okta|auth0|entra|azure ?ad|keycloak|authentik|onelogin|ping ?identity|jumpcloud)\b/i);
  });
});
