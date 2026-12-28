// #1440 slice 5: the owner's plugin routes as plugins-settings-ui.md §8 has them (upload, pending, approve, enable, disable, remove,
// secrets, audit) and their audit lines (plugin-host.md §7, §10 item 5). A member gets the unknown-route 404, a scoped owner 403;
// both leave an `owner.refused` line. Every change but Disable needs two-step passed. [automapal-orcie-be-2]
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginHost, type PluginHooks } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { PLUGIN_LIMITS } from "@orcie/contract";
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
  Buffer.from(encodeSignatureFile(signPackage({ id, version, bytes, privateKey: key })));

// ---- the server ----
let dir = "", keyDir = "", srv: RunningServer | undefined, token = "";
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
/** The web's upload (§8): multipart `file` and an optional `sig`. */
const upload = (who: Who, bytes: Uint8Array, sig?: Uint8Array) => {
  const fd = new FormData();
  fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
  if (sig !== undefined) fd.append("sig", new Blob([sig as Uint8Array<ArrayBuffer>]), "plugin.sig");
  return fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: who.cookie, "x-csrf-token": who.csrf }, body: fd });
};
const auditOf = async (owner: Who, kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ kind: string; detail: string }>)
  .filter((e) => e.kind.startsWith(kind)).map((e) => `${e.kind} ${e.detail}`).reverse();
const advance = async (ms: number) => {
  const r = await fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ advanceMs: ms }) });
  expect(r.status).toBe(200);
};
const list = async (who: Who) => j(await call(who, "GET", "/api/plugins"));

// [automapal-orcie-be-4] #7069: joinAsOwner signs up with a password. At the production cost (logN 17, ~128MB per hash) those
// tests timed out under whole-suite load; a cheaper cost, as d109-password and cloud-wiring use, keeps them fast. No test here is about the hash.
const CHEAP_LOGN = 12;

