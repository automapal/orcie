// #2038 §6.2 (Q166) [automapal-orcie-be]: the install form's save. A choice stores its value, a `when` field fills its slot only while
// its condition holds, a `needs: "cloud"` option is refused while unregistered, the mode (reach) stays on the install, and each
// binding copies it when it pairs. A mode change that would strand bindings of the old reach needs `confirm: true` and revokes them.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createPluginHost, type PluginHooks } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { AuditEvent, ChannelReach, PluginInstallSettings } from "../../src/ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

// ---- a tiny ustar writer (as in 6728-url-slot-put.test.ts) ----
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
const PID = "acme-spaces";
const manifest = {
  id: PID, name: "Acme Spaces", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { hooks: [{ path: "events" }], channels: [{ id: "spaces", label: "Spaces", hook: "events", cloud: "google" }] },
  net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
  settings: [
    { id: "mode", type: "choice", label: "How it connects", options: [
      { value: "own", label: "My own app" }, { value: "shared", label: "Orcie's shared app", needs: "cloud" }] },
    { id: "audience", type: "audience", label: "Project number", when: { mode: "own" } },
    { id: "token", type: "secret", label: "Bot token", slot: "ACME_TOKEN", when: { mode: "own" } },
  ],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "export {};\n"]]);

const dirs: string[] = [];
const closers: Array<() => void> = [];
let srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `orcie-q166-${tag}-`)); dirs.push(d); return d; };

// ---- the host on its own, with the hooks as fakes ----
async function host(over: Partial<PluginHooks> = {}, grants?: unknown) {
  const dir = tmp("host");
  const log: AuditEvent[] = [];
  const store = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const saved = new Map<string, PluginInstallSettings>();
  const bindings: Array<{ id: string; reach: ChannelReach }> = [];
  const revoked: Array<{ ids: readonly string[]; by: string }> = [];
  let registered = false;
  const hooks: PluginHooks = {
    installSettings: (id) => saved.get(id),
    setInstallSettings: (id, s) => { saved.set(id, s); },
    registered: () => registered,
    reachBindings: (_id, reach) => bindings.filter((b) => b.reach === reach).map((b) => b.id),
    revokeBindings: (_id, ids, by) => { revoked.push({ ids, by }); },
    ...over,
  };
  const h = createPluginHost({
    store, hooks,
    audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never,
    prefs: { forgetChannel: () => {} } as never,
    now: () => new Date("2027-01-02T10:00:00Z"),
  });
  const v = await h.upload(pkg());
  if (!v.ok) throw new Error(v.code);
  expect((await h.approve(PID, { pendingId: v.value.pendingId, acceptUnsigned: true, ...(grants !== undefined ? { grants } : {}) }, "owner")).status).toBe(200);
  const lines = (kind: string) => log.filter((e) => e.kind === kind).map((e) => e.detail);
  return { h, store, saved, bindings, revoked, lines, register: (v: boolean) => { registered = v; } };
}

describe("#2038 §6.2: the install settings store and the binding's reach column", () => {
  it("the runtime store round-trips the answers and dropInstall clears them", () => {
    const dir = tmp("rt");
    const s = openSqlitePlugins(dir, "w1");
    expect(s.installSettings?.(PID)).toBeUndefined();
    s.setInstallSettings?.(PID, { choices: { mode: "own" }, audiences: { audience: "123" }, reach: "own" }, 1);
    s.setInstallSettings?.(PID, { choices: { mode: "shared" }, audiences: {}, reach: "cloud" }, 2);
    expect(s.installSettings?.(PID)).toEqual({ choices: { mode: "shared" }, audiences: {}, reach: "cloud" });
    expect(openSqlitePlugins(dir, "w2").installSettings?.(PID)).toBeUndefined();
    s.dropInstall(PID);
    expect(s.installSettings?.(PID)).toBeUndefined();
  });

  it("an older channel_bindings table gains reach; old rows read with none, pair writes it", () => {
    const dir = tmp("mig");
    const s0 = openSqliteChannels(dir, "w1");
    const row = { pluginId: PID, channelId: "spaces", groupLabel: "", grant: "discuss" as const, senders: "all" as const, state: "pairing" as const,
      createdBy: "owner", createdAt: 1, hasHookKey: false, conversationId: "c-1", agentId: "a-1" };
    expect(s0.create({ ...row, bindingId: "b-old" } as never)).toBe("ok");
    s0.close();
    // Drop the column again, as a table from before this change.
    const db = new DatabaseSync(join(dir, "orcie.db"), {});
    try { db.exec("ALTER TABLE channel_bindings DROP COLUMN reach"); } finally { db.close(); }
    const s = openSqliteChannels(dir, "w1");
    closers.push(() => s.close());
    expect(s.get(PID, "b-old")).not.toHaveProperty("reach");
    expect(s.create({ ...row, bindingId: "b-new" } as never)).toBe("ok");
    expect(s.pair("b-new", "T1", "G1", undefined, undefined, "cloud")).toBe("ok");
    expect(s.pair("b-old", "T1", "G2")).toBe("ok");
    expect(s.get(PID, "b-new")).toMatchObject({ state: "on", reach: "cloud" });
    expect(s.get(PID, "b-old")).not.toHaveProperty("reach");
  });
});

