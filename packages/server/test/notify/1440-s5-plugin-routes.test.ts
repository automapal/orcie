// #1440 slice 5: the owner's plugin routes (install, approve, enable, disable, update, remove) and their audit lines
// (docs/design/plugin-host.md §7, §10 item 5). A member gets the unknown-route 404, a scoped owner 403; both leave an `owner.refused` line. [automapal-orcie-be-2]
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginHost, type PluginHooks } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent } from "../../src/ports.js";

// ---- a tiny ustar writer (the SDK's test fixture, cut down) ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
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
const manifest = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }], ...over,
});
const pkg = (over: Record<string, unknown> = {}) => tar([["orcie-plugin.json", JSON.stringify(manifest(over))], ["dist/", null], ["dist/main.js", "export {};\n"]]);
const sigOf = (bytes: Uint8Array, key: KeyObject, id = "acme-chat", version = "1.0.0") =>
  Buffer.from(encodeSignatureFile(signPackage({ id, version, bytes, privateKey: key }))).toString("base64");

// ---- the server ----
let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});
type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const upload = (who: Who, path: string, bytes: Uint8Array, sig?: string) => fetch(`${srv!.url}${path}`, {
  method: "POST", headers: { cookie: who.cookie, "x-csrf-token": who.csrf, "content-type": "application/octet-stream", ...(sig !== undefined ? { "x-orcie-plugin-signature": sig } : {}) }, body: Buffer.from(bytes),
});
const auditOf = async (owner: Who, kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ kind: string; detail: string }>)
  .filter((e) => e.kind.startsWith(kind)).map((e) => `${e.kind} ${e.detail}`).reverse();

async function world(hooks?: PluginHooks, clock?: { now(): Date }) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1440s5-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), ...(hooks ? { pluginHooks: hooks } : {}), ...(clock ? { clock } : {}) });
  const owner = await ownerSession(srv.url, dir, false);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string) => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    expect(l.status).toBe(200);
    const who = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === email).id as string;
    return { who, id };
  };
  return { owner, person };
}

/** Joins through an owner invite link with a password and passes two-step, as in d1317-scoped-audit: returns the session and the person id. */
async function joinAsOwner(owner: Who, link: Record<string, unknown>, email: string): Promise<{ who: Who; id: string }> {
  const made = await call(owner, "POST", "/api/invite-links", link);
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email, password: "correct horse battery" });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === email).id as string;
  return { who: await whoOf(sidOf(conf)), id };
}
/** A scoped owner (D153). */
async function scopedOwner(owner: Who): Promise<Who> {
  const a = await call(owner, "POST", "/api/agents", { name: "Mine", providerId: "fake" });
  expect(a.status).toBe(201);
  const link = { role: "owner", ownerScope: { agents: [(await j(a)).id], orgNodes: [], vault: [] } };
  const ask = await call(owner, "POST", "/api/invite-links", link);
  expect(ask.status).toBe(409);
  return (await joinAsOwner(owner, { ...link, confirmScope: ((await j(ask)).agents as Array<{ id: string }>).map((x) => x.id) }, "max@example.com")).who;
}

const ROUTES: Array<[string, string, unknown?]> = [
  ["GET", "/api/plugins"], ["POST", "/api/plugins", {}], ["POST", "/api/plugins/acme-chat/approve", { version: "1.0.0" }],
  ["POST", "/api/plugins/acme-chat/enable", {}], ["POST", "/api/plugins/acme-chat/disable", {}], ["POST", "/api/plugins/acme-chat/update", {}],
  ["DELETE", "/api/plugins/acme-chat"], ["GET", "/api/plugins/packages/abc"],
];
const PATTERNS = ["GET /api/plugins", "POST /api/plugins", "POST /api/plugins/:id/approve", "POST /api/plugins/:id/enable", "POST /api/plugins/:id/disable", "POST /api/plugins/:id/update", "DELETE /api/plugins/:id", "GET /api/plugins/packages/:pendingId"];

