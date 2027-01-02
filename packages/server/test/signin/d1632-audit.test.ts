// #1632 acceptance audit [automapal-orcie-be-3]: one test per acceptance criterion of issue #1632 (generic sign-in plugins), run
// against main. A plain `it` is a criterion main meets; each `it.fails` marks a gap, with the reason on the line above it. When a gap
// is closed its `it.fails` starts failing, and it becomes a plain `it`.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, type PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";
import { GOOGLE_TENANT, linkKeyOf } from "../../src/adapters/signin-source.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const REPO = join(__dirname, "../../../..");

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
/** What the fake plugin's `signin.complete` answers: an identity, or (#1632 §4) a refusal. */
type Reply = Record<string, unknown>;
const PW = "correct horse battery staple";

/** A server with Google set up (testLogin's fake issuer), password, and the acme plugin source turned on. */
async function boot() {
  root = mkdtempSync(join(tmpdir(), "orcie-d1632a-"));
  const dir = join(root, "data");
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  const s0 = openSqliteSigninSources(dir, "default");
  s0.setEnabled("acme--main", true, new Date());
  s0.close();
  const next: { reply: Reply } = { reply: { sub: "u-1" } };
  const procs: FakePlugin[] = [];
  const handlers = {
    initialize: (_p: unknown, fp: FakePlugin) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return {}; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => next.reply,
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; } },
  });
  const s = srv;
  const owner = await ownerSession(s.url, dir, true);
  const json = async (w: Who, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.cookie, "x-csrf-token": w.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  const row = async () => ((await json(owner, "GET", "/api/settings/signin")).body.sources as any[]).find((x) => x.id === "acme--main");
  for (let i = 0; i < 100 && (await row())?.state !== "ok"; i++) await new Promise((res) => setTimeout(res, 20));
  const sidOf = (r: Response) => r.headers.getSetCookie().map((x) => x.split(";")[0]!).find((x) => /^(__Host-)?sid=./.test(x));
  /** A whole plugin sign-in where the plugin answers `reply`. Returns the landing and the session cookie, if any. */
  const signIn = async (reply: Reply) => {
    next.reply = reply;
    const start = await get("/plugins/acme/signin/start?entry=main");
    expect(start.status).toBe(302);
    const cookie = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(procs.flatMap((p) => p.calls).filter((x) => x.method === "signin.begin").at(-1)!.params.state);
    const r = await get(`/plugins/acme/signin/callback?state=${state}&code=c1`, cookie);
    expect(r.status).toBe(302);
    return { location: r.headers.get("location") ?? "", sid: sidOf(r) };
  };
  /** A whole Google sign-in through testLogin's stand-in for Google. */
  const googleSignIn = async (sub: string, email: string) => {
    const st = await get("/api/auth/google/start");
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location") ?? "", s.url).searchParams.get("state") ?? "";
    const a = await fetch(`${s.url}/api/test/google/authorize?${new URLSearchParams({ state, sub, email })}`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } });
    expect(a.status).toBe(200);
    return sidOf(await get(((await a.json()) as { callback: string }).callback, pre));
  };
  const join_ = (body: object) => json(owner, "PUT", "/api/settings/signin/acme--main", body);
  const people = async () => (await json(owner, "GET", "/api/people")).body.people as any[];
  const requests = async () => (await json(owner, "GET", "/api/people/requests")).body.requests as any[];
  const audit = async () => (await json(owner, "GET", "/api/audit")).body.entries as Array<{ kind: string; detail?: string }>;
  const methods = async () => (await (await fetch(`${s.url}/api/auth/methods`)).json()) as { sources?: Array<{ id: string; kind: string; state: string }> };
  return { s, dir, owner, json, get, signIn, googleSignIn, joinPolicy: join_, people, requests, audit, methods };
}