describe("#2038 §6.2: pairing copies the install's reach", () => {
  const entries: PluginChatChannelEntry[] = [{ id: "spaces", label: "Spaces", hook: "events", cloud: "google" }, { id: "plain", label: "Plain" }];
  const grants: PluginGrants = { ports: { hooks: [{ path: "events" }], channels: entries } as PluginGrants["ports"], net: [], secrets: [], people: [] };
  function setup(reach: ChannelReach | undefined) {
    const store = openSqliteChannels(tmp("pair"), "w1");
    closers.push(() => store.close());
    const audit: Array<{ kind: string; detail: string }> = [];
    const ch = createPluginChatChannels({
      store, serverKey: () => Buffer.alloc(32, 7), audit: (kind, detail) => { audit.push({ kind, detail }); }, now: () => 1_000,
      pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
      postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async () => ({}), markChannelRemoved: () => {},
      pluginInfo: (pid) => (pid === PID ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
      installReach: (pid) => (pid === PID ? reach : undefined),
    });
    const ctx: PluginChannelsCtx = { pluginId: PID, installId: "inst-1", grants, name: "Acme", registered: new Set(["spaces", "plain"]), running: true, threadRef: () => "ref" };
    ch.setTenants(PID, ["T1"], "owner");
    const pair = async (channel: string, group: string) => {
      const p = ch.create(PID, { channelId: channel, grant: "discuss", senders: "all", groupLabel: "#P", conversationId: "c-1", agentId: "a-1" }, "owner") as
        { binding: { bindingId: string }; code: string };
      await ch.call(ctx, "channel.pair", { channel, code: p.code, tenant: "T1", group });
      return store.get(PID, p.binding.bindingId)!;
    };
    return { pair, paired: () => audit.filter((l) => l.kind === "channel.paired").map((l) => l.detail) };
  }

  it("a cloud entry under a cloud install pairs as cloud; any other pairs as own", async () => {
    const t = setup("cloud");
    expect(await t.pair("spaces", "G1")).toMatchObject({ state: "on", reach: "cloud" });
    expect(await t.pair("plain", "G2")).toMatchObject({ state: "on", reach: "own" });
    expect(t.paired()[0]).toMatch(/ discuss cloud t:/);
    expect(t.paired()[1]).not.toMatch(/ cloud /);
    for (const r of ["own", undefined] as const) expect(await setup(r).pair("spaces", "G3")).toMatchObject({ reach: "own" });
  });
});

describe("#2038 §6.2: PluginHost.saveSettings", () => {
  it("defaults before any save: the first option that needs nothing, reach own", async () => {
    const { h } = await host();
    expect(h.getSettings(PID)).toEqual({ ok: true, status: 200, value: { choices: { mode: "own" }, audiences: {}, reach: "own", secrets: [] } });
    expect(h.getSettings("nope")).toMatchObject({ ok: false, status: 404 });
  });

  it("own mode: stores the choice, the audience and the secret slot", async () => {
    const { h, store, saved, lines } = await host();
    const r = await h.saveSettings(PID, { values: { mode: "own", audience: "123456789", token: "tok-canary-1" } }, "owner");
    expect(r).toEqual({ ok: true, status: 200, value: { choices: { mode: "own" }, audiences: { audience: "123456789" }, reach: "own", secrets: ["token"] } });
    expect(saved.get(PID)).toEqual({ choices: { mode: "own" }, audiences: { audience: "123456789" }, reach: "own" });
    expect(store.secretNames(PID)).toContain("ACME_TOKEN");
    expect(lines("plugin.secret.set")).toEqual([`${PID} ACME_TOKEN`]);
    expect(lines("plugin.settings")).toEqual([`${PID} mode=own reach own by owner`]);
    // A re-save may leave the set secret out.
    expect(await h.saveSettings(PID, { values: { mode: "own", audience: "987" } }, "owner")).toMatchObject({ ok: true, status: 200 });
    expect(lines("plugin.secret.set")).toHaveLength(1);
  });

  it("refuses bad bodies and missing fields, saving nothing", async () => {
    const { h, saved } = await host();
    const cases: Array<[unknown, Record<string, unknown>]> = [
      [null, { status: 400, code: "bad_body" }],
      [{ values: {}, extra: 1 }, { status: 400, code: "bad_body" }],
      [{ values: { mode: "own" }, confirm: false }, { status: 400, code: "bad_body" }],
      [{ values: { nope: "x", mode: "own" } }, { status: 400, code: "bad_body", field: "nope" }],
      [{ values: { mode: 1 } }, { status: 400, code: "bad_body", field: "mode" }],
      [{ values: {} }, { status: 400, code: "missing", field: "mode" }],
      [{ values: { mode: "other" } }, { status: 400, code: "bad_body", field: "mode" }],
      [{ values: { mode: "own", token: "t" } }, { status: 400, code: "missing", field: "audience" }],
      [{ values: { mode: "own", audience: "bad\nline", token: "t" } }, { status: 400, code: "bad_body", field: "audience" }],
      [{ values: { mode: "own", audience: "1" } }, { status: 400, code: "missing", field: "token" }],
    ];
    for (const [body, want] of cases) expect(await h.saveSettings(PID, body, "owner")).toMatchObject({ ok: false, ...want });
    expect(saved.size).toBe(0);
  });

  it("#9412 [automapal-orcie-be]: an ungranted secret slot may be left out, but a value for it is refused", async () => {
    const { h, saved, store } = await host({}, { secrets: [] });
    expect(await h.saveSettings(PID, { values: { mode: "own", audience: "1", token: "t" } }, "owner")).toEqual({ ok: false, status: 400, code: "bad_body", field: "token" });
    expect(saved.size).toBe(0);
    for (const values of [{ mode: "own", audience: "1" }, { mode: "own", audience: "2", token: "" }]) {
      expect(await h.saveSettings(PID, { values }, "owner")).toEqual({ ok: true, status: 200, value: { choices: { mode: "own" }, audiences: { audience: values.audience }, reach: "own", secrets: [] } });
    }
    expect(store.secretNames(PID)).not.toContain("ACME_TOKEN");
  });

  it("answers 503 without the store hooks", async () => {
    const { h } = await host({ installSettings: undefined, setInstallSettings: undefined });
    expect(await h.saveSettings(PID, { values: { mode: "own" } }, "owner")).toMatchObject({ ok: false, status: 503, code: "unavailable" });
  });

  it("a needs-cloud option is refused while unregistered; registered, it saves as cloud and ignores the own-only fields", async () => {
    const { h, saved, store, register } = await host();
    expect(await h.saveSettings(PID, { values: { mode: "shared" } }, "owner")).toEqual({ ok: false, status: 409, code: "not_registered", field: "mode" });
    expect(saved.size).toBe(0);
    register(true);
    const r = await h.saveSettings(PID, { values: { mode: "shared", audience: "ignored", token: "ignored-too" } }, "owner");
    expect(r).toEqual({ ok: true, status: 200, value: { choices: { mode: "shared" }, audiences: {}, reach: "cloud", secrets: [] } });
    expect(store.secretNames(PID)).not.toContain("ACME_TOKEN");
  });

  it("a mode change that strands bindings needs confirm, then revokes them", async () => {
    const { h, bindings, revoked, lines, register } = await host();
    register(true);
    expect((await h.saveSettings(PID, { values: { mode: "shared" } }, "owner")).ok).toBe(true);
    bindings.push({ id: "b1", reach: "cloud" }, { id: "b2", reach: "cloud" }, { id: "b3", reach: "own" });
    const body = { values: { mode: "own", audience: "42", token: "t-1" } };
    expect(await h.saveSettings(PID, body, "owner")).toEqual({ ok: false, status: 409, code: "confirm_needed", count: 2 });
    expect(revoked).toEqual([]);
    const r = await h.saveSettings(PID, { ...body, confirm: true }, "owner");
    expect(r).toMatchObject({ ok: true, status: 200, value: { reach: "own", revoked: 2 } });
    expect(revoked).toEqual([{ ids: ["b1", "b2"], by: "owner" }]);
    expect(lines("plugin.settings").at(-1)).toBe(`${PID} mode=own reach own revoked 2 by owner`);
    expect(JSON.stringify(lines("plugin.settings"))).not.toMatch(/t-1|42/);
  });
});

describe("#2038 §6.2: the settings routes' wire shape", () => {
  it("GET shows the defaults; PUT answers 409 not_registered without the cloud, then saves own", async () => {
    const dir = tmp("srv"), keyDir = tmp("key");
    srv = await startServer({
      port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "automapal-orcie", "server.key"),
      plugins: { installed: [], processes: () => { throw new Error("no processes here"); } },
      pluginHooks: {},
    });
    const owner = await ownerSession(srv.url, dir, true);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
      method, headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const fd = new FormData();
    fd.append("file", new Blob([pkg() as Uint8Array<ArrayBuffer>]), "plugin.tgz");
    const up = await fetch(`${srv.url}/api/plugins/packages`, { method: "POST", headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf }, body: fd });
    expect(up.status).toBe(201);
    const pendingId = ((await up.json()) as { pendingId: string }).pendingId;
    expect((await call("POST", `/api/plugins/${PID}/approve`, { pendingId, acceptUnsigned: true })).status).toBe(200);

    const get = await call("GET", `/api/plugins/${PID}/settings`);
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ choices: { mode: "own" }, audiences: {}, reach: "own", secrets: [] });
    const refused = await call("PUT", `/api/plugins/${PID}/settings`, { values: { mode: "shared" } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "not_registered", code: "not_registered", field: "mode" });
    const ok = await call("PUT", `/api/plugins/${PID}/settings`, { values: { mode: "own", audience: "123", token: "tok" } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ choices: { mode: "own" }, audiences: { audience: "123" }, reach: "own", secrets: ["token"] });
    expect(await (await call("GET", `/api/plugins/${PID}/settings`)).json()).toMatchObject({ audiences: { audience: "123" } });
  });
});