async function world(hooks?: PluginHooks, enroll = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1440s5-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", passwordLogN: CHEAP_LOGN, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), ...(hooks ? { pluginHooks: hooks } : {}) });
  const owner = await ownerSession(srv.url, dir, enroll);
  token = readFileSync(join(dir, "service-token"), "utf8").trim();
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
  ["GET", "/api/plugins"], ["GET", "/api/plugins/acme-chat/audit"], ["POST", "/api/plugins/packages", {}],
  ["GET", "/api/plugins/packages/abc"], ["DELETE", "/api/plugins/packages/abc"],
  ["POST", "/api/plugins/acme-chat/approve", { pendingId: "x" }], ["POST", "/api/plugins/acme-chat/enable", {}], ["POST", "/api/plugins/acme-chat/disable", {}],
  ["DELETE", "/api/plugins/acme-chat"], ["PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: "x" }], ["DELETE", "/api/plugins/acme-chat/secrets/ACME_TOKEN"],
];
const PATTERNS = [
  "GET /api/plugins", "GET /api/plugins/:id/audit", "POST /api/plugins/packages", "GET /api/plugins/packages/:pendingId", "DELETE /api/plugins/packages/:pendingId",
  "POST /api/plugins/:id/approve", "POST /api/plugins/:id/enable", "POST /api/plugins/:id/disable", "DELETE /api/plugins/:id",
  "PUT /api/plugins/:id/secrets/:name", "DELETE /api/plugins/:id/secrets/:name",
];

describe("#1440 slice 5: only a full owner reaches the plugin routes (§10 item 5)", () => {
  it("a member and a pending person get exactly the unknown-route answer on every route, each audited as owner.refused", async () => {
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
    expect(await list(w.owner)).toEqual({ docker: true, plugins: [] });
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

describe("#1440 slice 5: the owner's lifecycle and its audit lines (§7, §8)", () => {
  it("upload, approve with a secret, enable, update (swapped, held, downgrade), secrets, disable and remove", async () => {
    const started: string[] = [], stopped: string[] = [], removed: string[] = [];
    const w = await world({ start: (p) => { started.push(`${p.id} ${p.version}`); }, stop: (id) => { stopped.push(id); }, remove: (p) => { removed.push(p.id); } });
    const o = w.owner;
    const { privateKey } = generateKeyPairSync("ed25519");
    const v1 = pkg();

    const ins = await upload(o, v1, sigOf(v1, privateKey));
    expect(ins.status).toBe(201);
    const view = await j(ins);
    expect(view).toEqual({ pendingId: expect.any(String), manifest: manifest(), badge: "unverified" });
    const p1 = view.pendingId as string;
    expect(await j(await call(o, "GET", `/api/plugins/packages/${p1}`))).toEqual(view);
    expect(await list(o)).toMatchObject({ docker: true, plugins: [{ id: "acme-chat", version: "1.0.0", state: "unapproved", pendingId: p1, badge: "unverified" }] });

    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(409); // not_approved
    const stale = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: "not-the-one" });
    expect(stale.status).toBe(410);
    expect(await j(stale)).toEqual({ error: "expired", code: "expired" });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: p1, grants: { net: ["evil.example"] } })).status).toBe(400);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: p1, secrets: { OTHER: "x" }, grants: { secrets: [] } })).status).toBe(400);
    const SECRET = "xoxb-fake-test-value-1440";
    const ap = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: p1, secrets: { ACME_TOKEN: SECRET } });
    expect(ap.status).toBe(200);
    const apText = await ap.text();
    expect(apText).not.toContain(SECRET);
    const row = JSON.parse(apText);
    expect(row).toMatchObject({
      id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", badge: "unverified", state: "starting", signInOnly: 0,
      grants: { net: ["api.acme.example"], secrets: ["ACME_TOKEN"] },
      slots: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"], set: true, setAt: expect.any(String) }],
    });
    expect(row.pendingId).toBeUndefined();
    expect(row.held).toBeUndefined();
    expect(started).toEqual(["acme-chat 1.0.0"]); // a first approve turns it on

    const en = await call(o, "POST", "/api/plugins/acme-chat/enable", {});
    expect(en.status).toBe(200); // already on: no second line
    expect(await j(en)).toMatchObject({ id: "acme-chat", state: "starting" });
    expect(started).toEqual(["acme-chat 1.0.0"]);

    // Same grants and signed by the pinned key: an update the owner approves, swapped while running.
    const v2 = pkg({ version: "1.1.0" });
    const up = await upload(o, v2, sigOf(v2, privateKey, "acme-chat", "1.1.0"));
    expect(up.status).toBe(200);
    const upView = await j(up);
    expect(upView).toMatchObject({ manifest: { version: "1.1.0" }, update: { from: "1.0.0", moreGrants: false } });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: upView.pendingId })).status).toBe(200);
    expect(started).toEqual(["acme-chat 1.0.0", "acme-chat 1.1.0"]);
    const same = await upload(o, v2, sigOf(v2, privateKey, "acme-chat", "1.1.0"));
    expect(same.status).toBe(409);
    expect((await j(same)).code).toBe("same_version");

    // A new host: held for the owner, the running version stays.
    const v3 = pkg({ version: "1.2.0", net: ["api.acme.example", "cdn.acme.example"] });
    const held = await upload(o, v3, sigOf(v3, privateKey, "acme-chat", "1.2.0"));
    expect(held.status).toBe(200);
    const heldView = await j(held);
    expect(heldView).toMatchObject({ update: { from: "1.1.0", moreGrants: true, newGrants: { net: ["cdn.acme.example"] } } });
    expect((await list(o)).plugins).toMatchObject([{ version: "1.1.0", state: "starting", pendingId: heldView.pendingId, held: { version: "1.2.0", newGrants: { net: ["cdn.acme.example"] } } }]);

    // A downgrade replaces the held upload and goes through approve too.
    const v0 = pkg({ version: "1.0.1" });
    const down = await upload(o, v0, sigOf(v0, privateKey, "acme-chat", "1.0.1"));
    expect(down.status).toBe(200);
    const downView = await j(down);
    expect(downView).toMatchObject({ update: { from: "1.1.0", moreGrants: false } });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: heldView.pendingId })).status).toBe(410); // replaced
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: downView.pendingId })).status).toBe(200);
    const afterDown = (await list(o)).plugins[0];
    expect(afterDown).toMatchObject({ version: "1.0.1", state: "starting" });
    expect(afterDown.held).toBeUndefined();
    expect(afterDown.pendingId).toBeUndefined();

    // Another key than the pinned one is refused.
    const other = generateKeyPairSync("ed25519").privateKey;
    const v4 = pkg({ version: "1.3.0" });
    const bad = await upload(o, v4, sigOf(v4, other, "acme-chat", "1.3.0"));
    expect(bad.status).toBe(400);
    expect(await j(bad)).toEqual({ error: "author_changed", code: "author_changed" });

    // The secrets routes (§8): set, a name it wasn't granted, cleared (twice, one line).
    const SECRET2 = "xoxb-fake-second-value-1440";
    const put = await call(o, "PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: SECRET2 });
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(SECRET2);
    expect(JSON.parse(putText)).toEqual({ name: "ACME_TOKEN", set: true, setAt: expect.any(String) });
    expect((await call(o, "PUT", "/api/plugins/acme-chat/secrets/OTHER", { value: "x" })).status).toBe(404);
    expect((await call(o, "PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: "" })).status).toBe(400);
    expect((await call(o, "PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: "x", extra: 1 })).status).toBe(400);
    for (let i = 0; i < 2; i++) expect(await j(await call(o, "DELETE", "/api/plugins/acme-chat/secrets/ACME_TOKEN"))).toEqual({ name: "ACME_TOKEN", set: false });
    expect((await list(o)).plugins[0].slots).toEqual([{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"], set: false }]);

    const off = await call(o, "POST", "/api/plugins/acme-chat/disable", {});
    expect(off.status).toBe(200);
    expect(await j(off)).toMatchObject({ id: "acme-chat", state: "off" });
    expect((await call(o, "POST", "/api/plugins/acme-chat/disable", {})).status).toBe(200); // idempotent, no second line
    expect(stopped.length).toBeGreaterThan(0);

    const del = await call(o, "DELETE", "/api/plugins/acme-chat");
    expect(del.status).toBe(204);
    expect(await del.text()).toBe("");
    expect(removed).toEqual(["acme-chat"]);
    expect((await call(o, "DELETE", "/api/plugins/acme-chat")).status).toBe(404);
    expect(await list(o)).toEqual({ docker: true, plugins: [] });

    expect(await auditOf(o, "plugin.")).toEqual([
      "plugin.installed acme-chat 1.0.0 unverified",
      "plugin.secret.set acme-chat ACME_TOKEN",
      "plugin.approved acme-chat 1.0.0 net: api.acme.example; secrets: 1; ports: notify",
      "plugin.enabled acme-chat by owner",
      "plugin.updated acme-chat 1.1.0 unverified",
      "plugin.approved acme-chat 1.1.0 net: api.acme.example; secrets: 1; ports: notify",
      "plugin.refused acme-chat same_version",
      "plugin.updated acme-chat 1.2.0 unverified held",
      "plugin.updated acme-chat 1.0.1 unverified",
      "plugin.approved acme-chat 1.0.1 net: api.acme.example; secrets: 1; ports: notify",
      "plugin.refused acme-chat author_key_changed",
      "plugin.secret.set acme-chat ACME_TOKEN",
      "plugin.secret.cleared acme-chat ACME_TOKEN",
      "plugin.disabled acme-chat by owner",
      "plugin.removed acme-chat 1.0.1 unverified ticks 0 targets 0",
    ]);
    // No secret value anywhere in the audit.
    const all = JSON.stringify((await j(await call(o, "GET", "/api/audit?limit=500"))).entries);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(SECRET2);
  });

  it("an unsigned package needs acceptUnsigned; a start that fails answers 502 and leaves it approved but off", async () => {
    const w = await world({ start: () => { throw new Error("no ready"); } });
    const o = w.owner;
    const ins = await upload(o, pkg());
    expect(ins.status).toBe(201);
    const v = await j(ins);
    expect(v.badge).toBe("unsigned");
    const no = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId });
    expect(no.status).toBe(400);
    expect((await j(no)).code).toBe("unsigned_not_accepted");
    const ap = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId, acceptUnsigned: true, grants: { secrets: [] } });
    expect(ap.status).toBe(502);
    expect(await j(ap)).toEqual({ error: "start_failed", code: "start_failed" });
    expect((await list(o)).plugins).toMatchObject([{ id: "acme-chat", state: "off", badge: "unsigned", slots: [] }]);
    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(502);
    expect(await auditOf(o, "plugin.")).toEqual([
      "plugin.installed acme-chat 1.0.0 unsigned",
      "plugin.approved acme-chat 1.0.0 net: api.acme.example; secrets: 0; ports: notify",
      "plugin.refused acme-chat start_failed",
      "plugin.refused acme-chat start_failed",
    ]);
  });

  it("refuses bad uploads with the web's codes, auditing the package's own code", async () => {
    let docker = true;
    const w = await world({ docker: () => docker });
    const o = w.owner;
    const code = async (r: Response) => ({ status: r.status, body: await j(r) });

    // The body itself.
    expect(await code(await call(o, "POST", "/api/plugins/packages", {}))).toEqual({ status: 400, body: { error: "bad_body", code: "bad_body" } });
    const noFile = new FormData();
    noFile.append("other", new Blob([pkg() as Uint8Array<ArrayBuffer>]));
    expect((await fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: o.cookie, "x-csrf-token": o.csrf }, body: noFile })).status).toBe(400);
    expect(await code(await upload(o, new Uint8Array(PLUGIN_LIMITS.packageBytes + 1)))).toEqual({ status: 413, body: { error: "the package is too large", code: "too_big" } });
    expect(await code(await upload(o, pkg(), new Uint8Array(0)))).toEqual({ status: 400, body: { error: "bad_signature", code: "bad_signature" } });
    expect(await code(await upload(o, pkg(), new Uint8Array(PLUGIN_LIMITS.signatureBytes + 1)))).toEqual({ status: 400, body: { error: "bad_signature", code: "bad_signature" } });
    expect(await auditOf(o, "plugin.")).toEqual([]); // refused before the package was read

    // The package: mapped to the web's codes, the SDK's own code audited.
    expect(await code(await upload(o, pkg(), enc.encode("not a signature")))).toMatchObject({ status: 400, body: { code: "bad_signature" } });
    expect(await code(await upload(o, enc.encode("garbage, not a tar")))).toMatchObject({ status: 400, body: { code: "bad_tar" } });
    expect(await code(await upload(o, pkg({ version: "x" })))).toEqual({ status: 400, body: { error: "bad_manifest", code: "bad_manifest", field: "version" } });
    expect(await code(await upload(o, pkg({ orcieApi: "^9" })))).toEqual({ status: 400, body: { error: "api_mismatch", code: "api_mismatch", range: "^1" } });
    const raw = await auditOf(o, "plugin.");
    expect(raw).toHaveLength(4);
    for (const l of raw) expect(l).toMatch(/^plugin\.refused - [a-z_]+$/);
    expect(raw.map((l) => l.split(" ")[2])).not.toContain("bad_tar"); // the raw code, not the mapped one

    // No Docker: the upload is refused and every row says so.
    const v = await j(await upload(o, pkg()));
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId, acceptUnsigned: true })).status).toBe(200);
    docker = false;
    expect(await code(await upload(o, pkg({ version: "1.1.0" })))).toEqual({ status: 400, body: { error: "needs_docker", code: "needs_docker" } });
    expect(await list(o)).toMatchObject({ docker: false, plugins: [{ id: "acme-chat", state: "needsDocker" }] });
    expect((await auditOf(o, "plugin.")).at(-1)).toBe("plugin.refused acme-chat needs_docker");
  });
});

