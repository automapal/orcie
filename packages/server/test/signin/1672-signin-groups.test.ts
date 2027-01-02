// #1672 criterion 5, membership [automapal-orcie-be-4]: each person's groups from their last sign-in through each source are kept
// (as `<source>:<group>`, the way group policy rows name them). A new sign-in replaces that source's list; removing the person or the
// plugin clears it.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqlitePolicies } from "../../src/adapters/sqlite-policies.js";

let dir = "";
let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [root, dir]) if (d) rmSync(d, { recursive: true, force: true }); root = dir = ""; });
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "orcie-1672g-s-")));
const T = (m: number) => new Date(Date.UTC(2026, 11, 31, 10, m));
/** Reads `who`'s event stream; `of(type)` answers the events of that type so far. */
async function stream(url: string, who: { cookie: string }) {
  const ac = new AbortController();
  let text = "";
  const r = await fetch(`${url}/api/events`, { headers: { cookie: who.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const rd = r.body!.getReader();
  void (async () => { for (;;) { const x = await rd.read(); if (x.done) break; text += Buffer.from(x.value).toString(); } })().catch(() => {});
  const of = (type: string) => text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as any).filter((e) => e.type === type);
  return { of, stop: () => ac.abort() };
}
/** Waits up to `ms` for `cond`; answers how long it took, or Infinity. */
const within = async (ms: number, cond: () => boolean) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (cond()) return Date.now() - t0; await new Promise((r) => setTimeout(r, 20)); }
  return cond() ? Date.now() - t0 : Infinity;
};