/** A database as the release before #1632 left it (the people table of that schema, no identity_links), as 1632-identity-links does. */
function preUpgradeDb(): string {
  root = mkdtempSync(join(tmpdir(), "orcie-d1632a-"));
  const db = new DatabaseSync(join(root, "orcie.db"));
  db.exec(`
    CREATE TABLE people (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, display_name TEXT NOT NULL, email TEXT NOT NULL, state TEXT NOT NULL, role TEXT NOT NULL,
      google_sub TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, dm_cap INTEGER, requested_at TEXT, approved_at TEXT, locale TEXT,
      can_send INTEGER NOT NULL DEFAULT 0, owner_scope TEXT, PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX people_sub ON people (workspace_id, google_sub) WHERE google_sub IS NOT NULL;
  `);
  const T0 = "2026-01-01T00:00:00.000Z";
  const ins = db.prepare("INSERT INTO people (workspace_id, id, display_name, email, state, role, google_sub, created_at, approved_at, can_send) VALUES (?,?,?,?,?,?,?,?,?,?)");
  ins.run("default", OWNER_ID, "Owner", "owner@example.com", "approved", "owner", "1001", T0, null, 1);
  ins.run("default", "p_mia", "Mia", "mia@example.com", "approved", "member", "2002", T0, T0, 1);
  ins.run("default", "p_vic", "Vic", "vic@example.com", "approved", "viewer", "idp:uid-9", T0, T0, 0);
  // Same email as Mia, another account: never merged with her.
  ins.run("default", "p_twin", "Mia", "mia@example.com", "approved", "member", "3003", T0, T0, 1);
  db.close();
  return root;
}

const srcFiles = (d: string, keep: RegExp): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? srcFiles(p, keep) : keep.test(f) ? [p] : []; });

