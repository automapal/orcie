// Q159 / #2038 §4, §5 [automapal-orcie-fe-2]: cloud pairing end to end against a fake cloud. A cloud binding's code is registered with
// the cloud (§4.1), a pair push reaches the plugin as a cloud request, the plugin's `channel.pair` binds only the pushed space and then
// the cloud's bind (§4.3), and a revoke unbinds with backoff until deleted or unknown. Real sqlite store; the relay is the intake.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import { createCloudPushIntake } from "../../src/domain/cloud-push-intake.js";
import type { PushClaims } from "../../src/domain/cloud-push.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const entries: PluginChatChannelEntry[] = [{ id: "groups", label: "Groups", hook: "events" }, { id: "plain", label: "Plain" }];
const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: [], secrets: [], people: [] };
const SPACE = "spaces/AAAA_space1";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// `drift` moves the clock by that many ms after every read, so a test can have it step back between the code and its registration.
type Answers = { code?: string; bind?: string; unbind?: string[]; drift?: number };

function setup(answers: Answers = {}, dir0?: string) {
  const dir = dir0 ?? mkdtempSync(join(tmpdir(), "orcie-q159-"));
  if (!dir0) dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  const audit: Array<{ kind: string; detail: string }> = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const pluginCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const waits: Array<{ fn: () => void; ms: number }> = [];
  let clock = Date.UTC(2026, 11, 1, 12), lastNow = clock;
  const readClock = () => { lastNow = clock; clock += answers.drift ?? 0; return lastNow; };
  const unbinds = [...(answers.unbind ?? ["deleted"])];
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7),
    audit: (kind, detail) => { audit.push({ kind, detail }); }, now: readClock,
    pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }),
    callPlugin: async (_pid, method, params) => { pluginCalls.push({ method, params: params as Record<string, unknown> }); return {}; },
    markChannelRemoved: () => {},
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
    cloudReach: (_pid, cid) => (cid === "groups" ? "google" : undefined),
    cloud: {
      chatCode: async (...args) => { calls.push({ method: "code", args: [...args, lastNow] }); return { kind: (answers.code ?? "ok") as "ok" }; },
      chatBind: async (...args) => { calls.push({ method: "bind", args }); return { kind: (answers.bind ?? "ok") as "ok" }; },
      chatUnbind: async (...args) => { calls.push({ method: "unbind", args }); return { kind: (unbinds.shift() ?? "deleted") as "deleted" }; },
    },
    unbindWaitsMs: [1000, 5000],
    later: (fn, ms) => { waits.push({ fn, ms }); },
  });
  const ctx: PluginChannelsCtx = { pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["groups", "plain"]), running: true, threadRef: () => "ref", keySlots: [] };
  ch.setTenants("acme", ["T1"], "owner");
  let claims: PushClaims = { jti: "j1", exp: 0, kind: "pair", provider: "google", space: SPACE };
  const hooks: Array<Record<string, unknown>> = [];
  const intake = createCloudPushIntake({
    verify: () => ({ ok: true, value: claims }),
    hasSharedBinding: () => ch.hasSharedBinding(), hasLiveCode: () => ch.hasLiveCode(), cloudBinding: (ref) => ch.cloudBinding(ref),
    openRequest: (pid, path, bid, headers, body, via) => ch.openRequest(pid, path, bid, headers, body, via),
    hookRequest: async (_pid, params) => { hooks.push(params); return {}; },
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
  const make = () => ch.createCloud("acme", { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#g", conversationId: "c-1", agentId: "ag-1" }, "owner") as
    Promise<{ binding: { bindingId: string }; code: string; expiresAt: string }>;
  const pair = (code: string, group: string) => ch.call(ctx, "channel.pair", { channel: "groups", code, tenant: "T1", group });
  const verify = (requestId: unknown) => ch.call(ctx, "hook.verify", { requestId, scheme: { type: "cloud" } });
  const err = async (p: Promise<unknown>) => { try { await p; return undefined; } catch (e) { return e as { code?: string; status?: number }; } };
  const kind = (k: string) => audit.filter((l) => l.kind === k).map((l) => l.detail);
  return { ch, store, dir, audit, calls, pluginCalls, waits, hooks, push, make, pair, verify, err, kind, tick: (ms: number) => { clock += ms; }, now: () => clock };
}

const lastHook = (t: ReturnType<typeof setup>) => t.pluginCalls.filter((c) => c.method === "hook.request").at(-1)?.params;

describe("Q159 cloud pairing (#2038 §4.1, §4.3, §5)", () => {
  it("end to end: code registered, pair push to the plugin, channel.pair binds the pushed space, then events flow", async () => {
    const t = setup();
    expect(t.ch.hasLiveCode()).toBe(false);
    const made = await t.make();
    const bid = made.binding.bindingId;
    const reg = t.calls.find((c) => c.method === "code")!;
    expect(reg.args[0]).toBe("google");
    expect(reg.args[1]).toBe(sha(made.code));
    expect(reg.args[2] as number).toBeLessThanOrEqual(Math.floor(t.now() / 1000) + 600);
    expect(t.ch.hasLiveCode()).toBe(true);
    expect(t.ch.hasSharedBinding()).toBe(false);
    // The pair push reaches the plugin's hook as a cloud request, with no binding_ref.
    expect(await t.push({ kind: "pair" }, { code: made.code, space: SPACE, display_name: "Team", event: {} })).toEqual({ ok: true });
    const hr = lastHook(t)!;
    expect(hr.path).toBe("events");
    expect(hr.bindingRef).toBeUndefined();
    expect(await t.verify(hr.requestId)).toEqual({ ok: true });
    // The plugin pairs the space it was told; the cloud binds it.
    const r = (await t.pair(made.code, SPACE)) as { bindingRef: string };
    expect(r.bindingRef).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const bind = t.calls.find((c) => c.method === "bind")!;
    expect(bind.args).toEqual(["google", SPACE, r.bindingRef]);
    expect(t.store.get("acme", bid)?.state).toBe("on");
    expect(t.ch.cloudBinding(r.bindingRef)).toMatchObject({ bindingId: bid, reach: "cloud", space: SPACE, state: "on", hook: "events" });
    expect(t.ch.hasSharedBinding()).toBe(true);
    // An event push for the binding now goes to the plugin with its binding_ref.
    expect(await t.push({ kind: "event", jti: "j2", bindingRef: r.bindingRef }, { type: "MESSAGE" })).toEqual({ ok: true });
    expect(t.hooks.at(-1)).toMatchObject({ path: "events", bindingRef: r.bindingRef });
    expect(t.kind("channel.cloud_code")).toEqual([`acme ${bid} ok`]);
    expect(t.kind("channel.cloud_bind")[0]).toMatch(new RegExp(`^acme ${bid} ok t:[0-9a-f]{8} g:[0-9a-f]{8}$`));
    expect(t.kind("channel.paired")[0]).toMatch(/ cloud t:[0-9a-f]{8} g:[0-9a-f]{8}$/);
    expect(t.kind("channel.binding")[0]).toBe(`acme ${bid} created by owner via:cloud`);
    expect(JSON.stringify(t.audit)).not.toContain(SPACE);
  });

  it("channel.pair for any other space than the pushed one is bad_code and the cloud is not asked", async () => {
    const t = setup();
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    expect((await t.err(t.pair(made.code, "spaces/OTHER")))?.code).toBe("bad_code");
    expect(t.calls.some((c) => c.method === "bind")).toBe(false);
    expect(t.store.get("acme", made.binding.bindingId)?.state).toBe("pairing");
  });

  it("channel.pair with no pair push first is bad_code (a plugin can't pair a cloud binding by itself)", async () => {
    const t = setup();
    const made = await t.make();
    expect((await t.err(t.pair(made.code, SPACE)))?.code).toBe("bad_code");
  });

  it("the pushed space expires with the request ttl", async () => {
    const t = setup();
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    t.tick(6 * 60_000);
    expect((await t.err(t.pair(made.code, SPACE)))?.code).toBe("bad_code");
  });

  it("a pair push whose body space, provider or code is wrong never reaches the plugin", async () => {
    const t = setup();
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: "spaces/ELSE" });
    await t.push({ kind: "pair", provider: "slack" }, { code: made.code, space: SPACE });
    await t.push({ kind: "pair", provider: "google" }, { code: "orcie-0000000000000000", space: SPACE });
    expect(lastHook(t)).toBeUndefined();
    expect(t.kind("channel.cloud_push").filter((l) => l.startsWith("pair_refused"))).toHaveLength(3);
  });

  it("a refused cloud bind leaves the binding broken cloud_bind and the plugin gets internal", async () => {
    const t = setup({ bind: "space_taken" });
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    expect((await t.err(t.pair(made.code, SPACE)))?.code).toBe("internal");
    const b = t.store.get("acme", made.binding.bindingId)!;
    expect([b.state, b.brokenReason]).toEqual(["broken", "cloud_bind"]);
    expect(t.kind("channel.cloud_bind")[0]).toMatch(/ space_taken /);
  });

  it.each([["too_many_codes", 429], ["cloud_unreachable", 503], ["refused", 502]])("a %s code answer fails the create with %i and revokes it", async (a, status) => {
    const t = setup({ code: a });
    const e = await t.err(t.make());
    expect(e?.status).toBe(status);
    expect(t.ch.hasLiveCode()).toBe(false);
    const bid = /^acme (\S+) /.exec(t.kind("channel.cloud_code")[0] ?? "")?.[1] ?? "";
    expect(t.kind("channel.cloud_code")).toEqual([`acme ${bid} ${a}`]);
    expect(t.store.get("acme", bid)?.state).toBe("revoked");
  });

  it("the code's exp is capped at now + 600 s when the code outlives that by the time it is registered", async () => {
    // Each clock read steps back 2 min, so the code (expiry set at its creation) outlives the register-time now + 600 s.
    const t = setup({ drift: -120_000 });
    const made = await t.make();
    const [, , exp, at] = t.calls.find((c) => c.method === "code")!.args as [string, string, number, number];
    expect(Math.floor(Date.parse(made.expiresAt) / 1000)).toBeGreaterThan(Math.floor(at / 1000) + 600);
    expect(exp).toBe(Math.floor(at / 1000) + 600);
  });

  it("pairAgain registers the new code too", async () => {
    const t = setup();
    const made = await t.make();
    const pc = await t.ch.pairAgainCloud("acme", made.binding.bindingId, "owner");
    expect(t.calls.filter((c) => c.method === "code").map((c) => c.args[1])).toEqual([sha(made.code), sha(pc.code)]);
  });

  it("a cloud entry can't be bound by hand", () => {
    const t = setup();
    expect(() => t.ch.create("acme", { channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#g", conversationId: "c-1", agentId: "ag-1", tenant: "T1", group: "G1" }, "owner"))
      .toThrow(expect.objectContaining({ code: "bad_params", status: 400 }));
  });

  it("revoke unbinds with backoff until deleted; a restart keeps the live-code count", async () => {
    const t = setup({ unbind: ["cloud_unreachable", "refused", "deleted"] });
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    await t.pair(made.code, SPACE);
    await t.ch.revoke("acme", made.binding.bindingId, "owner");
    await new Promise((r) => setImmediate(r));
    expect(t.waits.map((w) => w.ms)).toEqual([1000]);
    t.waits.shift()!.fn();
    await new Promise((r) => setImmediate(r));
    expect(t.waits.map((w) => w.ms)).toEqual([5000]);
    t.waits.shift()!.fn();
    await new Promise((r) => setImmediate(r));
    expect(t.waits).toEqual([]);
    expect(t.calls.filter((c) => c.method === "unbind").map((c) => c.args)).toEqual(Array(3).fill(["google", SPACE]));
    const bid = made.binding.bindingId;
    expect(t.kind("channel.cloud_unbind")).toEqual([`acme ${bid} cloud_unreachable retry 1`, `acme ${bid} refused retry 2`, `acme ${bid} deleted`]);
    expect(t.ch.hasSharedBinding()).toBe(false);
    // Live codes are counted from the store, so a restart still knows a code is out.
    await t.make();
    const u = setup({}, t.dir);
    expect(u.ch.hasLiveCode()).toBe(true);
  });

  it("an unbind answered unknown is done: no retry", async () => {
    const t = setup({ unbind: ["unknown"] });
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    await t.pair(made.code, SPACE);
    await t.ch.revoke("acme", made.binding.bindingId, "owner");
    await new Promise((r) => setImmediate(r));
    expect(t.waits).toEqual([]);
    expect(t.calls.filter((c) => c.method === "unbind")).toHaveLength(1);
    expect(t.kind("channel.cloud_unbind")).toEqual([`acme ${made.binding.bindingId} unknown`]);
  });

  it("the unbind gives up after the last wait", async () => {
    const t = setup({ unbind: ["cloud_unreachable", "cloud_unreachable", "cloud_unreachable"] });
    const made = await t.make();
    await t.push({ kind: "pair" }, { code: made.code, space: SPACE });
    await t.pair(made.code, SPACE);
    await t.ch.revoke("acme", made.binding.bindingId, "owner");
    for (let i = 0; i < 2; i++) { await new Promise((r) => setImmediate(r)); t.waits.shift()!.fn(); }
    await new Promise((r) => setImmediate(r));
    expect(t.kind("channel.cloud_unbind").at(-1)).toMatch(/ gave_up$/);
  });

  it.fails("GAP Q159 §6.2: an install slot marked audience:true is a binding's fallback (audience migration not in this slice)", () => {
    expect("audience fallback").toBe("implemented");
  });
});