describe("#1672 criterion 5: the per-person sign-in groups store", () => {
  it("round-trips per person and source, sorted; a new list replaces only that source's; an empty list clears it", () => {
    const s = openSqliteSigninSources(fresh(), "default");
    expect(s.signinGroups("p1")).toEqual([]);
    s.setSigninGroups("acme--main", "p1", ["eng", "Staff", "eng"], T(0));
    s.setSigninGroups("beta--sso", "p1", ["ops"], T(0));
    s.setSigninGroups("acme--main", "p2", ["sales"], T(0));
    expect(s.signinGroups("p1")).toEqual([{ source: "acme--main", group: "Staff" }, { source: "acme--main", group: "eng" }, { source: "beta--sso", group: "ops" }]);
    s.setSigninGroups("acme--main", "p1", ["Staff"], T(1));
    expect(s.signinGroups("p1")).toEqual([{ source: "acme--main", group: "Staff" }, { source: "beta--sso", group: "ops" }]);
    s.setSigninGroups("acme--main", "p1", [], T(2));
    expect(s.signinGroups("p1")).toEqual([{ source: "beta--sso", group: "ops" }]);
    expect(s.signinGroups("p2")).toEqual([{ source: "acme--main", group: "sales" }]);
    s.close();
    const again = openSqliteSigninSources(dir, "default");
    expect(again.signinGroups("p1")).toEqual([{ source: "beta--sso", group: "ops" }]);
    expect(openSqliteSigninSources(dir, "other").signinGroups("p1")).toEqual([]);
    again.close();
  });

  it("drops one person's groups, or one plugin's sources' groups for everyone (not a plugin whose id it prefixes)", () => {
    const s = openSqliteSigninSources(fresh(), "default");
    s.setSigninGroups("acme--main", "p1", ["eng"], T(0));
    s.setSigninGroups("acme--alt", "p2", ["eng"], T(0));
    s.setSigninGroups("acme-x--main", "p1", ["eng"], T(0));
    s.setSigninGroups("beta--sso", "p2", ["ops"], T(0));
    s.dropPluginGroups("acme");
    expect([s.signinGroups("p1"), s.signinGroups("p2")]).toEqual([[{ source: "acme-x--main", group: "eng" }], [{ source: "beta--sso", group: "ops" }]]);
    s.dropPersonGroups("p2");
    expect([s.signinGroups("p1"), s.signinGroups("p2")]).toEqual([[{ source: "acme-x--main", group: "eng" }], []]);
    s.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The server, as in 1632-group-roles.test.ts (copied, not shared: that file is #1632's).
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

// An uploaded package, for the remove route (a tiny ustar writer, as in 1662-s3-server-followup).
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
const uploadManifest = { id: "acme", name: "Acme", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20", ports: { signin: [{ id: "main", label: "Acme" }] }, net: ["login.acme.example"], people: ["link"] };

async function boot() {
  root = mkdtempSync(join(tmpdir(), "orcie-1672g-"));
  dir = join(root, "data");
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  /** What the next signin.complete hands back as groups (undefined: no groups field), and who core's signedIn says signed in. */
  const next: { groups?: unknown; personId?: string } = {};
  const procs: FakePlugin[] = [];
  const handlers = {
    initialize: (_p: unknown, fp: FakePlugin) => { fp.call("register", { port: "signin", id: "main", label: "Acme" }); fp.call("ready", {}); return {}; },
    "signin.begin": () => ({ url: "https://login.acme.example/auth" }),
    "signin.complete": () => ({ sub: "u-42", email: "ann@acme.example", ...(next.groups !== undefined ? { groups: next.groups } : {}) }),
  };
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, sessionIdleMs: 30 * 86_400_000, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
    plugins: { installed: [installed], processes: (spec: PluginProcessSpec) => { const p = new FakePlugin(spec, handlers); procs.push(p); return p; }, signedIn: async () => ({ ok: true, personId: next.personId! }) },
  });
  const s = srv;
  const owner = await ownerSession(s.url, dir, true);
  const api = (w: Who, method: string, path: string, body?: unknown) => fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.cookie, "x-csrf-token": w.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const json = async (w: Who, method: string, path: string, body?: unknown) => { const r = await api(w, method, path, body); return { status: r.status, body: (await r.json()) as any }; };
  const get = (path: string, cookie?: string) => fetch(`${s.url}${path}`, { redirect: "manual", ...(cookie ? { headers: { cookie } } : {}) });
  for (let i = 0; i < 100; i++) {
    const r = ((await json(owner, "GET", "/api/settings/signin")).body.sources as any[]).find((x) => x.id === "acme--main");
    if (r?.state === "ok") break;
    await new Promise((res) => setTimeout(res, 20));
  }
  expect((await api(owner, "PUT", "/api/settings/signin/acme--main", { enabled: true })).status).toBe(200);
  /** A stranger's Google sign-in from this machine: they ask to join. Returns their person id. */
  const stranger = async (sub: string, email: string) => {
    const st = await get("/api/auth/google/start");
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location") ?? "", s.url).searchParams.get("state") ?? "";
    const a = await fetch(`${s.url}/api/test/google/authorize?${new URLSearchParams({ state, sub, email })}`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } });
    await get(((await a.json()) as { callback: string }).callback, pre);
    const id = ((await json(owner, "GET", "/api/people")).body.people as any[]).find((p) => p.email === email)?.id as string;
    expect(id).toBeDefined();
    return id;
  };
  /** A whole plugin sign-in for `personId`, the plugin naming these groups. */
  const pluginSignIn = async (personId: string, groups?: unknown) => {
    next.personId = personId; next.groups = groups;
    const start = await get("/plugins/acme/signin/start?entry=main");
    const cookie = (start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin=")) ?? "").split(";")[0]!;
    const state = String(procs.flatMap((p) => p.calls).filter((x) => x.method === "signin.begin").at(-1)!.params.state);
    const r = await get(`/plugins/acme/signin/callback?state=${state}&code=c1`, cookie);
    expect(r.status).toBe(302);
    return r;
  };
  const person = async (id: string) => ((await json(owner, "GET", "/api/people")).body.people as any[]).find((p) => p.id === id);
  const audit = async () => ((await json(owner, "GET", "/api/audit")).body.entries as Array<{ kind: string; detail?: string }>);
  return { s, owner, api, json, get, stranger, pluginSignIn, person, audit, next, procs };
}


describe("#1672 criterion 5 on the server", { timeout: 60_000 }, () => {
  const stored = (personId: string) => { const st = openSqliteSigninSources(dir, "default"); try { return st.signinGroups(personId).map((g) => `${g.source}:${g.group}`); } finally { st.close(); } };

  // A row as a pre-D3667 workspace stored it (written straight to the store; the server no longer reads it).
  const groupRow = (principal: string, perm: "agent.configure" | "agent.view", resource: string) => {
    const ps = openSqlitePolicies(dir, "default");
    try { return ps.add({ principalKind: "group", principalId: principal, effect: "allow", perm, resource, createdBy: "test" }, new Date()); } finally { ps.close(); }
  };
  /** An approved member with a session of their own (as d1672-acceptance's person()). */
  const member = async (w: Awaited<ReturnType<typeof boot>>, email: string) => {
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const r = await fetch(`${w.s.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${w.s.url}/api/session`, { headers: { cookie } })).json()) as any;
    expect((await w.api(w.owner, "PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
    expect((await w.api(w.owner, "PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    return { cookie, csrf: me.csrfToken as string, id: me.personId as string };
  };
  const limits = (w: Awaited<ReturnType<typeof boot>>, who: Who, aid: string) => w.api(who, "PUT", `/api/agents/${aid}/limits`, { dailyTokens: 2000 });

  // D3667 slice 2 (ruling #9607) [automapal-orcie-be-2]: rewritten in place. Groups grant nothing now: policy rows are archived and
  // not read, agent.configure is the owner's alone, and POST /api/policies answers 410. What stays is that groups are kept per source
  // and a change to them still tells the holder's open pages (policy.changed).
  it("groups grant nothing: agent.configure stays the owner's however a member's groups change, and a group row can't be added (410)", async () => {
    const w = await boot();
    const aid = ((await w.json(w.owner, "POST", "/api/agents", { name: "Ops", providerId: "fake" })).body as any).id as string;
    const ann = await member(w, "ann@acme.example");
    const zed = await member(w, "zed@acme.example");
    const posted = await w.json(w.owner, "POST", "/api/policies", { principal: "group:acme--main:eng", effect: "allow", perm: "agent.configure", resource: `agent:${aid}` });
    expect([posted.status, posted.body]).toEqual([410, { error: "retired", code: "retired" }]);
    // A group row left in the store from before D3667 is not read either.
    groupRow("acme--main:eng", "agent.configure", `agent:${aid}`);
    for (const groups of [["eng", "Staff"], ["Staff"], ["eng"]]) {
      await w.pluginSignIn(ann.id, groups);
      expect([403, 404]).toContain((await limits(w, ann, aid)).status);
    }
    await w.pluginSignIn(zed.id, ["sales"]);
    expect([403, 404]).toContain((await limits(w, zed, aid)).status);
    expect((await limits(w, w.owner, aid)).status).toBe(200);
  });

  // #1672 criterion 5, who-can (lead #652) [automapal-orcie-be-4]; D3667 rewrite [automapal-orcie-be-2]: no row says via group.
  it("GET /api/access is the same before and after a member signs in with a group, names no group, and gives them no agent.configure", async () => {
    const w = await boot();
    const aid = ((await w.json(w.owner, "POST", "/api/agents", { name: "Ops", providerId: "fake" })).body as any).id as string;
    const ann = await member(w, "ann@acme.example");
    const rows = async () => (((await w.json(w.owner, "GET", `/api/access?resource=agent:${aid}`)).body.rows as any[]).filter((r) => r.principal === `person:${ann.id}`));
    groupRow("acme--main:eng", "agent.configure", `agent:${aid}`);
    const before = await rows();
    await w.pluginSignIn(ann.id, ["eng"]);
    const after = await rows();
    expect(after).toEqual(before);
    expect(after.filter((r) => r.via === "group" || r.group !== undefined)).toEqual([]);
    expect(after.filter((r) => r.perm === "agent.configure")).toEqual([]);
  });

  it("a stored group share row changes no member's DMs when they sign in with the group or lose it", async () => {
    const w = await boot();
    const aid = ((await w.json(w.owner, "POST", "/api/agents", { name: "Ops", providerId: "fake" })).body as any).id as string;
    const ann = await member(w, "ann@acme.example");
    const dms = async () => (((await w.json(ann, "GET", "/api/conversations")).body.conversations as any[]).filter((c) => c.kind === "member-dm").map((c) => c.agentId ?? c.id));
    groupRow("acme--main:eng", "agent.view", `agent:${aid}`);
    const before = await dms();
    await w.pluginSignIn(ann.id, ["eng"]);
    expect(await dms()).toEqual(before);
    await w.pluginSignIn(ann.id, []);
    expect(await dms()).toEqual(before);
  });

  it("a source its plugin no longer declares gives no groups: a change to those stored groups alone tells no one", async () => {
    const w = await boot();
    const ann = await member(w, "ann@acme.example");
    const st = openSqliteSigninSources(dir, "default"); st.setSigninGroups("acme--alt", ann.id, ["eng"], T(0)); st.close();
    const s = await stream(w.s.url, ann);
    try {
      // acme--alt:eng is stored but not live, so her groups go from none to none: no policy.changed.
      await w.pluginSignIn(ann.id, []);
      expect(stored(ann.id)).toEqual(["acme--alt:eng"]);
      // The declared source's group is live: one policy.changed, for her.
      await w.pluginSignIn(ann.id, ["eng"]);
      expect(await within(5000, () => s.of("policy.changed").length > 0)).toBeLessThan(5000);
      await new Promise((r) => setTimeout(r, 200));
      expect(s.of("policy.changed")).toEqual([expect.objectContaining({ personId: ann.id })]);
    } finally { s.stop(); }
  });

  // Lead: a request the owner takes over goes with its stored groups. Fails without dropPersonGroups in bindOwnerTo. (The cloud
  // paths, Connect and the cloud sign-in's stray request, are in d94.test.ts.) A taken-over request is pending, so no group row
  // ever matched it; what this pins is that the id's groups are gone and its session signs nobody in on the next request.
  it("the owner's Google link taking over their own pending request clears its stored groups, not anyone else's", async () => {
    const w = await boot();
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const authorize = async (state: string, sub: string, email: string) =>
      ((await (await fetch(`${w.s.url}/api/test/google/authorize?${new URLSearchParams({ state, sub, email })}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { callback: string }).callback;
    // the owner's earlier visit as a stranger: a pending request, with a session of its own
    const st = await w.get("/api/auth/google/start");
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const cb = await w.get(await authorize(new URL(st.headers.get("location")!, w.s.url).searchParams.get("state")!, "g-boss", "me@example.com"), pre);
    const visitor = (cb.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const req = ((await (await w.get("/api/session", visitor)).json()) as any).personId as string;
    expect(req).toBeDefined();
    expect((await w.person(req))?.role).not.toBe("owner");
    await w.pluginSignIn(req, ["eng"]);
    const bob = await w.stranger("sub-bob", "bob@acme.example");
    await w.pluginSignIn(bob, ["eng"]);
    expect([stored(req), stored(bob)]).toEqual([["acme--main:eng"], ["acme--main:eng"]]);
    const l = await w.get("/api/auth/google/link", w.owner.cookie);
    await w.get(await authorize(new URL(l.headers.get("location")!, w.s.url).searchParams.get("state")!, "g-boss", "me@example.com"));
    expect((await w.api(w.owner, "POST", "/api/auth/google/link/complete")).status).toBe(204);
    expect((await w.audit()).map((e) => e.kind)).toContain("owner.took_over_request");
    expect(stored(req)).toEqual([]);
    expect(stored(bob)).toEqual(["acme--main:eng"]);
    expect((await w.get("/api/session", visitor)).status).toBe(401);
  });

  it("a sign-in keeps its groups; a new sign-in replaces them; no groups field leaves them; an empty list clears them", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.api(w.owner, "POST", `/api/people/${ann}/approve`, {})).status).toBe(200);
    expect(stored(ann)).toEqual([]);
    await w.pluginSignIn(ann, ["eng", "Staff"]);
    expect(stored(ann)).toEqual(["acme--main:Staff", "acme--main:eng"]);
    await w.pluginSignIn(ann, ["eng"]);
    expect(stored(ann)).toEqual(["acme--main:eng"]);
    await w.pluginSignIn(ann);
    expect(stored(ann)).toEqual(["acme--main:eng"]);
    await w.pluginSignIn(ann, []);
    expect(stored(ann)).toEqual([]);
  });

  it("an owner's and a pending person's groups are kept too", async () => {
    const w = await boot();
    const boss = ((await w.json(w.owner, "GET", "/api/people")).body.people as any[]).find((p) => p.role === "owner");
    await w.pluginSignIn(boss.id, ["admins"]);
    expect(stored(boss.id)).toEqual(["acme--main:admins"]);
    const bob = await w.stranger("sub-bob", "bob@acme.example");
    await w.pluginSignIn(bob, ["eng"]);
    expect(stored(bob)).toEqual(["acme--main:eng"]);
  });

  it("a request swept after 14 days takes its groups with it", async () => {
    const w = await boot();
    const bob = await w.stranger("sub-bob", "bob@acme.example");
    await w.pluginSignIn(bob, ["eng"]);
    // A request through the public page carries requested_at (the sweep's mark); a home-network sign-in doesn't, so it is set here.
    const ps = openSqlitePeople(dir, "default", new Date()); ps.markRequested(bob, new Date()); ps.close();
    expect(stored(bob)).toEqual(["acme--main:eng"]);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    expect((await fetch(`${w.s.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ advanceMs: 15 * 86_400_000 }) })).status).toBe(200);
    // Opening the requests list sweeps (boot's sessions outlive the jump).
    expect((await w.json(w.owner, "GET", "/api/people/requests")).status).toBe(200);
    expect(await w.person(bob)).toBeUndefined();
    expect(stored(bob)).toEqual([]);
  });

  it("removing the plugin clears its sources' groups, not another plugin's", async () => {
    root = mkdtempSync(join(tmpdir(), "orcie-1672g-"));
    dir = join(root, "data");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), plugins: { processes: (spec) => new FakePlugin(spec, { initialize: (_p, fp) => { fp.call("ready", {}); return {}; } }) } });
    const o = await ownerSession(srv.url, dir, true);
    const bytes = tar([["orcie-plugin.json", JSON.stringify(uploadManifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: o.cookie, "x-csrf-token": o.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    expect((await call("POST", "/api/plugins/acme/approve", { pendingId: ((await up.json()) as any).pendingId })).status).toBe(200);
    const st = openSqliteSigninSources(dir, "default");
    st.setSigninGroups("acme--main", "p1", ["eng"], T(0)); st.setSigninGroups("beta--sso", "p1", ["ops"], T(0)); st.close();
    expect((await call("DELETE", "/api/plugins/acme")).status).toBe(204);
    expect(stored("p1")).toEqual(["beta--sso:ops"]);
  });
});