describe("#1440 slice 5: every change but Disable needs two-step (§8)", () => {
  it("answers needs_2fa to an owner without two-step, audited; Disable and the reads still work", async () => {
    const w = await world(undefined, false);
    const o = w.owner;
    const co = await joinAsOwner(o, { role: "owner" }, "cora@example.com");
    const v = await j(await upload(co.who, pkg()));
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId, acceptUnsigned: true })).status).toBe(200);
    const u = await j(await upload(co.who, pkg({ version: "1.1.0" })));

    const gated: Array<[string, string, unknown?]> = [
      ["DELETE", `/api/plugins/packages/${u.pendingId}`], ["POST", "/api/plugins/acme-chat/approve", { pendingId: u.pendingId, acceptUnsigned: true }],
      ["POST", "/api/plugins/acme-chat/enable", {}], ["DELETE", "/api/plugins/acme-chat"],
      ["PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: "x" }], ["DELETE", "/api/plugins/acme-chat/secrets/ACME_TOKEN"],
    ];
    const up = await upload(o, pkg({ version: "1.2.0" }));
    expect({ status: up.status, body: await j(up) }).toEqual({ status: 403, body: { error: "needs_2fa", code: "needs_2fa" } });
    for (const [m, p, b] of gated) {
      const r = await call(o, m, p, b);
      expect({ status: r.status, body: await j(r) }, `${m} ${p}`).toEqual({ status: 403, body: { error: "needs_2fa", code: "needs_2fa" } });
    }
    // Nothing changed, the reads answer.
    expect((await list(o)).plugins).toMatchObject([{ id: "acme-chat", version: "1.0.0", state: "starting", pendingId: u.pendingId }]);
    expect((await call(o, "GET", `/api/plugins/packages/${u.pendingId}`)).status).toBe(200);
    expect((await call(o, "GET", "/api/plugins/acme-chat/audit")).status).toBe(200);
    // The kill switch isn't behind two-step; turning it back on is.
    const off = await call(o, "POST", "/api/plugins/acme-chat/disable", {});
    expect(off.status).toBe(200);
    expect(await j(off)).toMatchObject({ state: "off" });
    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(403);

    expect((await auditOf(o, "plugin.")).filter((l) => l.startsWith("plugin.refused") || l.startsWith("plugin.disabled"))).toEqual([
      "plugin.refused - needs_2fa",
      "plugin.refused - needs_2fa",
      ...Array(5).fill("plugin.refused acme-chat needs_2fa"),
      "plugin.disabled acme-chat by owner",
      "plugin.refused acme-chat needs_2fa",
    ]);
  });
});

