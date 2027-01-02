// Q159 (#2038 §4, §6.2) [automapal-orcie-fe-2]: cloud pairing through the real install settings. The plugin is uploaded and approved,
// the owner saves the shared-app mode (reach `cloud`) through the host's settings save, and the channels read it the way server.ts
// wires them (`installCloudReach` over the runtime store and the installed grants): create registers the code, the pair push reaches
// the plugin, `channel.pair` binds the pushed space, and saving own mode again revokes the binding and unbinds the space.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { createPluginHost } from "../../src/domain/plugins.js";
import { openPluginStore } from "../../src/adapters/plugin-store.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, installCloudReach, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import { createCloudPushIntake } from "../../src/domain/cloud-push-intake.js";
import type { PushClaims } from "../../src/domain/cloud-push.js";
import type { AuditEvent } from "../../src/ports.js";

// ---- a tiny ustar writer (as in d2038-install-settings.test.ts) ----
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
  ports: { hooks: [{ path: "events" }], channels: [{ id: "spaces", label: "Spaces", hook: "events", cloud: "google" }, { id: "plain", label: "Plain" }] },
  net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
  settings: [
    { id: "mode", type: "choice", label: "How it connects", options: [
      { value: "own", label: "My own app" }, { value: "shared", label: "Orcie's shared app", needs: "cloud" }] },
    { id: "token", type: "secret", label: "Bot token", slot: "ACME_TOKEN", when: { mode: "own" } },
  ],
};
const pkg = () => tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "export {};\n"]]);
const SPACE = "spaces/AAAA_space1";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-q159-settings-"));
  dirs.push(dir);
  const audit: Array<{ kind: string; detail: string }> = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const pluginStore = openPluginStore(dir, "w1", () => Buffer.alloc(32, 7));
  const runtime = openSqlitePlugins(dir, "w1");
  const channelStore = openSqliteChannels(dir, "w1");
  closers.push(() => channelStore.close());
  const clock = Date.UTC(2027, 0, 2, 10);
  const info = (pid: string) => {
    const r = pluginStore.get(pid);
    return r?.current ? { name: r.current.manifest.name, installId: r.installId, channels: r.current.grants?.ports.channels ?? [] } : undefined;
  };
  const ch = createPluginChatChannels({
    store: channelStore, serverKey: () => Buffer.alloc(32, 7),
    audit: (kind, detail) => { audit.push({ kind, detail }); }, now: () => clock,
    pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }),
    callPlugin: async () => ({}),
    markChannelRemoved: () => {},
    pluginInfo: info,
    // As server.ts wires both: the saved reach, read at create for the provider and at pairing for the row.
    installReach: (pid) => runtime.installSettings?.(pid)?.reach,
    cloudReach: (pid, cid) => installCloudReach(runtime.installSettings?.(pid)?.reach, info(pid)?.channels, cid),
    cloud: {
      chatCode: async (...args) => { calls.push({ method: "code", args }); return { kind: "ok" as const }; },
      chatBind: async (...args) => { calls.push({ method: "bind", args }); return { kind: "ok" as const }; },
      chatUnbind: async (...args) => { calls.push({ method: "unbind", args }); return { kind: "deleted" as const }; },
    },
    later: () => {},
  });
  const h = createPluginHost({
    store: pluginStore,
    hooks: {
      installSettings: (id) => runtime.installSettings?.(id),
      setInstallSettings: (id, s) => { runtime.setInstallSettings?.(id, s, clock); },
      registered: () => true,
      reachBindings: (pid, reach) => channelStore.list(pid).filter((b) => b.state !== "revoked" && (b.reach ?? "own") === reach).map((b) => b.bindingId),
      revokeBindings: async (pid, ids, by) => { for (const bid of ids) await ch.revoke(pid, bid, by); },
    },
    audit: { record: (e: AuditEvent) => { audit.push({ kind: e.kind, detail: e.detail }); }, recent: () => [], page: () => [] } as never,
    notifier: { unregister: () => true } as never,
    prefs: { forgetChannel: () => {} } as never,
    now: () => new Date(clock),
  });
  const v = await h.upload(pkg());
  if (!v.ok) throw new Error(v.code);
  expect((await h.approve(PID, { pendingId: v.value.pendingId, acceptUnsigned: true }, "owner")).status).toBe(200);
  const rec = pluginStore.get(PID)!;
  const ctx: PluginChannelsCtx = {
    pluginId: PID, installId: rec.installId, grants: rec.current!.grants as PluginGrants, name: "Acme Spaces",
    registered: new Set(["spaces", "plain"]), running: true, threadRef: () => "ref", keySlots: [],
  };
  ch.setTenants(PID, ["T1"], "owner");
  let claims: PushClaims = { jti: "j1", exp: 0, kind: "pair", provider: "google", space: SPACE };
  const intake = createCloudPushIntake({
    verify: () => ({ ok: true, value: claims }),
    hasSharedBinding: () => ch.hasSharedBinding(), hasLiveCode: () => ch.hasLiveCode(), cloudBinding: (ref) => ch.cloudBinding(ref),
    openRequest: (pid, path, bid, headers, body, via) => ch.openRequest(pid, path, bid, headers, body, via),
    hookRequest: async () => ({}),
    pair: (c, b) => ch.pairFromCloud(c, b),
    audit: (kind, detail) => { audit.push({ kind, detail }); },
  });
  const push = async (c: Partial<PushClaims>, body: Record<string, unknown>) => {
    claims = { ...claims, ...c };
    const buf = Buffer.from(JSON.stringify(body));
    const a = intake.onPush("env", buf);
    if ("ok" in a) await intake.onPushDelivered("env", buf);
    return a;
  };
  const make = (channelId: string) => ch.createCloud(PID, { channelId, grant: "discuss", senders: "all", groupLabel: "#g", conversationId: "c-1", agentId: "ag-1" }, "owner") as
    Promise<{ binding: { bindingId: string }; code: string }>;
  const pair = (channel: string, code: string, group: string) => ch.call(ctx, "channel.pair", { channel, code, tenant: "T1", group });
  return { h, ch, channelStore, calls, audit, push, make, pair };
}