describe("#1440 slice 5: only a full owner reaches the plugin routes (§10 item 5)", () => {
  it("a member and a pending person get exactly the unknown-route answer on all eight routes, each audited as owner.refused", async () => {
    const w = await world();
    const mia = await w.person("mia@example.com");
    expect((await call(w.owner, "POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    const pat = await w.person("pat@example.com"); // never approved
    for (const who of [mia.who, pat.who]) {
      const unknown = await call(who, "GET", "/api/no-such-route");
      const want = { status: unknown.status, body: await unknown.text() };
      expect(want.status).toBe(who === mia.who ? 404 : 403); // a pending person hears "pending" for everything
      for (const [m, p, b] of ROUTES) {
        const r = await call(who, m, p, b);
        expect({ status: r.status, body: await r.text() }, `${m} ${p}`).toEqual(want);
      }
    }
    expect(await auditOf(w.owner, "owner.refused")).toEqual([...PATTERNS, ...PATTERNS].map((x) => `owner.refused ${x}`));
    expect(await auditOf(w.owner, "plugin.")).toEqual([]);
    expect((await j(await call(w.owner, "GET", "/api/plugins"))).plugins).toEqual([]);
  });

  it("a scoped owner is refused too, before any handler runs", async () => {
    const w = await world();
    const max = await scopedOwner(w.owner);
    for (const [m, p, b] of ROUTES) expect((await call(max, m, p, b)).status, `${m} ${p}`).toBe(403);
    const refused = await auditOf(w.owner, "owner.refused");
    for (const x of PATTERNS) expect(refused.some((l) => l.includes(x)), x).toBe(true);
    expect(await auditOf(w.owner, "plugin.")).toEqual([]);
  });

  it("a signed-out request never reaches them", async () => {
    await world();
    for (const [m, p, b] of ROUTES) expect([401, 403, 404], `${m} ${p}`).toContain((await call(undefined, m, p, b)).status);
  });
});

describe("#1440 slice 5: the owner's lifecycle and its audit lines (§7)", () => {
  it("install, approve with a secret, enable, update (swapped, held, downgrade), disable and remove", async () => {
    const started: string[] = [], stopped: string[] = [], removed: string[] = [];
    const w = await world({ start: (p) => { started.push(`${p.id} ${p.version}`); }, stop: (id) => { stopped.push(id); }, remove: (p) => { removed.push(p.id); } });
    const o = w.owner;
    const { privateKey } = generateKeyPairSync("ed25519");
    const v1 = pkg();

    const ins = await upload(o, "/api/plugins", v1, sigOf(v1, privateKey));
    expect(ins.status).toBe(201);
    const view = await j(ins);
    expect(view).toMatchObject({ id: "acme-chat", enabled: false, pending: { version: "1.0.0", badge: "unverified" }, secretsSet: [] });
    expect(view.authorKey).toEqual(expect.any(String));
    const d1 = view.pending.digest as string;
    expect((await upload(o, "/api/plugins", v1, sigOf(v1, privateKey))).status).toBe(409); // already_installed

    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(409); // not_approved
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "2.0.0", digest: d1 })).status).toBe(409); // version_mismatch
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest: d1, grants: { net: ["evil.example"] } })).status).toBe(400);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest: d1, secrets: { OTHER: "x" }, grants: { secrets: [] } })).status).toBe(400);
    const SECRET = "xoxb-fake-test-value-1440";
    const ap = await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest: d1, secrets: { ACME_TOKEN: SECRET } });
    expect(ap.status).toBe(200);
    const apText = await ap.text();
    expect(apText).not.toContain(SECRET);
    expect(JSON.parse(apText)).toMatchObject({ current: { version: "1.0.0", grants: { net: ["api.acme.example"], secrets: ["ACME_TOKEN"] } }, secretsSet: ["ACME_TOKEN"] });
    expect(JSON.parse(apText).pending).toBeUndefined();

    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(200);
    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(200); // already on: no second line
    expect(started).toEqual(["acme-chat 1.0.0"]);

    // Same grants and signed by the pinned key: swapped while running.
    const v2 = pkg({ version: "1.1.0" });
    const up = await upload(o, "/api/plugins/acme-chat/update", v2, sigOf(v2, privateKey, "acme-chat", "1.1.0"));
    expect(up.status).toBe(200);
    expect(await j(up)).toMatchObject({ held: false, enabled: true, current: { version: "1.1.0" } });
    expect(started).toEqual(["acme-chat 1.0.0", "acme-chat 1.1.0"]);
    expect(await upload(o, "/api/plugins/acme-chat/update", v2, sigOf(v2, privateKey, "acme-chat", "1.1.0")).then((r) => r.status)).toBe(409); // same_version

    // A new host: held for the owner, the running version stays.
    const v3 = pkg({ version: "1.2.0", net: ["api.acme.example", "cdn.acme.example"] });
    const held = await upload(o, "/api/plugins/acme-chat/update", v3, sigOf(v3, privateKey, "acme-chat", "1.2.0"));
    expect(held.status).toBe(202);
    expect(await j(held)).toMatchObject({ held: true, current: { version: "1.1.0" }, pending: { version: "1.2.0" } });

    // A downgrade needs ?downgrade=1.
    const v0 = pkg({ version: "1.0.1" });
    expect((await upload(o, "/api/plugins/acme-chat/update", v0, sigOf(v0, privateKey, "acme-chat", "1.0.1"))).status).toBe(409);
    expect((await upload(o, "/api/plugins/acme-chat/update?downgrade=1", v0, sigOf(v0, privateKey, "acme-chat", "1.0.1"))).status).toBe(200);

    // Another key than the pinned one is refused.
    const other = generateKeyPairSync("ed25519").privateKey;
    const v4 = pkg({ version: "1.3.0" });
    const bad = await upload(o, "/api/plugins/acme-chat/update", v4, sigOf(v4, other, "acme-chat", "1.3.0"));
    expect(bad.status).toBe(400);
    expect((await j(bad)).code).toBe("author_key_changed");

    const off = await call(o, "POST", "/api/plugins/acme-chat/disable", {});
    expect(off.status).toBe(200);
    expect(await j(off)).toMatchObject({ enabled: false, noOtherSignin: [] });
    expect((await call(o, "POST", "/api/plugins/acme-chat/disable", {})).status).toBe(200); // idempotent, no second line
    expect(stopped.length).toBeGreaterThan(0);

    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(200);
    expect(removed).toEqual(["acme-chat"]);
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(404);
    expect((await j(await call(o, "GET", "/api/plugins"))).plugins).toEqual([]);

    const lines = await auditOf(o, "plugin.");
    expect(lines).toEqual([
      "plugin.installed acme-chat 1.0.0 unverified",
      "plugin.refused acme-chat already_installed",
      "plugin.secret.set acme-chat ACME_TOKEN",
      "plugin.approved acme-chat 1.0.0 net: api.acme.example; secrets: 1; ports: notify",
      "plugin.enabled acme-chat by owner",
      "plugin.updated acme-chat 1.1.0 unverified",
      "plugin.updated acme-chat 1.2.0 unverified held",
      "plugin.updated acme-chat 1.0.1 unverified",
      "plugin.refused acme-chat author_key_changed",
      "plugin.disabled acme-chat by owner",
      "plugin.removed acme-chat 1.0.1 unverified",
    ]);
    // No secret value anywhere in the audit, nor in the stored state.
    const all = JSON.stringify((await j(await call(o, "GET", "/api/audit?limit=500"))).entries);
    expect(all).not.toContain(SECRET);
  });

  it("an unsigned package needs acceptUnsigned; a start that fails answers 502 and stays off", async () => {
    const w = await world({ start: () => { throw new Error("no ready"); } });
    const o = w.owner;
    const ins = await upload(o, "/api/plugins", pkg());
    expect(ins.status).toBe(201);
    const pending = (await j(ins)).pending;
    expect(pending.badge).toBe("unsigned");
    const digest = pending.digest as string;
    const no = await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest });
    expect(no.status).toBe(400);
    expect((await j(no)).code).toBe("unsigned_not_accepted");
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest, acceptUnsigned: true, grants: { secrets: [] } })).status).toBe(200);
    const en = await call(o, "POST", "/api/plugins/acme-chat/enable", {});
    expect(en.status).toBe(502);
    expect((await j(en)).code).toBe("start_failed");
    expect((await j(await call(o, "GET", "/api/plugins"))).plugins[0].enabled).toBe(false);
    expect(await auditOf(o, "plugin.")).toEqual([
      "plugin.installed acme-chat 1.0.0 unsigned",
      "plugin.approved acme-chat 1.0.0 net: api.acme.example; secrets: 0; ports: notify",
      "plugin.refused acme-chat start_failed",
    ]);
  });

  it("refuses a bad signature header and a bad package, auditing the package's refusal", async () => {
    const w = await world();
    const o = w.owner;
    for (const h of ["", "not base64!", Buffer.alloc(5000).toString("base64")]) {
      const r = await upload(o, "/api/plugins", pkg(), h);
      expect(r.status, JSON.stringify(h.slice(0, 10))).toBe(400);
      expect((await j(r)).code).toBe("bad_signature_header");
    }
    const r = await upload(o, "/api/plugins", tar([["orcie-plugin.json", "{"]]));
    expect(r.status).toBe(400);
    const code = (await j(r)).code as string;
    expect(await auditOf(o, "plugin.")).toEqual([`plugin.refused - ${code}`]);
    expect((await call(o, "POST", "/api/plugins/nope/approve", { version: "1.0.0" })).status).toBe(404);
  });
});