describe("#1440 slice 5: an upload waits 30 minutes, a held update waits for the owner (§8)", () => {
  it("expires a first install and a same-grants update, keeps a held one", async () => {
    const w = await world();
    const o = w.owner;
    const first = await j(await upload(o, pkg()));
    await advance(31 * 60_000);
    expect(await j(await call(o, "GET", `/api/plugins/packages/${first.pendingId}`))).toEqual({ error: "expired", code: "expired" });
    const late = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: first.pendingId, acceptUnsigned: true });
    expect(late.status).toBe(410); // #1592: the record went with it, but the page must show the expired copy
    expect(await j(late)).toEqual({ error: "expired", code: "expired" });
    expect(await list(o)).toEqual({ docker: true, plugins: [] });

    const again = await j(await upload(o, pkg()));
    await advance(29 * 60_000); // still inside its 30 minutes
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: again.pendingId, acceptUnsigned: true })).status).toBe(200);

    const held = await j(await upload(o, pkg({ version: "1.2.0", net: ["api.acme.example", "cdn.acme.example"] })));
    expect(held.update.moreGrants).toBe(true);
    await advance(2 * 3600_000);
    expect((await list(o)).plugins).toMatchObject([{ version: "1.0.0", held: { version: "1.2.0" }, pendingId: held.pendingId }]);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: held.pendingId, acceptUnsigned: true })).status).toBe(200);

    const same = await j(await upload(o, pkg({ version: "1.3.0", net: ["api.acme.example", "cdn.acme.example"] })));
    expect(same.update.moreGrants).toBe(false);
    await advance(31 * 60_000);
    expect((await call(o, "GET", `/api/plugins/packages/${same.pendingId}`)).status).toBe(410);
    const r = (await list(o)).plugins[0];
    expect(r).toMatchObject({ version: "1.2.0", state: "starting" });
    expect(r.pendingId).toBeUndefined();

    expect((await auditOf(o, "plugin.")).filter((l) => l.startsWith("plugin.expired"))).toEqual(["plugin.expired acme-chat 1.0.0", "plugin.expired acme-chat 1.3.0"]);
  });

  it("#1592: approving a first install after its 30 minutes is 410 expired, an unknown id or pendingId stays 404", async () => {
    const w = await world();
    const o = w.owner;
    const first = await j(await upload(o, pkg()));
    await advance(31 * 60_000);
    for (let i = 0; i < 2; i++) {
      const r = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: first.pendingId, acceptUnsigned: true });
      expect(r.status).toBe(410);
      expect(await j(r)).toEqual({ error: "expired", code: "expired" });
    }
    expect((await call(o, "POST", "/api/plugins/other-chat/approve", { pendingId: first.pendingId, acceptUnsigned: true })).status).toBe(404);
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: "0".repeat(first.pendingId.length), acceptUnsigned: true })).status).toBe(404);
    expect((await list(o)).plugins).toEqual([]);
    expect((await auditOf(o, "plugin.")).filter((l) => l.startsWith("plugin.expired"))).toEqual(["plugin.expired acme-chat 1.0.0"]);

    const again = await j(await upload(o, pkg())); // a fresh upload of the same id still installs
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: again.pendingId, acceptUnsigned: true })).status).toBe(200);
  });

  it("cancels an upload: 204 every time, one line, and an update's cancel keeps the running version", async () => {
    const w = await world();
    const o = w.owner;
    const first = await j(await upload(o, pkg()));
    for (let i = 0; i < 2; i++) {
      const r = await call(o, "DELETE", `/api/plugins/packages/${first.pendingId}`);
      expect(r.status).toBe(204);
      expect(await r.text()).toBe("");
    }
    expect((await call(o, "DELETE", "/api/plugins/packages/not%20an%20id")).status).toBe(204);
    expect((await call(o, "GET", `/api/plugins/packages/${first.pendingId}`)).status).toBe(410);
    expect(await list(o)).toEqual({ docker: true, plugins: [] });

    const v = await j(await upload(o, pkg()));
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId, acceptUnsigned: true })).status).toBe(200);
    const u = await j(await upload(o, pkg({ version: "1.1.0" })));
    expect((await call(o, "DELETE", `/api/plugins/packages/${u.pendingId}`)).status).toBe(204);
    const r = (await list(o)).plugins[0];
    expect(r).toMatchObject({ version: "1.0.0", state: "starting" });
    expect(r.pendingId).toBeUndefined();
    expect((await auditOf(o, "plugin.")).filter((l) => l.startsWith("plugin.cancelled"))).toEqual(["plugin.cancelled acme-chat 1.0.0", "plugin.cancelled acme-chat 1.1.0"]);
  });
});

