// #1538: `POST /api/plugins/store/:id/install {version?}` over HTTP (docs/design/plugin-store.md §5, §7). Owner only (a member gets
// the unknown-route 404, audited `owner.refused`), two-step required, no body or {version}; the answer is an upload's plus store, and
// approve as for an upload marks the install source "store". With no store index wired the route is 503 store_offline.
// [automapal-orcie-be-4]
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countersignPackage, sha256Hex, signPackage } from "@orcie/plugin-sdk";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { StoreDownload, StoreInstallIndex } from "../../src/domain/plugin-store-install.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// ---- a tiny ustar writer (as in 1538-store-install.test.ts) ----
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
const ID = "acme-chat", KID = "plugins-2026", HOST = "release-assets.githubusercontent.com";
const author = generateKeyPairSync("ed25519"), orcie = generateKeyPairSync("ed25519");
function published(version: string) {
  const bytes = tar([["orcie-plugin.json", JSON.stringify({
    id: ID, name: "Acme Chat", version, author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
    ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  })], ["dist/", null], ["dist/main.js", `export {}; // ${version}\n`]]);
  const s = signPackage({ id: ID, version, bytes, privateKey: author.privateKey });
  const sig = countersignPackage({ id: ID, version, bytes, signature: s, kid: KID, privateKey: orcie.privateKey });
  return { v: { version, orcieApi: "^1", url: `https://github.com/acme/chat/releases/download/v${version}/${ID}.tgz`, sha256: sha256Hex(bytes), size: bytes.length, sig }, bytes };
}

let dir = "", keyDir = "", srv: RunningServer | undefined, token = "";
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});
type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });
const call = (who: Who, method: string, path: string, body?: unknown, raw?: string) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined || raw !== undefined ? { "content-type": "application/json" } : {}) },
  ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const auditOf = async (owner: Who, kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ kind: string; detail: string }>)
  .filter((e) => e.kind.startsWith(kind)).map((e) => `${e.kind} ${e.detail}`).reverse();
const PATH = `/api/plugins/store/${ID}/install`;

async function world(o: { enroll?: boolean; store?: boolean } = {}) {
  const pubs = [published("1.0.0"), published("1.1.0")];
  const fetched: string[] = [];
  const index: StoreInstallIndex = { seq: 7, plugins: [{ id: ID, versions: pubs.map((p) => p.v) }] };
  const download: StoreDownload = async (url) => { fetched.push(url); return { bytes: pubs.find((p) => p.v.url === url)!.bytes, host: HOST, status: 200, ms: 3 }; };
  dir = mkdtempSync(join(tmpdir(), "orcie-1538-install-route-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1538-install-route-key-"));
  srv = await startServer({
    port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
    pluginOrcieKeys: [{ kid: KID, key: orcie.publicKey }],
    // [automapal-orcie-lead] no key in pluginStoreIndex keeps the pinned official store (and the network) out of the test.
    ...(o.store === false ? { pluginStoreIndex: {} } : { pluginStoreInstall: { index: () => index, download } }),
  });
  const owner = await ownerSession(srv.url, dir, o.enroll ?? true);
  token = readFileSync(join(dir, "service-token"), "utf8").trim();
  return { owner, fetched, pubs };
}

describe("#1538 POST /api/plugins/store/:id/install", () => {
  it("with no body installs the newest that fits: 201 with the upload's answer plus store; approve marks it source store", async () => {
    const { owner, fetched, pubs } = await world();
    const r = await call(owner, "POST", PATH);
    expect({ status: r.status, body: r.status === 201 ? "" : await r.clone().text() }).toEqual({ status: 201, body: "" });
    const b = await j(r);
    expect(b).toMatchObject({ manifest: { id: ID, version: "1.1.0" }, badge: "verified", store: { version: "1.1.0", seq: 7 } });
    expect(fetched).toEqual([pubs[1]!.v.url]);
    const pending = await j(await call(owner, "GET", `/api/plugins/packages/${b.pendingId}`));
    expect({ ...pending, store: b.store }).toEqual(b);
    const ap = await call(owner, "POST", `/api/plugins/${ID}/approve`, { pendingId: b.pendingId });
    expect(ap.status).toBe(200);
    expect(await auditOf(owner, "plugin.store.download")).toEqual([`plugin.store.download ${ID} 1.1.0 ${HOST} 200 3`]);
    expect(await auditOf(owner, "plugin.installed")).toEqual([`plugin.installed ${ID} 1.1.0 verified store`]);
    await srv!.stop(); srv = undefined;
    expect(openPluginStore(dir, "default", () => Buffer.alloc(32)).get(ID)).toMatchObject({ source: "store", current: { version: "1.1.0" } });
  });

  it("{version} installs that version; a bad body is 400 bad_body; an unknown id is 404 not_in_store", async () => {
    const { owner, fetched } = await world();
    const r = await call(owner, "POST", PATH, { version: "1.0.0" });
    expect({ status: r.status, store: (await j(r)).store }).toEqual({ status: 201, store: { version: "1.0.0", seq: 7 } });
    for (const raw of ["{not json", JSON.stringify({ version: 1 }), JSON.stringify({ version: "1.0.0", x: 1 })]) {
      const bad = await call(owner, "POST", PATH, undefined, raw);
      expect({ status: bad.status, body: await j(bad) }, raw).toEqual({ status: 400, body: { error: "bad_body", code: "bad_body" } });
    }
    const none = await call(owner, "POST", "/api/plugins/store/other-plugin/install");
    expect({ status: none.status, code: (await j(none)).code }).toEqual({ status: 404, code: "not_in_store" });
    expect(fetched).toHaveLength(1);
  });

  it("with no store index wired it is 503 store_offline", async () => {
    const { owner } = await world({ store: false });
    const r = await call(owner, "POST", PATH);
    expect({ status: r.status, code: (await j(r)).code }).toEqual({ status: 503, code: "store_offline" });
  });

  it("a member gets exactly the unknown-route answer, audited as owner.refused", async () => {
    const { owner, fetched } = await world();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    expect(l.status).toBe(200);
    const mia = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "mia@example.com").id as string;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    const unknown = await call(mia, "GET", "/api/no-such-route");
    const want = { status: unknown.status, body: await unknown.text() };
    expect(want.status).toBe(404);
    const r = await call(mia, "POST", PATH);
    expect({ status: r.status, body: await r.text() }).toEqual(want);
    expect(await auditOf(owner, "owner.refused")).toEqual(["owner.refused POST /api/plugins/store/:id/install"]);
    expect(fetched).toEqual([]);
  });

  it("an owner without two-step gets needs_2fa, audited, and nothing is downloaded", async () => {
    const { owner, fetched } = await world({ enroll: false });
    const r = await call(owner, "POST", PATH);
    expect({ status: r.status, body: await j(r) }).toEqual({ status: 403, body: { error: "needs_2fa", code: "needs_2fa" } });
    expect(await auditOf(owner, "plugin.refused")).toEqual([`plugin.refused ${ID} needs_2fa`]);
    expect(fetched).toEqual([]);
  });
});