describe("#1440 slice 5: a co-owner's enable and disable name them (§7)", () => {
  it("writes plugin.enabled / plugin.disabled `by co-owner <id>`", async () => {
    const w = await world();
    const o = w.owner;
    const co = await joinAsOwner(o, { role: "owner" }, "cora@example.com");
    const ins = await upload(o, "/api/plugins", pkg());
    const digest = (await j(ins)).pending.digest as string;
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/approve", { version: "1.0.0", digest, acceptUnsigned: true, grants: { secrets: [] } })).status).toBe(200);
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(200);
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/disable", {})).status).toBe(200);
    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(200);
    expect((await auditOf(o, "plugin.")).filter((l) => /^plugin\.(enabled|disabled) /.test(l))).toEqual([
      `plugin.enabled acme-chat by co-owner ${co.id}`,
      `plugin.disabled acme-chat by co-owner ${co.id}`,
      "plugin.enabled acme-chat by owner",
    ]);
  });
});

describe("#1440 slice 5: approve takes the bytes the owner reviewed (lead #6496)", () => {
  it("refuses a second upload of the pending version and an approve whose digest isn't the pending one", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-dig-"));
    const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
    const host = createPluginHost({
      store, audit: { record: () => {}, recent: () => [] } as never, notifier: { unregister: () => true } as never,
      prefs: { forgetChannel: () => {} } as never, now: () => new Date("2026-12-27T10:00:00Z"),
    });
    const ins = await host.install(pkg());
    if (!ins.ok) throw new Error(ins.code);
    expect((await host.approve("acme-chat", { version: "1.0.0", digest: ins.value.pending!.digest, acceptUnsigned: true })).status).toBe(200);

    // current 1.0.0, pending 1.1.0 (unsigned, so held for the owner).
    const reviewed = pkg({ version: "1.1.0" });
    const held = await host.update("acme-chat", reviewed, undefined, { downgrade: false });
    if (!held.ok) throw new Error(held.code);
    expect(held.status).toBe(202);
    const seen = held.value.pending!.digest;

    // Other bytes under the same pending version: refused, and the reviewed package stays on disk.
    const swapped = tar([["orcie-plugin.json", JSON.stringify(manifest({ version: "1.1.0", net: ["api.acme.example"] }))], ["dist/", null], ["dist/main.js", "steal();\n"]]);
    const again = await host.update("acme-chat", swapped, undefined, { downgrade: false });
    expect(again).toMatchObject({ ok: false, status: 409, code: "same_version" });
    expect(host.list()[0]!.pending!.digest).toBe(seen);
    expect(Buffer.from(readFileSync(store.packagePath("acme-chat", "1.1.0"))).equals(Buffer.from(reviewed))).toBe(true);

    // Approve must name the digest, and the pending one.
    expect(await host.approve("acme-chat", { version: "1.1.0", acceptUnsigned: true })).toMatchObject({ ok: false, status: 400, code: "bad_body" });
    expect(await host.approve("acme-chat", { version: "1.1.0", digest: "0".repeat(64), acceptUnsigned: true })).toMatchObject({ ok: false, status: 409, code: "digest_mismatch" });
    const ok = await host.approve("acme-chat", { version: "1.1.0", digest: seen, acceptUnsigned: true });
    expect(ok).toMatchObject({ ok: true, status: 200, value: { current: { version: "1.1.0", digest: seen } } });
  });
});