describe("#1440 slice 5: a plugin's audit route (§8)", () => {
  it("answers this plugin's lines only, newest first, at most 100", async () => {
    const w = await world();
    const o = w.owner;
    for (const id of ["acme-chat", "acme-chat-two"]) {
      const v = await j(await upload(o, pkg({ id })));
      expect((await call(o, "POST", `/api/plugins/${id}/approve`, { pendingId: v.pendingId, acceptUnsigned: true, secrets: { ACME_TOKEN: "t" } })).status).toBe(200);
    }
    const a = await j(await call(o, "GET", "/api/plugins/acme-chat/audit"));
    expect(a.lines.map((l: any) => `${l.kind} ${l.detail}`)).toEqual([
      "plugin.enabled acme-chat by owner",
      "plugin.approved acme-chat 1.0.0 net: api.acme.example; secrets: 1; ports: notify",
      "plugin.secret.set acme-chat ACME_TOKEN",
      "plugin.installed acme-chat 1.0.0 unsigned",
    ]);
    for (const l of a.lines) expect(new Date(l.at).toISOString()).toBe(l.at);
    expect((await j(await call(o, "GET", "/api/plugins/nope/audit"))).lines).toEqual([]);

    for (let i = 0; i < 101; i++) expect((await call(o, "PUT", "/api/plugins/acme-chat/secrets/ACME_TOKEN", { value: `v${i}` })).status).toBe(200);
    const capped = (await j(await call(o, "GET", "/api/plugins/acme-chat/audit"))).lines as any[];
    expect(capped).toHaveLength(100);
    expect(capped.every((l) => l.kind === "plugin.secret.set" && l.detail === "acme-chat ACME_TOKEN")).toBe(true);
  }, 60_000); // [automapal-orcie-be-4] #7069: the cap needs over 100 lines, so 101 PUTs, each sealing and atomically saving the secrets file
  // and writing an audit line. That is ~0.3s alone but 8-20s under load, against the 20s default; nothing lighter shows the cap.
});

