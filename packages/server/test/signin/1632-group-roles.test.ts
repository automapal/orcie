// #1632 slice 4 (d1632 §3) [automapal-orcie-be-4]: groups from a sign-in plugin, and the owner's group-to-role map.
// Groups are opaque to core; the map only ever gives member or viewer, never owner, and never touches an owner.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { pluginSigninProvider, type MountedPlugin } from "../../src/adapters/plugin-routes.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { groupRoleDecision } from "../../src/domain/group-roles.js";

let dir = "";
let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [root, dir]) if (d) rmSync(d, { recursive: true, force: true }); root = dir = ""; });
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "orcie-1632-s4-")));

describe("#1632 slice 4: groups in signin.complete", () => {
  const mounted = (reply: unknown): MountedPlugin => ({ id: "acme", enabled: true, ports: { signin: [{ id: "main", label: "Acme" }] }, net: [], people: ["link"], async call() { return reply; } });
  const complete = (reply: unknown) => pluginSigninProvider(mounted(reply), { id: "main", label: "Acme" }).complete({ query: "" } as any);

  it("no groups field: no groups on the identity (old SDK plugins unchanged)", async () => {
    expect(await complete({ sub: "u1" })).toEqual({ sub: "u1" });
  });

  it("keeps plain-text groups of 1-128 characters, drops the rest, dedupes, keeps the first 50", async () => {
    const many = Array.from({ length: 60 }, (_, i) => `g${i}`);
    const id = await complete({ sub: "u1", groups: ["Staff", "", "x".repeat(129), "bad\u0007", 7, "Staff", "x".repeat(128), ...many] });
    expect(id?.groups?.slice(0, 2)).toEqual(["Staff", "x".repeat(128)]);
    expect(id?.groups).toHaveLength(50);
    expect(id?.groups?.at(-1)).toBe("g47");
  });

  it("a groups field that is not a list is a bad identity", async () => {
    await expect(complete({ sub: "u1", groups: "Staff" })).rejects.toThrow("bad_identity");
  });
});