describe("Q159 cloud pairing through the saved install settings (#2038 §6.2)", () => {
  it("shared mode saved: create registers, the push pairs and binds; own mode saved again revokes and unbinds", async () => {
    const t = await setup();
    expect(await t.h.saveSettings(PID, { values: { mode: "shared" } }, "owner")).toMatchObject({ ok: true, value: { reach: "cloud" } });

    const made = await t.make("spaces");
    const bid = made.binding.bindingId;
    expect(t.channelStore.get(PID, bid)).toMatchObject({ reach: "cloud", cloudProvider: "google", state: "pairing" });
    expect(t.calls[0]?.method).toBe("code");
    expect(t.calls[0]?.args.slice(0, 2)).toEqual(["google", sha(made.code)]);
    // An entry the cloud doesn't feed stays own under the same install: no code goes to the cloud.
    const plain = await t.make("plain");
    expect(t.channelStore.get(PID, plain.binding.bindingId)).not.toHaveProperty("cloudProvider");
    expect(t.calls).toHaveLength(1);

    expect(await t.push({ kind: "pair" }, { code: made.code, space: SPACE, display_name: "Team", event: {} })).toEqual({ ok: true });
    const r = (await t.pair("spaces", made.code, SPACE)) as { bindingRef: string };
    expect(t.calls.find((c) => c.method === "bind")?.args).toEqual(["google", SPACE, r.bindingRef]);
    expect(t.channelStore.get(PID, bid)).toMatchObject({ state: "on", reach: "cloud", cloudSpace: SPACE, bindingRef: r.bindingRef });
    expect(t.ch.hasSharedBinding()).toBe(true);
    expect(await t.pair("plain", plain.code, "G2")).toHaveProperty("bindingRef");
    expect(t.channelStore.get(PID, plain.binding.bindingId)).toMatchObject({ state: "on", reach: "own" });

    // Back to own mode: one cloud binding would be stranded, so the save asks, then revokes it and the cloud forgets the space.
    const own = { values: { mode: "own", token: "t-1" } };
    expect(await t.h.saveSettings(PID, own, "owner")).toMatchObject({ ok: false, status: 409, code: "confirm_needed", count: 1 });
    expect(await t.h.saveSettings(PID, { ...own, confirm: true }, "owner")).toMatchObject({ ok: true, value: { reach: "own", revoked: 1 } });
    expect(t.channelStore.get(PID, bid)?.state).toBe("revoked");
    expect(t.channelStore.get(PID, plain.binding.bindingId)?.state).toBe("on");
    expect(t.calls.filter((c) => c.method === "unbind").map((c) => c.args)).toEqual([["google", SPACE]]);
    expect(t.ch.hasSharedBinding()).toBe(false);
    // A binding made in own mode takes no provider, even on the cloud entry.
    const later = await t.make("spaces");
    expect(t.channelStore.get(PID, later.binding.bindingId)).not.toHaveProperty("reach");
    expect(t.calls.filter((c) => c.method === "code")).toHaveLength(1);
    expect(JSON.stringify(t.audit)).not.toContain(SPACE);
  });
});