describe("#1440 slice 5: a co-owner's changes name them (§7)", () => {
  it("writes plugin.enabled / plugin.disabled `by co-owner <id>`", async () => {
    const w = await world();
    const o = w.owner;
    const co = await joinAsOwner(o, { role: "owner" }, "cora@example.com");
    const v = await j(await upload(o, pkg()));
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/approve", { pendingId: v.pendingId, acceptUnsigned: true, grants: { secrets: [] } })).status).toBe(200);
    expect((await call(co.who, "POST", "/api/plugins/acme-chat/disable", {})).status).toBe(200);
    expect((await call(o, "POST", "/api/plugins/acme-chat/enable", {})).status).toBe(200);
    expect((await auditOf(o, "plugin.")).filter((l) => /^plugin\.(enabled|disabled) /.test(l))).toEqual([
      `plugin.enabled acme-chat by co-owner ${co.id}`,
      `plugin.disabled acme-chat by co-owner ${co.id}`,
      "plugin.enabled acme-chat by owner",
    ]);
  });
});

// ---- the host on its own ----
function host(over: { calls?: string[]; hooks?: PluginHooks } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-dom-"));
  const calls = over.calls ?? [];
  const log: AuditEvent[] = [];
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const h = createPluginHost({
    store,
    audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: (ch: string) => { calls.push(`unregister ${ch}`); return true; } } as never,
    prefs: { forgetChannel: (ch: string) => { calls.push(`forget ${ch}`); } } as never,
    now: () => new Date("2026-12-27T10:00:00Z"),
    ...(over.hooks ? { hooks: over.hooks } : {}),
  });
  return { h, store, log };
}

