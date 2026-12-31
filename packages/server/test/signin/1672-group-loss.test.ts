// #1672 criterion 9 for group rules [automapal-orcie-be-2]: a person who loses a sign-in group (a re-sign-in without it, or the
// plugin removed) is told at once, and loses the queued work only that group allowed. Their next request is already 403 (be-4's
// 1672-signin-groups); here: their open pages get policy.changed within 5 s, and a post still queued for a paused agent in a room
// that only a `group:` row let them post in is not answered on resume (as the #1826 room.post deny in d1672-acceptance).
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
import { openSqlitePolicies } from "../../src/adapters/sqlite-policies.js";

let dir = "";
let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [root, dir]) if (d) rmSync(d, { recursive: true, force: true }); root = dir = ""; });
const T = (m: number) => new Date(Date.UTC(2026, 11, 31, 10, m));

// ---------------------------------------------------------------------------------------------------------------------------------
// The server and the uploaded package, as in 1672-signin-groups.test.ts (copied, not shared: that file is be-4's).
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


// ---------------------------------------------------------------------------------------------------------------------------------
type Member = Who & { id: string };
/** The policy API doesn't take a `group:` row yet, so it goes in through the store (as 1672-signin-groups does). */
const groupRow = (principal: string, perm: "room.read" | "room.post", resource: string) => {
  const ps = openSqlitePolicies(dir, "default");
  try { return ps.add({ principalKind: "group", principalId: principal, effect: "allow", perm, resource, createdBy: "test" }, new Date()); } finally { ps.close(); }
};
/** An approved member with no room grants and a session of their own. */
async function member(url: string, owner: Who, email: string): Promise<Member> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json()) as any;
  const h = { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf };
  expect((await fetch(`${url}/api/people/${me.personId}`, { method: "PATCH", headers: h, body: JSON.stringify({ state: "approved" }) })).status).toBe(200);
  expect((await fetch(`${url}/api/people/${me.personId}/access`, { method: "PUT", headers: h, body: JSON.stringify({ role: "member", canSend: true, rooms: [] }) })).status).toBe(200);
  return { cookie, csrf: me.csrfToken as string, id: me.personId as string };
}
async function stream(url: string, who: Who) {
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
/**
 * Room X with the built-in echo, which only the `group` rows let a member read and post in; echo paused. `api` calls as `who`.
 * Answers what echo has said in X.
 */
async function roomX(url: string, owner: Who, group: string) {
  const api = (w: Who, method: string, path: string, body?: unknown) => fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", cookie: w.cookie, "x-csrf-token": w.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const X = ((await (await api(owner, "POST", "/api/rooms", { title: "X", agentIds: ["echo"] })).json()) as any).id as string;
  groupRow(group, "room.read", `room:${X}`);
  groupRow(group, "room.post", `room:${X}`);
  const echoed = async () => (((await (await api(owner, "GET", `/api/conversations/${X}/messages`)).json()) as any).messages as Array<{ senderId: string; text: string }>)
    .filter((m) => m.senderId === "echo").map((m) => m.text).join("\n");
  const post = (w: Who, text: string, id: string) => api(w, "POST", `/api/conversations/${X}/messages`, { text, clientMessageId: id });
  const pause = async () => expect((await api(owner, "POST", "/api/agents/echo/pause", {})).status).toBe(200);
  const resume = async () => { expect((await api(owner, "POST", "/api/agents/echo/resume", {})).status).toBe(200); await srv!.idle(); };
  return { X, echoed, post, pause, resume };
}

describe("#1672 criterion 9: losing a sign-in group", { timeout: 60_000 }, () => {
  it("control: a member whose group lets them post in X keeps their queued post; echo answers it on resume", async () => {
    const w = await boot();
    const ann = await member(w.s.url, w.owner, "ann@acme.example");
    const x = await roomX(w.s.url, w.owner, "acme--main:eng");
    await w.pluginSignIn(ann.id, ["eng"]);
    await x.pause();
    expect((await x.post(ann, "from ann", "q1")).status).toBe(201);
    await srv!.idle();
    await w.pluginSignIn(ann.id, ["eng", "Staff"]);
    await x.resume();
    expect(await x.echoed()).toContain("from ann");
  });

  it("a re-sign-in without the group: the next post is 403, the member's open stream gets policy.changed within 5 s, and the queued post is dropped", async () => {
    const w = await boot();
    const ann = await member(w.s.url, w.owner, "ann@acme.example");
    const x = await roomX(w.s.url, w.owner, "acme--main:eng");
    await w.pluginSignIn(ann.id, ["eng", "Staff"]);
    await x.pause();
    expect((await x.post(ann, "from ann", "q1")).status).toBe(201);
    await srv!.idle();
    const s = await stream(w.s.url, ann);
    try {
      const before = s.of("policy.changed").length;
      await w.pluginSignIn(ann.id, ["Staff"]);
      expect(await within(5000, () => s.of("policy.changed").length > before)).toBeLessThan(5000);
      expect(s.of("policy.changed").at(-1)).toMatchObject({ personId: ann.id });
    } finally { s.stop(); }
    expect([403, 404]).toContain((await x.post(ann, "again", "q2")).status);
    await x.resume();
    expect(await x.echoed()).not.toContain("from ann");
  });

  it("another member's post stays queued and answered; their stream gets no policy.changed for ann", async () => {
    const w = await boot();
    const ann = await member(w.s.url, w.owner, "ann@acme.example");
    const zed = await member(w.s.url, w.owner, "zed@acme.example");
    const x = await roomX(w.s.url, w.owner, "acme--main:eng");
    await w.pluginSignIn(ann.id, ["eng"]);
    await w.pluginSignIn(zed.id, ["eng"]);
    await x.pause();
    expect((await x.post(ann, "from ann", "q1")).status).toBe(201);
    expect((await x.post(zed, "from zed", "q2")).status).toBe(201);
    await srv!.idle();
    const z = await stream(w.s.url, zed), a = await stream(w.s.url, ann);
    try {
      await w.pluginSignIn(ann.id, []);
      expect(await within(5000, () => a.of("policy.changed").length > 0)).toBeLessThan(5000);
      expect(z.of("policy.changed")).toEqual([]);
    } finally { z.stop(); a.stop(); }
    await x.resume();
    const said = await x.echoed();
    expect(said).toContain("from zed");
  });

  it("a re-sign-in with the same groups changes nothing: no policy.changed", async () => {
    const w = await boot();
    const ann = await member(w.s.url, w.owner, "ann@acme.example");
    await w.pluginSignIn(ann.id, ["eng", "Staff"]);
    const s = await stream(w.s.url, ann);
    try {
      await w.pluginSignIn(ann.id, ["Staff", "eng"]);
      await new Promise((r) => setTimeout(r, 300));
      expect(s.of("policy.changed")).toEqual([]);
    } finally { s.stop(); }
  });

  it("removing a group: policy row tells each person whose stored groups hold it (policy.changed by personId, not as a role); others hear nothing", async () => {
    const w = await boot();
    const ann = await member(w.s.url, w.owner, "ann@acme.example");
    const zed = await member(w.s.url, w.owner, "zed@acme.example");
    const x = await roomX(w.s.url, w.owner, "acme--main:eng");
    await w.pluginSignIn(ann.id, ["eng"]);
    await w.pluginSignIn(zed.id, ["ops"]);
    const row = groupRow("acme--main:eng", "room.read", "*");
    const a = await stream(w.s.url, ann), z = await stream(w.s.url, zed), o = await stream(w.s.url, w.owner);
    try {
      const r = await fetch(`${w.s.url}/api/policies/${row}`, { method: "DELETE", headers: { cookie: w.owner.cookie, "x-csrf-token": w.owner.csrf } });
      expect(r.status).toBe(204);
      expect(await within(5000, () => a.of("policy.changed").length > 0)).toBeLessThan(5000);
      expect(a.of("policy.changed").at(-1)).toMatchObject({ personId: ann.id });
      await within(300, () => false);
      expect(z.of("policy.changed")).toEqual([]);
      expect(o.of("policy.changed").some((e) => e.role === "acme--main:eng")).toBe(false);
    } finally { a.stop(); z.stop(); o.stop(); }
    expect(x.X).toBeTruthy();
  });

  it("removing a group: policy row that nobody holds still tells the owners (policy.changed with no person or role); a member hears nothing", async () => {
    const w = await boot();
    const zed = await member(w.s.url, w.owner, "zed@acme.example");
    await w.pluginSignIn(zed.id, ["ops"]);
    const row = groupRow("acme--main:eng", "room.read", "*");
    const o = await stream(w.s.url, w.owner), z = await stream(w.s.url, zed);
    try {
      const r = await fetch(`${w.s.url}/api/policies/${row}`, { method: "DELETE", headers: { cookie: w.owner.cookie, "x-csrf-token": w.owner.csrf } });
      expect(r.status).toBe(204);
      expect(await within(5000, () => o.of("policy.changed").length > 0)).toBeLessThan(5000);
      const e = o.of("policy.changed").at(-1)!;
      expect(e.personId).toBeUndefined();
      expect(e.role).toBeUndefined();
      await within(300, () => false);
      expect(z.of("policy.changed")).toEqual([]);
    } finally { o.stop(); z.stop(); }
  });

  it.each([["removing", "DELETE", "/api/plugins/acme"], ["turning off", "POST", "/api/plugins/acme/disable"]] as const)("%s the plugin: the member's open stream gets policy.changed within 5 s, and their queued post is dropped", async (_what, method, path) => {
    root = mkdtempSync(join(tmpdir(), "orcie-1672gl-"));
    dir = join(root, "data");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), plugins: { processes: (spec) => new FakePlugin(spec, { initialize: (_p, fp) => { fp.call("ready", {}); return {}; } }) } });
    const url = srv.url;
    const o = await ownerSession(url, dir, true);
    const bytes = tar([["orcie-plugin.json", JSON.stringify(uploadManifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const call = (method: string, path: string, body?: unknown) => fetch(`${url}${path}`, { method, headers: { cookie: o.cookie, "x-csrf-token": o.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const up = await fetch(`${url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    expect((await call("POST", "/api/plugins/acme/approve", { pendingId: ((await up.json()) as any).pendingId })).status).toBe(200);
    const ann = await member(url, o, "ann@acme.example");
    const x = await roomX(url, o, "acme--main:eng");
    const st = openSqliteSigninSources(dir, "default"); st.setSigninGroups("acme--main", ann.id, ["eng"], T(0)); st.close();
    await x.pause();
    expect((await x.post(ann, "from ann", "q1")).status).toBe(201);
    await srv.idle();
    const s = await stream(url, ann);
    try {
      expect((await call(method, path)).status).toBe(method === "DELETE" ? 204 : 200);
      expect(await within(5000, () => s.of("policy.changed").length > 0)).toBeLessThan(5000);
      expect(s.of("policy.changed").at(-1)).toMatchObject({ personId: ann.id });
    } finally { s.stop(); }
    expect([403, 404]).toContain((await x.post(ann, "again", "q2")).status);
    await x.resume();
    expect(await x.echoed()).not.toContain("from ann");
  });

  // #1856 [automapal-orcie-be-2]: the kill switch and back. Mutation note: with the enable wrap taken out of server.ts, the second
  // `within` here times out (ann's page never hears the groups came back); with the disable wrap taken out, the first one does
  // (both checked: each fails with Infinity, 8 others pass). Neither wrap touches zed, who holds no acme group and reaches X by a direct room grant.
  it("turning the plugin off then on: the holder hears policy.changed each time and loses their group-only queued post; a member without the groups hears nothing and keeps theirs", async () => {
    root = mkdtempSync(join(tmpdir(), "orcie-1856-"));
    dir = join(root, "data");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), plugins: { processes: (spec) => new FakePlugin(spec, { initialize: (_p, fp) => { fp.call("ready", {}); return {}; } }) } });
    const url = srv.url;
    const o = await ownerSession(url, dir, true);
    const bytes = tar([["orcie-plugin.json", JSON.stringify(uploadManifest)], ["dist/", null], ["dist/main.js", "// 1.0.0\n"]]);
    const { privateKey } = generateKeyPairSync("ed25519");
    const fd = new FormData();
    fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    fd.append("sig", new Blob([Buffer.from(encodeSignatureFile(signPackage({ id: "acme", version: "1.0.0", bytes, privateKey })))]), "plugin.sig");
    const call = (method: string, path: string, body?: unknown) => fetch(`${url}${path}`, { method, headers: { cookie: o.cookie, "x-csrf-token": o.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const up = await fetch(`${url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: fd });
    expect([200, 201]).toContain(up.status);
    expect((await call("POST", "/api/plugins/acme/approve", { pendingId: ((await up.json()) as any).pendingId })).status).toBe(200);
    const ann = await member(url, o, "ann@acme.example");
    const zed = await member(url, o, "zed@acme.example");
    const x = await roomX(url, o, "acme--main:eng");
    expect((await call("PUT", `/api/people/${zed.id}/access`, { role: "member", canSend: true, rooms: [x.X] })).status).toBe(200);
    const st = openSqliteSigninSources(dir, "default"); st.setSigninGroups("acme--main", ann.id, ["eng"], T(0)); st.close();
    await x.pause();
    expect((await x.post(ann, "from ann", "q1")).status).toBe(201);
    expect((await x.post(zed, "from zed", "q2")).status).toBe(201);
    await srv.idle();
    const a = await stream(url, ann), z = await stream(url, zed);
    try {
      expect((await call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      expect(await within(5000, () => a.of("policy.changed").length > 0)).toBeLessThan(5000);
      expect(a.of("policy.changed").at(-1)).toMatchObject({ personId: ann.id });
      expect([403, 404]).toContain((await x.post(ann, "again", "q3")).status);
      const off = a.of("policy.changed").length;
      expect((await call("POST", "/api/plugins/acme/enable")).status).toBe(200);
      expect(await within(5000, () => a.of("policy.changed").length > off)).toBeLessThan(5000);
      expect(a.of("policy.changed").at(-1)).toMatchObject({ personId: ann.id });
      await within(300, () => false);
      expect(z.of("policy.changed")).toEqual([]);
    } finally { a.stop(); z.stop(); }
    await x.resume();
    const said = await x.echoed();
    expect(said).not.toContain("from ann");
    expect(said).toContain("from zed");
  });
});