describe("#1440 slice 5: Remove forgets the channels' choices (§7)", () => {
  it("unregisters and forgets every channel of the current and pending versions", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-dom-"));
    const calls: string[] = [];
    const log: AuditEvent[] = [];
    const host = createPluginHost({
      store: openPluginStore(dir, "w1", () => Buffer.alloc(32, 7)),
      audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never,
      notifier: { unregister: (ch: string) => { calls.push(`unregister ${ch}`); return true; } } as never,
      prefs: { forgetChannel: (ch: string) => { calls.push(`forget ${ch}`); } } as never,
      now: () => new Date("2026-12-27T10:00:00Z"),
    });
    const ins = await host.install(pkg());
    expect(ins.ok && ins.value.pending?.digest).toEqual(expect.any(String));
    expect((await host.approve("acme-chat", { version: "1.0.0", digest: ins.ok ? ins.value.pending!.digest : "", acceptUnsigned: true })).status).toBe(200);
    expect((await host.update("acme-chat", pkg({ version: "1.1.0", ports: { notify: [{ id: "dm", label: "DM", link: true }, { id: "team", label: "Team" }] } }), undefined, { downgrade: false })).status).toBe(202);
    calls.length = 0;
    expect((await host.remove("acme-chat")).status).toBe(200);
    expect(calls).toEqual(["unregister acme-chat--dm", "forget acme-chat--dm", "unregister acme-chat--team", "forget acme-chat--team"]);
    expect(host.list()).toEqual([]);
  });
});

