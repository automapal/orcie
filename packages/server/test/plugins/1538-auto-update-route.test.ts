// #1538: `PUT /api/plugins/store/auto-update {on: boolean}` -> `{autoUpdate}` (docs/design/plugin-store.md §5.2, §7). Owner only (a
// member gets the unknown-route 404, audited `owner.refused`), two-step required, the body is exactly `{on: boolean}`, the change is
// audited and kept in the workspace's store settings file. [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openStoreSettings } from "../../src/adapters/plugin-store-settings.js";
import { ownerSession } from "../../test-support/browser-auth.js";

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
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, "content-type": "application/json" },
  ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const auditOf = async (owner: Who, kind: string) => ((await j(await call(owner, "GET", `/api/audit?kind=${kind}&limit=200`))).entries as Array<{ kind: string; detail: string }>)
  .filter((e) => e.kind.startsWith(kind)).map((e) => `${e.kind} ${e.detail}`).reverse();
const PATH = "/api/plugins/store/auto-update";

async function world(enroll = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1538-route-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1538-route-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key") });
  const owner = await ownerSession(srv.url, dir, enroll);
  token = readFileSync(join(dir, "service-token"), "utf8").trim();
  return owner;
}

describe("#1538 PUT /api/plugins/store/auto-update", () => {
  it("the owner turns the switch off and on; each change is audited and kept on disk", async () => {
    const owner = await world();
    const off = await call(owner, "PUT", PATH, { on: false });
    expect({ status: off.status, body: await j(off) }).toEqual({ status: 200, body: { autoUpdate: false } });
    const on = await call(owner, "PUT", PATH, { on: true });
    expect({ status: on.status, body: await j(on) }).toEqual({ status: 200, body: { autoUpdate: true } });
    expect(await j(await call(owner, "PUT", PATH, { on: false }))).toEqual({ autoUpdate: false });
    expect(await auditOf(owner, "plugin.store.auto_update")).toEqual([
      "plugin.store.auto_update off by owner", "plugin.store.auto_update on by owner", "plugin.store.auto_update off by owner",
    ]);
    await srv!.stop(); srv = undefined;
    expect(openStoreSettings(dir, "default").autoUpdate()).toBe(false);
  });

  it("a body that isn't exactly {on: boolean} is 400 bad_body and changes nothing", async () => {
    const owner = await world();
    for (const b of [{}, { on: "yes" }, { on: 1 }, { on: false, extra: 1 }, [], null]) {
      const r = await call(owner, "PUT", PATH, b);
      expect({ status: r.status, body: await j(r) }, JSON.stringify(b)).toEqual({ status: 400, body: { error: "bad_body", code: "bad_body" } });
    }
    const r = await call(owner, "PUT", PATH, undefined, "{not json");
    expect(r.status).toBe(400);
    expect(await auditOf(owner, "plugin.store.auto_update")).toEqual([]);
    expect(openStoreSettings(dir, "default").autoUpdate()).toBe(true);
  });

  it("a member gets exactly the unknown-route answer, audited as owner.refused", async () => {
    const owner = await world();
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    expect(l.status).toBe(200);
    const mia = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
    const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "mia@example.com").id as string;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    const unknown = await call(mia, "GET", "/api/no-such-route");
    const want = { status: unknown.status, body: await unknown.text() };
    expect(want.status).toBe(404);
    const r = await call(mia, "PUT", PATH, { on: false });
    expect({ status: r.status, body: await r.text() }).toEqual(want);
    expect(await auditOf(owner, "owner.refused")).toEqual([`owner.refused PUT ${PATH}`]);
    expect(openStoreSettings(dir, "default").autoUpdate()).toBe(true);
  });

  it("an owner without two-step gets needs_2fa, audited, and nothing changes", async () => {
    const owner = await world(false);
    const r = await call(owner, "PUT", PATH, { on: false });
    expect({ status: r.status, body: await j(r) }).toEqual({ status: 403, body: { error: "needs_2fa", code: "needs_2fa" } });
    expect(await auditOf(owner, "plugin.refused")).toEqual(["plugin.refused - needs_2fa"]);
    expect(openStoreSettings(dir, "default").autoUpdate()).toBe(true);
  });
});