describe("#1632 slice 4: the decision", () => {
  const map = [{ group: "Staff", role: "member" as const }, { group: "Guests", role: "viewer" as const }];
  const p = (o: Partial<{ role: "owner" | "member" | "viewer"; state: "pending" | "approved" | "disabled"; roleByHand: true; admitRole: "member" | "viewer" }> = {}) => ({ role: "viewer" as const, state: "approved" as const, ...o });

  it("the highest mapped role wins and can raise or lower", () => {
    expect(groupRoleDecision(p(), ["Guests", "Staff"], map)).toEqual({ kind: "set", from: "viewer", to: "member" });
    expect(groupRoleDecision(p({ role: "member" }), ["Guests"], map)).toEqual({ kind: "set", from: "member", to: "viewer" });
    expect(groupRoleDecision(p({ role: "member" }), ["Staff"], map)).toEqual({ kind: "skip" });
  });

  it("never touches an owner, a role set by hand, a disabled person, or anyone when the map is empty", () => {
    expect(groupRoleDecision(p({ role: "owner" }), ["Guests"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p({ roleByHand: true }), ["Staff"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p({ state: "disabled" }), ["Staff"], map)).toEqual({ kind: "skip" });
    expect(groupRoleDecision(p(), ["Staff"], [])).toEqual({ kind: "skip" });
  });

  it("with no mapped group left, falls back to the role set at approval, else keeps the role", () => {
    expect(groupRoleDecision(p({ role: "member", admitRole: "viewer" }), ["Other"], map)).toEqual({ kind: "set", from: "member", to: "viewer" });
    expect(groupRoleDecision(p({ role: "member" }), [], map)).toEqual({ kind: "skip" });
  });

  it("pending: grants nothing, only a suggestion for the asks-to-join card", () => {
    expect(groupRoleDecision(p({ state: "pending", role: "member" }), ["Guests", "Staff"], map)).toEqual({ kind: "suggest", role: "member" });
    expect(groupRoleDecision(p({ state: "pending", role: "member" }), ["Other"], map)).toEqual({ kind: "suggest", role: null });
  });

  it("pending with an emptied map: the old suggestion is cleared, not kept (lead #7405) [automapal-orcie-be-4]", () => {
    expect(groupRoleDecision(p({ state: "pending" }), ["Staff"], [])).toEqual({ kind: "suggest", role: null });
    expect(groupRoleDecision(p({ state: "pending", role: "owner" }), ["Staff"], [])).toEqual({ kind: "skip" });
  });
});

describe("#1632 slice 4: stores", () => {
  it("the map round-trips per source and is replaced whole", () => {
    const s = openSqliteSigninSources(fresh(), "default");
    expect(s.groupRoles("acme--main")).toEqual([]);
    s.setGroupRoles("acme--main", [{ group: "Staff", role: "member" }, { group: "Guests", role: "viewer" }], new Date("2026-12-28T10:00:00Z"));
    s.setGroupRoles("other--x", [{ group: "Staff", role: "viewer" }], new Date("2026-12-28T10:00:00Z"));
    expect(s.groupRoles("acme--main")).toEqual([{ group: "Guests", role: "viewer" }, { group: "Staff", role: "member" }]);
    s.setGroupRoles("acme--main", [{ group: "Staff", role: "viewer" }], new Date("2026-12-28T10:01:00Z"));
    expect(s.groupRoles("acme--main")).toEqual([{ group: "Staff", role: "viewer" }]);
    expect(s.groupRoles("other--x")).toEqual([{ group: "Staff", role: "viewer" }]);
    s.close();
  });

  it("people: setRole never changes an owner; the marks round-trip and stay off the record until set", () => {
    const ppl = openSqlitePeople(fresh(), "default", new Date("2026-12-28T10:00:00Z"));
    const a = ppl.create({ displayName: "Ann", email: "ann@acme.example", googleSub: null }, new Date("2026-12-28T10:00:00Z"));
    expect(ppl.get(a.id)).not.toHaveProperty("roleByHand");
    expect(ppl.setRole(a.id, "viewer")).toBe(true);
    expect(ppl.get(a.id)?.role).toBe("viewer");
    ppl.setRoleMarks(a.id, { byHand: true, admitRole: "member", suggestedRole: "viewer" });
    expect(ppl.get(a.id)).toMatchObject({ roleByHand: true, admitRole: "member", suggestedRole: "viewer" });
    ppl.setRoleMarks(a.id, { byHand: false, suggestedRole: null });
    expect(ppl.get(a.id)).not.toHaveProperty("roleByHand");
    expect(ppl.get(a.id)).not.toHaveProperty("suggestedRole");
    const owner = ppl.list().find((x) => x.role === "owner");
    if (owner) { expect(ppl.setRole(owner.id, "viewer")).toBe(false); expect(ppl.get(owner.id)?.role).toBe("owner"); }
    ppl.close();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The server: the map's routes, and a plugin sign-in that brings groups. Slice 3 (core's own signedIn) is not here yet, so the test's
// signedIn names the person a Google sign-in made.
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

async function boot() {
  root = mkdtempSync(join(tmpdir(), "orcie-1632s4-"));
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
    port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "Boss@Example.com", passwordLogN: 12,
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

describe("#1632 slice 4 on the server", { timeout: 60_000 }, () => {
  const MAP = { groups: [{ group: "Staff", role: "member" }, { group: "Guests", role: "viewer" }] };

  it("GET/PUT the map: second step needed, exactly {groups:[{group, role}]}, member or viewer only, unknown source 404, audited", async () => {
    const w = await boot();
    expect(await w.json(w.owner, "GET", "/api/settings/signin/acme--main/groups")).toEqual({ status: 200, body: { groups: [] } });
    expect((await w.json(w.owner, "GET", "/api/settings/signin/nope--x/groups")).status).toBe(404);
    const noTwo = await ownerSession(w.s.url, dir, false);
    // The server's two-step gate answers before the route does.
    expect(await w.json(noTwo, "PUT", "/api/settings/signin/acme--main/groups", MAP)).toEqual({ status: 403, body: { error: "2fa_required" } });
    for (const bad of [{ groups: [{ group: "Staff", role: "owner" }] }, { groups: [{ group: "", role: "member" }] }, { groups: [{ group: "A", role: "member" }, { group: "A", role: "viewer" }] },
      { groups: [{ group: "A", role: "member", extra: 1 }] }, { groups: [], more: 1 }, { groups: Array.from({ length: 201 }, (_, i) => ({ group: `g${i}`, role: "viewer" })) }, []]) {
      expect(await w.json(w.owner, "PUT", "/api/settings/signin/acme--main/groups", bad)).toMatchObject({ status: 400, body: { code: "bad_request" } });
    }
    expect((await w.json(w.owner, "PUT", "/api/settings/signin/nope--x/groups", MAP)).status).toBe(404);
    const ok = await w.json(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP);
    expect(ok.status).toBe(200);
    expect(ok.body.groups).toEqual(expect.arrayContaining(MAP.groups));
    expect((await w.json(w.owner, "GET", "/api/settings/signin/acme--main/groups")).body.groups).toHaveLength(2);
    expect((await w.audit()).some((e) => e.kind === "signin.groups" && e.detail === "acme--main 2")).toBe(true);
  });

  it("pending: the map only suggests; approving with no role takes the suggestion and is not by hand", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.person(ann)).state).toBe("pending");
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    await w.pluginSignIn(ann, ["Staff"]);
    expect((await w.person(ann)).state).toBe("pending");
    expect(((await w.json(w.owner, "GET", "/api/people/requests")).body.requests as any[]).find((r) => r.id === ann)).toMatchObject({ suggestedRole: "member" });
    expect(await w.json(w.owner, "POST", `/api/people/${ann}/approve`, {})).toMatchObject({ status: 200, body: { role: "member" } });
    expect(await w.person(ann)).not.toHaveProperty("roleByHand");
    // Approved at the suggestion, the map keeps steering: out of Staff and into Guests lowers her.
    await w.pluginSignIn(ann, ["Guests"]);
    expect(await w.person(ann)).toMatchObject({ role: "viewer", canSend: false });
    expect((await w.audit()).some((e) => e.kind === "people.role" && e.detail === `${ann} member→viewer group-map acme--main`)).toBe(true);
  });

  it("pending, then the owner empties the map: the next sign-in clears the suggestion and an approve with no role is the default (lead #7405) [automapal-orcie-be-4]", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    await w.pluginSignIn(ann, ["Staff"]);
    const card = async () => ((await w.json(w.owner, "GET", "/api/people/requests")).body.requests as any[]).find((r) => r.id === ann);
    expect(await card()).toMatchObject({ suggestedRole: "member" });
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", { groups: [] })).status).toBe(200);
    await w.pluginSignIn(ann, ["Staff"]);
    expect(await card()).not.toHaveProperty("suggestedRole");
    expect(await w.json(w.owner, "POST", `/api/people/${ann}/approve`, {})).toMatchObject({ status: 200, body: { role: "viewer" } });
  });

  it("pending, then the owner changes the map with no new sign-in: the suggestion goes at once; the same map again keeps it [automapal-orcie-be-4]", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    await w.pluginSignIn(ann, ["Staff"]);
    const card = async () => ((await w.json(w.owner, "GET", "/api/people/requests")).body.requests as any[]).find((r) => r.id === ann);
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    expect(await card()).toMatchObject({ suggestedRole: "member" });
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", { groups: [] })).status).toBe(200);
    expect(await card()).not.toHaveProperty("suggestedRole");
    expect(await w.json(w.owner, "POST", `/api/people/${ann}/approve`, {})).toMatchObject({ status: 200, body: { role: "viewer" } });
  });

  it("approved: groups raise and lower; no groups field leaves the role; no mapped group falls back to the approval role", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.api(w.owner, "POST", `/api/people/${ann}/approve`, {})).status).toBe(200);
    expect((await w.person(ann)).role).toBe("viewer");
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    await w.pluginSignIn(ann, ["Guests", "Staff"]);
    expect((await w.person(ann)).role).toBe("member");
    await w.pluginSignIn(ann);
    expect((await w.person(ann)).role).toBe("member");
    await w.pluginSignIn(ann, ["Other"]);
    expect((await w.person(ann)).role).toBe("viewer");
    const kinds = (await w.audit()).filter((e) => e.kind === "people.role").map((e) => e.detail);
    expect(kinds).toEqual(expect.arrayContaining([`${ann} viewer→member group-map acme--main`, `${ann} member→viewer group-map acme--main`]));
  });

  it("a role set by hand stays until the owner hands it back; an owner is never changed", async () => {
    const w = await boot();
    const ann = await w.stranger("sub-ann", "ann@acme.example");
    expect((await w.api(w.owner, "POST", `/api/people/${ann}/approve`, {})).status).toBe(200);
    expect((await w.api(w.owner, "PUT", "/api/settings/signin/acme--main/groups", MAP)).status).toBe(200);
    expect((await w.api(w.owner, "PUT", `/api/people/${ann}/access`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    expect(await w.person(ann)).toMatchObject({ role: "member", roleByHand: true });
    await w.pluginSignIn(ann, ["Guests"]);
    expect((await w.person(ann)).role).toBe("member");
    expect(await w.json(w.owner, "DELETE", `/api/people/${ann}/role-by-hand`)).toEqual({ status: 200, body: { id: ann, role: "member", roleByHand: false } });
    expect(await w.person(ann)).not.toHaveProperty("roleByHand");
    expect((await w.audit()).some((e) => e.kind === "people.role" && e.detail === `${ann} by-hand cleared`)).toBe(true);
    await w.pluginSignIn(ann, ["Guests"]);
    expect((await w.person(ann)).role).toBe("viewer");
    const boss = ((await w.json(w.owner, "GET", "/api/people")).body.people as any[]).find((p) => p.role === "owner");
    expect((await w.json(w.owner, "DELETE", `/api/people/${boss.id}/role-by-hand`)).status).toBe(404);
    await w.pluginSignIn(boss.id, ["Guests"]);
    expect((await w.person(boss.id)).role).toBe("owner");
  });
});