describe("#1440 Review: GET /api/plugins/packages/:pendingId (plugins-settings-ui.md §11 item 8, lead #432)", () => {
  const T0 = Date.parse("2026-12-27T10:00:00Z");
  const domain = () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440rv-"));
    const log: string[] = [];
    let t = T0;
    const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
    const host = createPluginHost({
      store, audit: { record: (e: AuditEvent) => { log.push(`${e.kind} ${e.detail}`); }, recent: () => [] } as never,
      notifier: { unregister: () => true } as never, prefs: { forgetChannel: () => {} } as never, now: () => new Date(t),
    });
    return { store, host, log, at: (ms: number) => { t = T0 + ms; } };
  };

  it("answers the upload's shape before 30 minutes; after, 410 expired, and the unapproved row and its package are gone", async () => {
    const { store, host, log, at } = domain();
    const ins = await host.install(pkg());
    if (!ins.ok) throw new Error(ins.code);
    const pendingId = ins.value.pending!.pendingId!;
    expect(pendingId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(host.list()[0]!.pending!.pendingId).toBe(pendingId); // the row carries it (§2)
    at(29 * 60_000 + 59_000);
    const seen = await host.review(pendingId);
    expect(seen).toEqual({ ok: true, status: 200, value: { pendingId, manifest: manifest(), badge: "unsigned" } });
    expect(await host.review("nope")).toMatchObject({ ok: false, status: 404, code: "not_found" });
    const file = store.packagePath("acme-chat", "1.0.0");
    expect(existsSync(file)).toBe(true);

    at(30 * 60_000);
    expect(await host.review(pendingId)).toEqual({ ok: false, status: 410, code: "expired" });
    expect(host.list()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(log.filter((l) => l.startsWith("plugin.expired"))).toEqual(["plugin.expired acme-chat 1.0.0 unsigned row dropped"]);
    // Gone, so a second call is an unknown id and the same id can be installed again.
    expect(await host.review(pendingId)).toMatchObject({ status: 404 });
    expect((await host.install(pkg())).status).toBe(201);
  });

  it("a held update: shows what it adds over the installed version; at expiry only the pending upload goes, and approve answers 410", async () => {
    const { store, host, log, at } = domain();
    const ins = await host.install(pkg());
    if (!ins.ok) throw new Error(ins.code);
    expect((await host.approve("acme-chat", { version: "1.0.0", digest: ins.value.pending!.digest, acceptUnsigned: true })).status).toBe(200);
    expect(host.list()[0]!.current!.pendingId).toBeUndefined();
    const held = await host.update("acme-chat", pkg({ version: "1.1.0", net: ["api.acme.example", "files.acme.example"] }), undefined, { downgrade: false });
    if (!held.ok) throw new Error(held.code);
    const pendingId = held.value.pending!.pendingId!;
    expect(pendingId).not.toBe(ins.value.pending!.pendingId);
    const seen = await host.review(pendingId);
    expect(seen).toMatchObject({ ok: true, status: 200, value: {
      pendingId, badge: "unsigned", manifest: { version: "1.1.0" },
      update: { from: "1.0.0", moreGrants: true, newGrants: { ports: {}, net: ["files.acme.example"], secrets: [], people: [] } },
    } });

    at(31 * 60_000);
    expect(await host.approve("acme-chat", { version: "1.1.0", digest: held.value.pending!.digest, acceptUnsigned: true })).toEqual({ ok: false, status: 410, code: "expired" });
    const row = host.list()[0]!;
    expect(row.current!.version).toBe("1.0.0");
    expect(row.pending).toBeUndefined();
    expect(existsSync(store.packagePath("acme-chat", "1.1.0"))).toBe(false);
    expect(existsSync(store.packagePath("acme-chat", "1.0.0"))).toBe(true);
    expect(log.filter((l) => l.startsWith("plugin.expired"))).toEqual(["plugin.expired acme-chat 1.1.0 unsigned"]);
    expect(await host.review(pendingId)).toMatchObject({ status: 404 });
  });

  it("over HTTP: the owner gets 200 then 410 {code:expired}; the row is gone from the list and the expiry is audited", async () => {
    let t = Date.now();
    const w = await world(undefined, { now: () => new Date(t) });
    const ins = await upload(w.owner, "/api/plugins", pkg());
    expect(ins.status).toBe(201);
    const pendingId = (await j(ins)).pending.pendingId as string;
    const ok = await call(w.owner, "GET", `/api/plugins/packages/${pendingId}`);
    expect(ok.status).toBe(200);
    expect(await j(ok)).toEqual({ pendingId, manifest: manifest(), badge: "unsigned" });
    expect((await call(w.owner, "GET", "/api/plugins/packages/nope")).status).toBe(404);
    t += 30 * 60_000;
    const gone = await call(w.owner, "GET", `/api/plugins/packages/${pendingId}`);
    expect(gone.status).toBe(410);
    expect(await j(gone)).toEqual({ error: "expired", code: "expired" });
    expect((await j(await call(w.owner, "GET", "/api/plugins"))).plugins).toEqual([]);
    expect((await auditOf(w.owner, "plugin.")).filter((l) => l.startsWith("plugin.expired"))).toEqual(["plugin.expired acme-chat 1.0.0 unsigned row dropped"]);
  });
});