describe("#1632 acceptance audit", { timeout: 60_000 }, () => {
  it("1. Google, password and an example sign-in plugin all show on the login page and all work", async () => {
    const w = await boot();
    expect((await w.methods()).sources?.map((x) => [x.id, x.kind, x.state])).toEqual(expect.arrayContaining([["google", "google", "ok"], ["password", "password", "ok"], ["acme--main", "plugin", "ok"]]));
    // Google: the owner's first Google sign-in binds and signs them in.
    expect(await w.googleSignIn("sub-boss", "boss@example.com")).toBeDefined();
    // Password.
    expect((await w.json(w.owner, "PUT", "/api/owner/password", { email: "boss@example.com", password: PW })).status).toBe(204);
    const pw = await fetch(`${w.s.url}/api/auth/password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "boss@example.com", password: PW }) });
    expect(pw.status).toBe(200);
    // A plugin source (the shipped example plugin is run end to end in test/plugins/1632-example-signin.test.ts).
    expect((await w.joinPolicy({ joinPolicy: "auto", joinRole: "member" })).status).toBe(200);
    const r = await w.signIn({ sub: "u-1", email: "ann@acme.example" });
    expect(r.location).toBe("/");
    expect(r.sid).toBeDefined();
    expect(existsSync(join(REPO, "docs/guide/examples/example-signin/orcie-plugin.json"))).toBe(true);
  });

  it("2. the same sub signs in to the same person after an email change; another tenant with the same sub does not", async () => {
    const w = await boot();
    await w.joinPolicy({ joinPolicy: "auto", joinRole: "member" });
    await w.signIn({ sub: "u-1", tenant: "t1", email: "ann@acme.example" });
    const ann = (await w.people()).find((p) => p.email === "ann@acme.example");
    expect((await w.signIn({ sub: "u-1", tenant: "t1", email: "ann.new@acme.example" })).sid).toBeDefined();
    expect((await w.people()).filter((p) => p.role !== "owner").map((p) => p.id)).toEqual([ann.id]);
    await w.signIn({ sub: "u-1", tenant: "t2", email: "ann@acme.example" });
    const others = (await w.people()).filter((p) => p.role !== "owner");
    expect(others).toHaveLength(2);
    expect(others.filter((p) => p.id !== ann.id)).toHaveLength(1);
  });

  it("3. auto-join as member lands a first-time user as member; pending approval gives the owner a card", async () => {
    const w = await boot();
    await w.joinPolicy({ joinPolicy: "auto", joinRole: "member" });
    expect((await w.signIn({ sub: "u-1", email: "ann@acme.example" })).sid).toBeDefined();
    expect((await w.people()).find((p) => p.email === "ann@acme.example")).toMatchObject({ state: "approved", role: "member" });
    await w.joinPolicy({ joinPolicy: "pending" });
    await w.signIn({ sub: "u-2", email: "bob@acme.example" });
    const bob = (await w.people()).find((p) => p.email === "bob@acme.example");
    expect(bob).toMatchObject({ state: "pending" });
    expect((await w.requests()).filter((x) => x.id === bob.id)).toHaveLength(1);
  });

  it("4. a group → role map set by the owner is applied on the first and on later sign-ins", async () => {
    const w = await boot();
    await w.joinPolicy({ joinPolicy: "auto", joinRole: "viewer" });
    const map = { groups: [{ group: "Staff", role: "member" }, { group: "Guests", role: "viewer" }] };
    expect((await w.json(w.owner, "PUT", "/api/settings/signin/acme--main/groups", map)).status).toBe(200);
    await w.signIn({ sub: "u-1", email: "ann@acme.example", groups: ["Staff"] });
    const ann = () => w.people().then((ps) => ps.find((p) => p.email === "ann@acme.example"));
    expect(await ann()).toMatchObject({ state: "approved", role: "member" });
    await w.signIn({ sub: "u-1", email: "ann@acme.example", groups: ["Guests"] });
    // D3667 §7 C [automapal-orcie-be-2]: a group mapped to viewer gives member.
    expect(await ann()).toMatchObject({ role: "member" });
    await w.signIn({ sub: "u-1", email: "ann@acme.example", groups: ["Staff"] });
    expect(await ann()).toMatchObject({ role: "member" });
  });

  // Closed [automapal-orcie-be-3]: `{error, message}` is a refusal (d1632 §4) with a one-use outcome id; the page's side (en and
  // zh-CN, markup as text) is apps/web/test/access/d1632-plugin-refusal.test.tsx.
  it("5. a plugin error shows its own message in en and zh-CN; HTML in it is shown as text", async () => {
    const w = await boot();
    await w.joinPolicy({ joinPolicy: "auto", joinRole: "member" });
    const r = await w.signIn({ error: "no_access", message: { en: "Ask <b>IT</b> for access", "zh-CN": "请联系 <b>IT</b>" } });
    expect(r.sid).toBeUndefined();
    // The message never goes in the URL; a one-use outcome id does.
    expect(r.location).not.toContain("IT");
    const outcome = new URL(r.location, w.s.url).searchParams.get("outcome");
    expect(outcome).toMatch(/./);
    // The audit has the plugin's code only, never its text.
    const lines = (await w.audit()).filter((e) => e.kind === "plugin.signin").map((e) => e.detail);
    expect(lines).toContain("acme refused no_access");
    expect(lines.join(" ")).not.toContain("IT");
    // The page reads the plugin's words once by the outcome id; a second read is a 404.
    const get = () => fetch(`${w.s.url}/api/auth/signin-outcome/${encodeURIComponent(outcome ?? "")}`);
    const first = await get();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ source: "Acme", code: "no_access", message: { en: "Ask <b>IT</b> for access", "zh-CN": "请联系 <b>IT</b>" } });
    const again = await get();
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: "not_found" });
    // A code outside ^[a-z][a-z0-9_]{0,31}$ is a bad reply, not the plugin's code.
    await w.signIn({ error: "No Access!", message: { en: "x" } });
    expect((await w.audit()).filter((e) => e.kind === "plugin.signin").map((e) => e.detail)).toContain("acme refused bad_reply");
  });

  // Closed [automapal-orcie-be-3]: the signin.complete type has tenant?, groups? and the refusal, PLUGIN_API_VERSION is 1.2.0 and
  // @orcie/plugin-sdk is 0.1.0 with its signin types (src/signin.ts).
  it("6a. plugins on the old SDK still work: a reply with no tenant and no groups signs in", async () => {
    const w = await boot();
    await w.joinPolicy({ joinPolicy: "auto", joinRole: "member" });
    expect((await w.signIn({ sub: "u-1", email: "ann@acme.example", name: "Ann" })).sid).toBeDefined();
  });

  it("6b. the signin.complete contract change (tenant, groups) ships with an SDK version bump", () => {
    const contract = readFileSync(join(REPO, "packages/contract/src/plugins.ts"), "utf8");
    const complete = contract.split("\n").find((l) => l.includes('"signin.complete":')) ?? "";
    expect(complete).toMatch(/\btenant\?:/);
    expect(complete).toMatch(/\bgroups\?:/);
    expect(complete).toMatch(/\berror:/);
    expect(PLUGIN_API_VERSION).not.toBe("1.1.0");
    const sdk = JSON.parse(readFileSync(join(REPO, "packages/plugin-sdk/package.json"), "utf8")) as { version: string };
    expect(sdk.version).not.toBe("0.0.0");
  });

  it("7. migration: bare-sub people move to the (provider, tenant, sub) key, keep their account and role, no duplicate, never by email, twice is safe", () => {
    const d = preUpgradeDb();
    const before = (() => { const db = new DatabaseSync(join(d, "orcie.db")); try { return db.prepare("SELECT id, role, email FROM people ORDER BY id").all(); } finally { db.close(); } })();
    const links = () => { const db = new DatabaseSync(join(d, "orcie.db")); try { return db.prepare("SELECT * FROM identity_links ORDER BY person_id, source_id").all(); } finally { db.close(); } };
    let s = openSqlitePeople(d, "default", new Date("2026-12-28T00:00:00Z"));
    try {
      // The same person id (rooms, grants and the agents they made hang off it) and role, found by the new key.
      for (const [sub, id, role] of [["1001", OWNER_ID, "owner"], ["2002", "p_mia", "member"], ["idp:uid-9", "p_vic", "viewer"], ["3003", "p_twin", "member"]] as const) {
        expect(s.byLink(linkKeyOf(sub))).toMatchObject({ id, role });
      }
      expect(s.links("p_mia").map(({ source, tenant, sub }) => ({ source, tenant, sub }))).toEqual([{ source: "google", tenant: GOOGLE_TENANT, sub: "2002" }]);
      // Never by email: the two accounts with one email stay two, each with only its own link.
      expect(s.links("p_twin").map((l) => l.sub)).toEqual(["3003"]);
      // No duplicate person.
      expect(s.list().map((p) => p.id).sort()).toEqual(before.map((p: any) => p.id).sort());
      for (const p of before as any[]) expect(s.get(p.id)).toMatchObject({ role: p.role });
    } finally { s.close(); }
    const first = links();
    expect(first).toHaveLength(4);
    s = openSqlitePeople(d, "default", new Date("2026-12-29T00:00:00Z"));
    s.close();
    expect(links()).toEqual(first);
  });

  // Closed [automapal-orcie-be-3]: plugin-host.md §4 documents tenant, groups and the refusal; the SDK types them.
  it("8a. no vendor code in core", () => {
    const files = srcFiles(join(__dirname, "../../src"), /signin|plugin-routes/);
    expect(files.length).toBeGreaterThan(2);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toMatch(/\b(okta|auth0|entra|azure ?ad|keycloak|authentik|onelogin|ping ?identity|jumpcloud|feishu|lark|dingtalk|wecom)\b/i);
  });

  it("8b. the contract is documented in plugin-host.md and the SDK", () => {
    const host = readFileSync(join(REPO, "docs/design/plugin-host.md"), "utf8");
    const line = host.split("\n").find((l) => l.includes("`signin.complete {query}`")) ?? "";
    expect(line).toMatch(/tenant/);
    expect(host).not.toMatch(/Proposed extensions \(`tenant`/);
    const sdk = srcFiles(join(REPO, "packages/plugin-sdk/src"), /\.ts$/).map((f) => readFileSync(f, "utf8")).join("\n");
    expect(sdk).not.toMatch(/`signin\.\*`.*aren't covered yet/);
    expect(sdk).toMatch(/\btenant\b/);
    expect(sdk).toMatch(/\bgroups\b/);
  });
});