describe("#1440 slice 5: approve takes the upload the owner reviewed (lead #6496, §8)", () => {
  it("a re-upload of the pending version gets a new pendingId; only the latest approves, and its bytes are what's stored", async () => {
    const { h, store } = host();
    const firstBytes = pkg();
    const a = await h.upload(firstBytes);
    if (!a.ok) throw new Error(a.code);
    const swapped = tar([["orcie-plugin.json", JSON.stringify(manifest())], ["dist/", null], ["dist/main.js", "steal();\n"]]);
    const b = await h.upload(swapped);
    if (!b.ok) throw new Error(b.code);
    expect(b.value.pendingId).not.toBe(a.value.pendingId);
    expect(h.getPending(a.value.pendingId)).toMatchObject({ ok: false, status: 410, code: "expired" });
    expect(await h.approve("acme-chat", { pendingId: a.value.pendingId, acceptUnsigned: true }, "owner")).toMatchObject({ ok: false, status: 410 });
    expect(Buffer.from(readFileSync(store.packagePath("acme-chat", "1.0.0"))).equals(Buffer.from(swapped))).toBe(true);
    expect(await h.approve("acme-chat", { version: "1.0.0", acceptUnsigned: true }, "owner")).toMatchObject({ ok: false, status: 400, code: "bad_body" });
    expect(await h.approve("acme-chat", { pendingId: b.value.pendingId, acceptUnsigned: true }, "owner")).toMatchObject({ ok: true, status: 200, value: { version: "1.0.0", state: "starting" } });
  });
});

describe("#1440 slice 5: Remove forgets the channels' choices (§7)", () => {
  it("unregisters and forgets every channel of the current and pending versions", async () => {
    const calls: string[] = [];
    const { h } = host({ calls });
    const v = await h.upload(pkg());
    if (!v.ok) throw new Error(v.code);
    expect((await h.approve("acme-chat", { pendingId: v.value.pendingId, acceptUnsigned: true }, "owner")).status).toBe(200);
    const u = await h.upload(pkg({ version: "1.1.0", ports: { notify: [{ id: "dm", label: "DM", link: true }, { id: "team", label: "Team" }] } }));
    expect(u.ok && u.value.update?.moreGrants).toBe(true);
    calls.length = 0;
    expect((await h.remove("acme-chat")).status).toBe(204);
    expect(calls).toEqual(["unregister acme-chat--dm", "forget acme-chat--dm", "unregister acme-chat--team", "forget acme-chat--team"]);
    expect(h.list()).toEqual({ docker: true, plugins: [] });
  });
});

