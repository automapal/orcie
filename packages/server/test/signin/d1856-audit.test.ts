// #1856 acceptance audit (board #232 Q36) [automapal-orcie-fe-3]: one test per criterion of #1856 (disabling a plugin publishes
// policy.changed to its sign-in group holders and drops the queued work only those groups allowed, as removing it does; enabling
// it again publishes policy.changed again; people without those groups get nothing), run against main. The fix is in server.ts
// (POST /api/plugins/:id/disable and /enable wrap the change in watchGroups, #1850 and #1865). Helpers are copied from
// 1672-group-loss.test.ts (be-2's), not shared.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";
import { openSqlitePolicies } from "../../src/adapters/sqlite-policies.js";

let dir = "";
let root = "";
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [root, dir]) if (d) rmSync(d, { recursive: true, force: true }); root = dir = ""; });
const T0 = new Date(Date.UTC(2026, 11, 31, 10, 0));
const ROOT = join(__dirname, "../../../..");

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


/**
 * A server with the uploaded, approved acme plugin (sign-in slot "main"); room X with echo that only `acme--main:eng` rows open;
 * ann holds that group; zed reaches X by a direct room grant and holds no acme group. Echo is paused with `queue`'s posts queued.
 */
async function world(queue: ReadonlyArray<"ann" | "zed">) {
  root = mkdtempSync(join(tmpdir(), "orcie-d1856-"));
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
  const st = openSqliteSigninSources(dir, "default"); st.setSigninGroups("acme--main", ann.id, ["eng"], T0); st.close();
  await x.pause();
  // Echo answers a queued run from its newest post, so each test queues only what it checks (mutation-checked: skipping lost()).
  for (const [who, i] of queue.map((q, i) => [q, i] as const)) expect((await x.post(who === "ann" ? ann : zed, `from ${who}`, `q${i}`)).status).toBe(201);
  await srv.idle();
  const a = await stream(url, ann), z = await stream(url, zed), ow = await stream(url, o);
  const stop = () => { a.stop(); z.stop(); ow.stop(); };
  return { url, o, call, ann, zed, x, a, z, ow, stop };
}
const changed = (s: { of: (t: string) => any[] }) => s.of("policy.changed");

describe("#1856 acceptance audit", { timeout: 60_000 }, () => {
  it("1. disabling: the holder's open page gets policy.changed for them within 5 s, and their next post is refused", async () => {
    const w = await world(["ann"]);
    try {
      expect(changed(w.a)).toEqual([]);
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      expect(await within(5000, () => changed(w.a).length > 0)).toBeLessThan(5000);
      expect(changed(w.a)).toHaveLength(1);
      expect(changed(w.a)[0]).toMatchObject({ type: "policy.changed", personId: w.ann.id });
      expect(typeof changed(w.a)[0].version).toBe("number");
      expect([403, 404]).toContain((await w.x.post(w.ann, "again", "q3")).status);
    } finally { w.stop(); }
  });

  it("2. disabling: the holder's queued work that only the group allowed is dropped; echo never answers it", async () => {
    const w = await world(["ann"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      await within(5000, () => changed(w.a).length > 0);
    } finally { w.stop(); }
    await w.x.resume();
    expect(await w.x.echoed()).not.toContain("from ann");
    expect((await w.x.post(w.zed, "zed after", "z9")).status).toBe(201); // echo runs again: the drop, not a stuck agent
    await srv!.idle();
    expect(await w.x.echoed()).toContain("zed after");
  });

  it.fails("2b. GAP: a group-only post queued after someone else's post is still answered once the plugin is off (d1659 §9 drops only the front run; remove does the same)", async () => {
    const w = await world(["zed", "ann"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      await within(5000, () => changed(w.a).length > 0);
    } finally { w.stop(); }
    await w.x.resume();
    expect(await w.x.echoed()).not.toContain("from ann");
  });

  it.each([["disable", "POST", "/api/plugins/acme/disable", 200], ["remove", "DELETE", "/api/plugins/acme", 204]] as const)(
    "3. %s: the same outcome as the other (one policy.changed for the holder, none for others, the group-only post dropped)", async (_w, method, path, code) => {
      const w = await world(["ann"]);
      try {
        expect((await w.call(method, path)).status).toBe(code);
        expect(await within(5000, () => changed(w.a).length > 0)).toBeLessThan(5000);
        await within(300, () => false);
        expect(changed(w.a).map((e) => e.personId)).toEqual([w.ann.id]);
        expect(changed(w.z)).toEqual([]);
      } finally { w.stop(); }
      await w.x.resume();
      expect(await w.x.echoed()).not.toContain("from ann");
    });

  it("4. enabling again publishes policy.changed for the holder again, within 5 s", async () => {
    const w = await world(["ann"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      expect(await within(5000, () => changed(w.a).length === 1)).toBeLessThan(5000);
      expect((await w.call("POST", "/api/plugins/acme/enable")).status).toBe(200);
      expect(await within(5000, () => changed(w.a).length === 2)).toBeLessThan(5000);
      expect(changed(w.a)[1]).toMatchObject({ personId: w.ann.id });
      expect(changed(w.a)[1].version).toBeGreaterThanOrEqual(changed(w.a)[0].version);
    } finally { w.stop(); }
  });

  it("4b. after enabling, the group counts again: the holder can post in X once more", async () => {
    const w = await world(["ann"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      expect([403, 404]).toContain((await w.x.post(w.ann, "off", "q3")).status);
      expect((await w.call("POST", "/api/plugins/acme/enable")).status).toBe(200);
      await within(5000, () => changed(w.a).length === 2);
      // The slot may need a moment to come back up after the process restarts.
      let status = 0;
      await within(5000, () => status === 201 || (void w.x.post(w.ann, "on", `q4-${Date.now()}`).then((r) => { status = r.status; }), false));
      expect(status).toBe(201);
    } finally { w.stop(); }
  });

  it("5. people without those groups get nothing: zed hears no policy.changed on disable or enable, no event names zed, and zed's queued post is answered", async () => {
    const w = await world(["zed"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      await within(5000, () => changed(w.a).length === 1);
      expect((await w.call("POST", "/api/plugins/acme/enable")).status).toBe(200);
      await within(5000, () => changed(w.a).length === 2);
      await within(300, () => false);
      expect(changed(w.z)).toEqual([]);
      expect(changed(w.ow).some((e) => e.personId === w.zed.id)).toBe(false);
    } finally { w.stop(); }
    await w.x.resume();
    expect(await w.x.echoed()).toContain("from zed");
  });

  it("5b. a second disable of a plugin already off changes no groups, so it publishes nothing", async () => {
    const w = await world(["ann"]);
    try {
      expect((await w.call("POST", "/api/plugins/acme/disable")).status).toBe(200);
      await within(5000, () => changed(w.a).length === 1);
      await w.call("POST", "/api/plugins/acme/disable");
      await within(400, () => false);
      expect(changed(w.a)).toHaveLength(1);
      expect(changed(w.z)).toEqual([]);
    } finally { w.stop(); }
  });

  it("6. tests exist: disable then enable, and disable beside remove, in 1672-group-loss", () => {
    const t = readFileSync(join(ROOT, "packages/server/test/signin/1672-group-loss.test.ts"), "utf8");
    expect(t).toMatch(/"turning off", "POST", "\/api\/plugins\/acme\/disable"/);
    expect(t).toMatch(/\/api\/plugins\/acme\/enable/);
    expect(t).toMatch(/#1856/);
    expect(existsSync(join(ROOT, "packages/server/test/signin/d1856-audit.test.ts"))).toBe(true);
  });
});