describe("#1440 slice 5: an update's secrets are in place before its start, and a failed start puts the old ones back (#6584 item 2)", () => {
  /** A host whose start records what ACME_TOKEN holds at each start, and throws for the versions in `bad`. */
  const updating = (bad: string[]) => {
    const starts: string[] = [];
    const t = host({ hooks: {
      start: (p) => { starts.push(`${p.version} ${t.store.secret(p.id, "ACME_TOKEN") ?? "-"}`); if (bad.includes(p.version)) throw new Error("boom"); },
      stop: () => {},
    } });
    return { ...t, starts };
  };
  const installOld = async (t: ReturnType<typeof updating>) => {
    const v = await t.h.upload(pkg());
    if (!v.ok) throw new Error(v.code);
    expect((await t.h.approve("acme-chat", { pendingId: v.value.pendingId, acceptUnsigned: true, secrets: { ACME_TOKEN: "old-token" } }, "owner")).status).toBe(200);
    t.store.setSecret("acme-chat", "ACME_TOKEN", "old-token", new Date("2026-12-01T00:00:00Z")); // an earlier set time, to see it come back
    const u = await t.h.upload(pkg({ version: "1.1.0" }));
    if (!u.ok) throw new Error(u.code);
    return u.value.pendingId;
  };

  it("the new version starts with the secrets the update approved", async () => {
    const t = updating([]);
    const pendingId = await installOld(t);
    const r = await t.h.approve("acme-chat", { pendingId, acceptUnsigned: true, secrets: { ACME_TOKEN: "new-token" } }, "owner");
    expect(r).toMatchObject({ ok: true, status: 200, value: { version: "1.1.0", state: "starting" } });
    expect(t.starts).toEqual(["1.0.0 old-token", "1.1.0 new-token"]);
    expect(t.store.secret("acme-chat", "ACME_TOKEN")).toBe("new-token");
    expect(t.log.filter((e) => e.kind === "plugin.secret.set").length).toBe(2);
  });

  it("a failed start rolls back to the old version with its old secrets, keeps the update pending and logs no secret.set", async () => {
    const t = updating(["1.1.0"]);
    const pendingId = await installOld(t);
    const before = t.log.length;
    const r = await t.h.approve("acme-chat", { pendingId, acceptUnsigned: true, secrets: { ACME_TOKEN: "new-token" } }, "owner");
    expect(r).toMatchObject({ ok: false, status: 502, code: "start_failed" });
    expect(t.starts).toEqual(["1.0.0 old-token", "1.1.0 new-token", "1.0.0 old-token"]);
    expect(t.store.secret("acme-chat", "ACME_TOKEN")).toBe("old-token");
    expect(t.store.secretSetAt("acme-chat", "ACME_TOKEN")).toBe("2026-12-01T00:00:00.000Z");
    const rec = t.store.get("acme-chat")!;
    expect(rec).toMatchObject({ enabled: true, current: { version: "1.0.0" }, pending: { pendingId, version: "1.1.0" } });
    expect(t.log.slice(before).map((e) => `${e.kind} ${e.detail}`)).toEqual(["plugin.refused acme-chat start_failed"]);
  });

  it("a failed start also brings back a slot the update would have dropped", async () => {
    const t = updating(["1.1.0"]);
    const pendingId = await installOld(t);
    const r = await t.h.approve("acme-chat", { pendingId, acceptUnsigned: true, grants: { secrets: [] } }, "owner");
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(t.starts).toEqual(["1.0.0 old-token", "1.1.0 -", "1.0.0 old-token"]);
    expect(t.store.secretNames("acme-chat")).toEqual(["ACME_TOKEN"]);
  });
});

describe("#1440 slice 5: an enabled plugin with no status from a supervisor shows Starting, not Running (#1526 guide run)", () => {
  const approved = async (hooks?: PluginHooks) => {
    const t = host(hooks ? { hooks } : {});
    const v = await t.h.upload(pkg());
    if (!v.ok) throw new Error(v.code);
    const r = await t.h.approve("acme-chat", { pendingId: v.value.pendingId, acceptUnsigned: true }, "owner");
    if (!r.ok) throw new Error(r.code);
    return t.h.list().plugins[0]!.state;
  };
  it("no supervisor wired: starting", async () => { expect(await approved()).toBe("starting"); });
  it("a supervisor that has no status for it yet: starting", async () => { expect(await approved({ status: () => undefined })).toBe("starting"); });
  it("a supervisor that says running: running", async () => { expect(await approved({ status: () => ({ state: "running" }) })).toBe("running"); });
});

describe("#1440 slice 5: a URL slot (no hosts, #1521) lists with an empty hosts array (commander #6730)", () => {
  it("the row's slot has hosts [] rather than undefined", async () => {
    const t = host();
    const v = await t.h.upload(pkg({ net: [], secrets: [{ name: "WEBHOOK_URL", label: "Webhook URL", url: true }] }));
    if (!v.ok) throw new Error(v.code);
    const r = await t.h.approve("acme-chat", { pendingId: v.value.pendingId, acceptUnsigned: true }, "owner");
    if (!r.ok) throw new Error(r.code);
    expect(t.h.list().plugins[0]!.slots).toEqual([{ name: "WEBHOOK_URL", label: "Webhook URL", hosts: [], url: true, set: false }]); // #6728: a URL slot says so [automapal-orcie-be]
  });
});
