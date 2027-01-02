// #1662 slice 4 [automapal-orcie-frontend]: definePlugin({channels}) with onPair, onReply and onUnbound, orcie.channel.deliver and
// orcie.hook.verify (docs/design/d1662-chat-channels.md §3.2-§3.4, §4, §5, §6.2, §7, §9), and the harness playing each §3.3 call
// and the §3.4 per-binding hook path. The vendor here is a made-up one; no vendor code lives in main.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_HOOK_KEY, PluginError, bindingKey, definePlugin, findPairingCode, pluginHarness,
  type ChannelReply, type HarnessOptions, type HookRequest, type Orcie, type PluginDefinition, type PluginHookVerifyScheme,
} from "../src/index.js";

const SECRET = "canary-5f1e0c7a-bot-secret";
const OTHER_SECRET = "canary-91d2-other-secret";
const T0 = Date.UTC(2026, 11, 29, 12, 0, 0);
const scheme: PluginHookVerifyScheme = { type: "hmac-sha256", header: "x-sig", encoding: "hex", prefix: "v1=", timestampHeader: "x-ts", signed: "timestamp.body" };

interface VendorEvent { tenant: string; chat: string; id: string; event: string; from: { id: string; name: string }; text: string; replyTo?: string; mention?: boolean }

/** The fake vendor signs `<ts>.<body>` with the binding's secret. */
function signed(ev: VendorEvent, secret = SECRET, at = T0): { headers: Record<string, string>; body: string } {
  const body = JSON.stringify(ev);
  const ts = String(Math.floor(at / 1000));
  return { headers: { "X-Sig": `v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`, "X-Ts": ts }, body };
}

const event = (over: Partial<VendorEvent> = {}): VendorEvent => ({
  tenant: "acme", chat: "g-1", id: "m-1", event: "e-1", from: { id: "u-1", name: "Ann" }, text: "hello bot", ...over,
});

/** A generic channel plugin: its hook verifies through core, pairs on a code and delivers everything else. */
function bridge(seen: { replies: ChannelReply[]; paired: string[]; unbound: string[]; hookCalls: HookRequest[] } = { replies: [], paired: [], unbound: [], hookCalls: [] }, over: Partial<PluginDefinition> = {}) {
  const plugin = definePlugin({
    hooks: {
      async events(req, orcie) {
        seen.hookCalls.push(req);
        if (req.requestId === undefined) return { status: 400 };
        const check = await orcie.hook.verify({ requestId: req.requestId, scheme, slot: "BOT_SECRET" });
        if (!check.ok) return { status: 401, body: check.code };
        const ev = JSON.parse(req.body) as VendorEvent;
        const code = findPairingCode(ev.text);
        if (code !== undefined) {
          await orcie.channel.pair({ channel: "groups", code, tenant: ev.tenant, group: ev.chat, groupLabel: "Support" });
          return { status: 200 };
        }
        try {
          const res = await orcie.channel.deliver({
            channel: "groups", tenant: ev.tenant, group: ev.chat, event: ev.event, message: ev.id, ...(ev.replyTo !== undefined ? { thread: ev.replyTo } : {}),
            sender: ev.from, text: ev.text, mention: ev.mention ?? true, requestId: req.requestId,
          });
          return { status: 200, body: JSON.stringify(res) };
        } catch (e) {
          return { status: 422, body: e instanceof PluginError ? e.code : "error" };
        }
      },
    },
    channels: {
      groups: {
        onPair: async (b) => { seen.paired.push(b.bindingRef); },
        onReply: async (msg) => {
          if (msg.text === "fail") throw new PluginError("vendor_down");
          if (msg.text === "crash") throw new Error(`leaky ${SECRET}`);
          seen.replies.push(msg);
        },
        onUnbound: async (b) => { seen.unbound.push(b.bindingRef); },
      },
    },
    ...over,
  });
  return { plugin, seen };
}

const hookGrants: HarnessOptions["grants"] = {
  ports: {
    hooks: [{ path: "events" }],
    channels: [{ id: "groups", label: "Chat groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.chat.example"] }] }],
  },
  secrets: ["INSTALL_TOKEN"],
};

async function started(over: Partial<HarnessOptions> = {}, b = bridge()) {
  let now = T0;
  const h = pluginHarness(b.plugin, { pluginId: "chat-bridge", grants: hookGrants, tenants: ["acme"], secrets: { INSTALL_TOKEN: OTHER_SECRET }, now: () => now, ...over });
  await h.start();
  return { h, seen: b.seen, tick: (ms: number) => { now += ms; } };
}

/** Pair through the hook, as a group member sending the code would. */
async function paired(h: Awaited<ReturnType<typeof started>>["h"], group = "g-1", secret = SECRET) {
  const code = h.pairingCode("groups", { secrets: { BOT_SECRET: secret } });
  const pending = h.bindings.find((b) => b.state === "pairing" && b.code === code);
  if (pending === undefined) throw new Error("no pairing row");
  const res = await h.channelHook(pending.hookKey, signed(event({ chat: group, text: `@bot ${code}`, event: `pair-${group}` }), secret));
  expect(res.status).toBe(200);
  const b = h.bindings.find((x) => x.group === group && x.state === "on");
  if (b === undefined) throw new Error("not paired");
  return b;
}

describe("definePlugin({channels}): the definition and register", () => {
  it("registers each granted channel entry, and skips one the owner didn't grant", async () => {
    const { plugin } = bridge();
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    expect(h.registered).toContainEqual({ port: "channels", id: "groups" });
    const none = pluginHarness(bridge().plugin, { pluginId: "chat-bridge", grants: { ports: { hooks: [{ path: "events" }] } } });
    await none.start();
    expect(none.registered.some((r) => r.port === "channels")).toBe(false);
  });

  it("refuses a bad definition at start", () => {
    const onReply = async () => {};
    expect(() => definePlugin({ channels: { a: { onReply }, b: { onReply }, c: { onReply } } })).toThrow(/at most 2/);
    expect(() => definePlugin({ channels: { "Bad--id": { onReply } } })).toThrow(/must match/);
    expect(() => definePlugin({ channels: { groups: {} as never } })).toThrow(/onReply/);
    expect(() => definePlugin({ channels: { groups: { onReply, onPair: "x" as never } } })).toThrow(/onPair/);
  });

  it("finds a pairing code in a message", () => {
    expect(findPairingCode("@bot orcie-7K3M9QXZ please")).toBe("orcie-7K3M9QXZ");
    expect(findPairingCode("orcie-7K3M9QXI")).toBeUndefined(); // I isn't Crockford
    expect(findPairingCode("no code")).toBeUndefined();
  });
});

describe("§3.2 pairing: channel.pair", () => {
  it("pairs a group with a fresh code, keeps the binding in kv and calls onPair", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    expect(seen.paired).toEqual([b.bindingRef]);
    expect(JSON.parse(h.kv.get(bindingKey(b.bindingRef)) ?? "null")).toEqual({ channel: "groups", tenant: "acme", group: "g-1", groupLabel: "Support" });
    expect(b.hookKey).toMatch(PLUGIN_HOOK_KEY);
    expect(h.pairingCode("groups")).toMatch(PLUGIN_CHANNEL_PAIR_CODE);
  });

  it("refuses a spent, expired or unknown code (bad_code), a bound group (group_bound) and a tenant off the list", async () => {
    const { h, tick } = await started();
    const pair = (p: Partial<{ code: string; group: string; tenant: string }>) => h.asPlugin("channel.pair", { channel: "groups", code: "orcie-00000000", tenant: "acme", group: "g-9", ...p });
    const code = h.pairingCode("groups");
    await expect(pair({ code, tenant: "other" })).rejects.toMatchObject({ code: "wrong_tenant" });
    await expect(pair({ code })).resolves.toMatchObject({ bindingRef: expect.any(String) });
    await expect(pair({ code, group: "g-10" })).rejects.toMatchObject({ code: "bad_code" });
    await expect(pair({ code: h.pairingCode("groups") })).rejects.toMatchObject({ code: "group_bound" });
    const late = h.pairingCode("groups");
    tick(PLUGIN_CHAT_CHANNEL_LIMITS.pairCodeTtlMs + 1);
    await expect(pair({ code: late, group: "g-11" })).rejects.toMatchObject({ code: "bad_code" });
  });

  it("locks pairing after 5 bad codes in 10 minutes, for 10 minutes", async () => {
    const { h, tick } = await started();
    const pair = (code: string) => h.asPlugin("channel.pair", { channel: "groups", code, tenant: "acme", group: "g-2" });
    for (let i = 0; i < PLUGIN_CHAT_CHANNEL_LIMITS.pairBadCodes; i++) await expect(pair("orcie-00000000")).rejects.toMatchObject({ code: "bad_code" });
    const good = h.pairingCode("groups");
    await expect(pair(good)).rejects.toMatchObject({ code: "pair_locked" });
    tick(PLUGIN_CHAT_CHANNEL_LIMITS.pairLockMs + 1);
    await expect(pair(h.pairingCode("groups"))).resolves.toMatchObject({ bindingRef: expect.any(String) });
  });

  it("an owner can bind by hand (the fallback); core treats it the same", async () => {
    const { h } = await started();
    const b = h.bind({ channel: "groups", tenant: "acme", group: "g-3", secrets: { BOT_SECRET: SECRET } });
    const res = await h.channelHook(b.hookKey, signed(event({ chat: "g-3" })));
    expect(res.status).toBe(200);
    expect(h.deliveries).toHaveLength(1);
  });
});

describe("§3.4 per-binding hook and hook.verify", () => {
  it("delivers a signed event, with bindingRef and requestId on the hook call", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    const res = await h.channelHook(b.hookKey, signed(event()));
    expect(res).toEqual({ status: 200, body: JSON.stringify({ seq: 1, thread: h.deliveries[0]?.thread }) });
    expect(seen.hookCalls.at(-1)).toMatchObject({ path: "events", bindingRef: b.bindingRef, requestId: expect.any(String) });
    expect(h.deliveries[0]).toMatchObject({ bindingRef: b.bindingRef, text: "hello bot", sender: { id: "u-1", name: "Ann" } });
    expect(h.verifies.at(-1)).toMatchObject({ slot: "BOT_SECRET", result: { ok: true } });
  });

  it("answers 404 for an unknown or revoked hook key without waking the plugin, and the install-wide path is closed", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    const calls = seen.hookCalls.length;
    expect(await h.channelHook("A".repeat(22), signed(event()))).toEqual({ status: 404 });
    await h.revoke(b.bindingRef);
    expect(await h.channelHook(b.hookKey, signed(event()))).toEqual({ status: 404 });
    expect(await h.hook("events", signed(event()))).toEqual({ status: 404 });
    expect(seen.hookCalls).toHaveLength(calls);
  });

  it("refuses a bad signature, a stale timestamp and a missing header", async () => {
    const { h } = await started();
    const b = await paired(h);
    expect(await h.channelHook(b.hookKey, signed(event(), OTHER_SECRET))).toEqual({ status: 401, body: "bad_signature" });
    expect(await h.channelHook(b.hookKey, signed(event(), SECRET, T0 - PLUGIN_CHAT_CHANNEL_LIMITS.timestampWindowMs - 1000))).toEqual({ status: 401, body: "stale" });
    const s = signed(event());
    expect(await h.channelHook(b.hookKey, { headers: { "x-ts": s.headers["X-Ts"] ?? "" }, body: s.body })).toEqual({ status: 401, body: "no_header" });
    expect(h.deliveries).toHaveLength(0);
  });

  it("checks a token scheme by header and by body field", async () => {
    const tokenBridge = (scheme: PluginHookVerifyScheme) => definePlugin({
      hooks: { async events(req, orcie) { const r = await orcie.hook.verify({ requestId: req.requestId ?? "", scheme, slot: "BOT_SECRET" }); return { status: r.ok ? 200 : 401, body: r.ok ? "" : r.code }; } },
      channels: { groups: { onReply: async () => {} } },
    });
    for (const [s, good, bad] of [
      [{ type: "token", header: "x-token" }, { headers: { "X-Token": SECRET }, body: "{}" }, { headers: { "X-Token": "nope" }, body: "{}" }],
      [{ type: "token", field: "token" }, { headers: {}, body: JSON.stringify({ token: SECRET }) }, { headers: {}, body: JSON.stringify({ other: 1 }) }],
    ] as const) {
      const h = pluginHarness(tokenBridge(s), { pluginId: "chat-bridge", grants: hookGrants, tenants: ["acme"] });
      await h.start();
      const b = h.bind({ channel: "groups", tenant: "acme", group: "g-1", secrets: { BOT_SECRET: SECRET } });
      expect(await h.channelHook(b.hookKey, good)).toMatchObject({ status: 200 });
      expect(await h.channelHook(b.hookKey, bad)).toMatchObject({ status: 401, body: "header" in s ? "bad_signature" : "no_header" });
    }
  });

  it("answers no_request after 4 verifies or 60 s, secret_scope for an install slot, no_secret for an empty slot", async () => {
    let req: HookRequest | undefined;
    let orcieRef: Orcie | undefined;
    const plugin = definePlugin({ hooks: { async events(r, orcie) { req = r; orcieRef = orcie; return { status: 202 }; } }, channels: { groups: { onReply: async () => {} } } });
    let now = T0;
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", grants: hookGrants, tenants: ["acme"], secrets: { INSTALL_TOKEN: OTHER_SECRET }, now: () => now });
    await h.start();
    const b = h.bind({ channel: "groups", tenant: "acme", group: "g-1", secrets: { BOT_SECRET: SECRET } });
    const empty = h.bind({ channel: "groups", tenant: "acme", group: "g-2" });
    await h.channelHook(b.hookKey, signed(event()));
    const verify = (slot = "BOT_SECRET") => (orcieRef as Orcie).hook.verify({ requestId: (req as HookRequest).requestId as string, scheme, slot });
    expect(await verify("INSTALL_TOKEN")).toEqual({ ok: false, code: "secret_scope" });
    expect(await verify()).toEqual({ ok: true });
    await verify();
    await verify();
    expect(await verify()).toEqual({ ok: false, code: "no_request" });
    await h.channelHook(b.hookKey, signed(event()));
    now += PLUGIN_CHAT_CHANNEL_LIMITS.requestIdTtlMs + 1;
    expect(await verify()).toEqual({ ok: false, code: "no_request" });
    now = T0;
    await h.channelHook(empty.hookKey, signed(event({ chat: "g-2" })));
    expect(await verify()).toEqual({ ok: false, code: "no_secret" });
  });

  it("a deliver without a verified requestId, with a reused one, or for another binding is refused", async () => {
    let last: HookRequest | undefined;
    const plugin = definePlugin({ hooks: { async events(r) { last = r; return { status: 202 }; } }, channels: { groups: { onReply: async () => {} } } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", grants: hookGrants, tenants: ["acme"], now: () => T0 });
    await h.start();
    const a = h.bind({ channel: "groups", tenant: "acme", group: "g-a", secrets: { BOT_SECRET: SECRET } });
    h.bind({ channel: "groups", tenant: "acme", group: "g-b", secrets: { BOT_SECRET: SECRET } });
    const deliver = (group: string, requestId?: string, n = "1") => h.asPlugin("channel.deliver", {
      channel: "groups", tenant: "acme", group, event: `e-${n}`, message: `m-${n}`, sender: { id: "u-1", name: "Ann" }, text: "hi", mention: true,
      ...(requestId !== undefined ? { requestId } : {}),
    });
    await expect(deliver("g-a")).rejects.toMatchObject({ code: "unverified" });
    await h.channelHook(a.hookKey, signed(event({ chat: "g-a" })));
    const rid = (last as HookRequest).requestId as string;
    await expect(deliver("g-a", rid)).rejects.toMatchObject({ code: "unverified" }); // not verified yet
    await h.asPlugin("hook.verify", { requestId: rid, scheme, slot: "BOT_SECRET" });
    await expect(deliver("g-b", rid)).rejects.toMatchObject({ code: "wrong_binding" });
    await expect(deliver("g-a", rid)).resolves.toMatchObject({ seq: 1 });
    await expect(deliver("g-a", rid, "2")).rejects.toMatchObject({ code: "unverified" }); // one event per request
  });

  it("an install-wide hook gives a requestId that verifies install slots only, and its deliveries need none", async () => {
    let last: HookRequest | undefined;
    const plugin = definePlugin({ hooks: { async all(r) { last = r; return { status: 200 }; } }, channels: { groups: { onReply: async () => {} } } });
    const h = pluginHarness(plugin, {
      pluginId: "chat-bridge", tenants: ["acme"], secrets: { INSTALL_TOKEN: OTHER_SECRET },
      grants: { ports: { hooks: [{ path: "all" }], channels: [{ id: "groups", label: "Chat groups", secrets: [{ name: "BOT_SECRET", label: "b", hosts: ["api.chat.example"] }] }] }, secrets: ["INSTALL_TOKEN"] },
    });
    await h.start();
    h.bind({ channel: "groups", tenant: "acme", group: "g-1", secrets: { BOT_SECRET: SECRET } });
    await h.hook("all", { headers: { "x-token": OTHER_SECRET }, body: "{}" });
    const requestId = (last as HookRequest).requestId as string;
    expect(last?.bindingRef).toBeUndefined();
    expect(await h.asPlugin("hook.verify", { requestId, scheme: { type: "token", header: "x-token" }, slot: "BOT_SECRET" })).toEqual({ ok: false, code: "secret_scope" });
    expect(await h.asPlugin("hook.verify", { requestId, scheme: { type: "token", header: "x-token" }, slot: "INSTALL_TOKEN" })).toEqual({ ok: true });
    await expect(h.asPlugin("channel.deliver", { channel: "groups", tenant: "acme", group: "g-1", event: "e", message: "m", sender: { id: "u", name: "U" }, text: "hi", mention: false }))
      .resolves.toMatchObject({ seq: 1 });
  });

  it("no secret value ever reaches the plugin (canary)", async () => {
    const { h } = await started();
    const b = await paired(h);
    await h.channelHook(b.hookKey, signed(event()));
    await h.channelHook(b.hookKey, signed(event({ event: "e-2" }), OTHER_SECRET));
    await h.reply(b.bindingRef, { text: "crash" });
    await h.revoke(b.bindingRef);
    for (const m of h.toPlugin) expect(JSON.stringify(m)).not.toMatch(/canary-/);
  });
});

describe("§4, §5, §6.2 channel.deliver", () => {
  const base = { channel: "groups", tenant: "acme", group: "g-1", event: "e-1", message: "m-1", sender: { id: "u-1", name: "Ann" }, text: "hi", mention: true };
  async function open() {
    const plugin = definePlugin({ channels: { groups: { onReply: async () => {} } } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", tenants: ["acme"], secrets: { INSTALL_TOKEN: OTHER_SECRET }, grants: { ports: { channels: [{ id: "groups", label: "g" }] }, secrets: ["INSTALL_TOKEN"] } });
    await h.start();
    return h;
  }

  it("refuses in the §4 order: not_granted, wrong_tenant, unbound_group, revoked, sender_blocked, then the text", async () => {
    const h = await open();
    const d = (p: Record<string, unknown>) => h.asPlugin("channel.deliver", { ...base, ...p });
    await expect(d({ channel: "other" })).rejects.toMatchObject({ code: "not_granted" });
    await expect(d({ tenant: "evil" })).rejects.toMatchObject({ code: "wrong_tenant" });
    await expect(d({})).rejects.toMatchObject({ code: "unbound_group" });
    const b = h.bind({ channel: "groups", tenant: "acme", group: "g-1", block: ["u-bad"] });
    await expect(d({ sender: { id: "u-bad", name: "B" } })).rejects.toMatchObject({ code: "sender_blocked" });
    await expect(d({ text: "x".repeat(PLUGIN_CHAT_CHANNEL_LIMITS.deliverTextChars + 1) })).rejects.toMatchObject({ code: "too_long" });
    await expect(d({ text: `here: ${OTHER_SECRET}` })).rejects.toMatchObject({ code: "holds_secret" });
    await expect(d({ text: "   " })).rejects.toMatchObject({ code: "empty" });
    h.bind({ channel: "groups", tenant: "acme", group: "g-l", allow: ["u-ok"] });
    await expect(d({ group: "g-l" })).rejects.toMatchObject({ code: "sender_not_allowed" });
    await expect(d({ group: "g-l", sender: { id: "u-ok", name: "Ok" } })).resolves.toMatchObject({ seq: 1 });
    await h.revoke(b.bindingRef);
    await expect(d({})).rejects.toMatchObject({ code: "revoked" });
    expect(h.deliveries).toHaveLength(1);
  });

  it("dedupes on the event and on the message, answering the first {seq, thread}", async () => {
    const h = await open();
    h.bind({ channel: "groups", tenant: "acme", group: "g-1" });
    const first = await h.asPlugin("channel.deliver", base);
    expect(await h.asPlugin("channel.deliver", { ...base, message: "m-2" })).toEqual({ ...(first as object), duplicate: true });
    expect(await h.asPlugin("channel.deliver", { ...base, event: "e-2" })).toEqual({ ...(first as object), duplicate: true });
    const both = await Promise.all([h.asPlugin("channel.deliver", { ...base, event: "e-3", message: "m-3" }), h.asPlugin("channel.deliver", { ...base, event: "e-3", message: "m-3" })]);
    expect(both.filter((r) => (r as { duplicate?: true }).duplicate === true)).toHaveLength(1);
    expect(h.deliveries).toHaveLength(2);
  });

  it("starts a thread per new message, and a follow-up lands in its root's thread", async () => {
    const h = await open();
    h.bind({ channel: "groups", tenant: "acme", group: "g-1" });
    const root = (await h.asPlugin("channel.deliver", base)) as { seq: number; thread: string };
    const next = (await h.asPlugin("channel.deliver", { ...base, event: "e-2", message: "m-2", thread: "m-1" })) as { seq: number; thread: string };
    const lost = (await h.asPlugin("channel.deliver", { ...base, event: "e-3", message: "m-3", thread: "m-unknown" })) as { seq: number; thread: string };
    const fresh = (await h.asPlugin("channel.deliver", { ...base, event: "e-4", message: "m-4" })) as { seq: number; thread: string };
    expect(next).toEqual({ seq: 2, thread: root.thread });
    expect(new Set([root.thread, lost.thread, fresh.thread]).size).toBe(3);
  });

  it("orcie.channel.deliver refuses empty and too long text before the round trip", async () => {
    let orcie: Orcie | undefined;
    const plugin = definePlugin({ hooks: { async x(_r, o) { orcie = o; return { status: 200 }; } }, channels: { groups: { onReply: async () => {} } } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", tenants: ["acme"] });
    await h.start();
    await h.hook("x");
    const sent = h.toPlugin.length;
    await expect((orcie as Orcie).channel.deliver({ ...base, text: "" })).rejects.toMatchObject({ code: "empty" });
    await expect((orcie as Orcie).channel.deliver({ ...base, text: "x".repeat(8001) })).rejects.toMatchObject({ code: "too_long" });
    expect(h.toPlugin.length).toBe(sent);
  });
});

describe("§7 channel.reply and §9 channel.unbound", () => {
  it("calls onReply with the binding's channel, the reply-to message and the key; a refusal and a crash come back as codes", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    await h.channelHook(b.hookKey, signed(event()));
    await h.channelHook(b.hookKey, signed(event({ id: "m-2", event: "e-2", replyTo: "m-1" })));
    const thread = h.deliveries[0]?.thread as string;
    expect(await h.reply(b.bindingRef, { text: "the answer" })).toEqual({ ok: true });
    expect(seen.replies[0]).toMatchObject({ bindingRef: b.bindingRef, channel: "groups", tenant: "acme", group: "g-1", replyTo: "m-2", threadRef: thread, text: "the answer", key: "3" });
    expect(await h.reply(b.bindingRef, { text: "fail" })).toEqual({ error: { code: "vendor_down" } });
    expect(await h.reply(b.bindingRef, { text: "crash" })).toEqual({ error: { code: "error" } });
    expect(h.logs.at(-1)).toMatchObject({ level: "error" });
    expect(await h.reply(b.bindingRef, { text: "y".repeat(5000) })).toEqual({ ok: true });
    expect(seen.replies.at(-1)?.text).toHaveLength(PLUGIN_CHAT_CHANNEL_LIMITS.replyTextChars);
  });

  it("Q150c: a reply core marks mode cloud reaches onReply as mode cloud; an unmarked one is own", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    await h.channelHook(b.hookKey, signed(event()));
    expect(await h.reply(b.bindingRef, { text: "shared", mode: "cloud" })).toEqual({ ok: true });
    expect(seen.replies.at(-1)).toMatchObject({ text: "shared", mode: "cloud" });
    expect(await h.reply(b.bindingRef, { text: "plain" })).toEqual({ ok: true });
    expect(seen.replies.at(-1)).toMatchObject({ text: "plain", mode: "own" });
  });

  it("a hand-made binding still reaches the one channel's onReply", async () => {
    const replies: ChannelReply[] = [];
    const plugin = definePlugin({ channels: { groups: { onReply: async (m) => { replies.push(m); } } } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", tenants: ["acme"] });
    await h.start();
    const b = h.bind({ channel: "groups", tenant: "acme", group: "g-1" });
    await h.asPlugin("channel.deliver", { channel: "groups", tenant: "acme", group: "g-1", event: "e", message: "m", sender: { id: "u", name: "U" }, text: "hi", mention: true });
    expect(await h.reply(b.bindingRef, { text: "ok" })).toEqual({ ok: true });
    expect(replies[0]).toMatchObject({ channel: "groups", group: "g-1", replyTo: "m" });
  });

  it("revoke sends channel.unbound, onUnbound runs, the kv entry goes, and a later reply is dropped", async () => {
    const { h, seen } = await started();
    const b = await paired(h);
    await h.channelHook(b.hookKey, signed(event()));
    expect(await h.revoke(b.bindingRef)).toEqual({ ok: true });
    expect(seen.unbound).toEqual([b.bindingRef]);
    expect(h.kv.has(bindingKey(b.bindingRef))).toBe(false);
    const before = seen.replies.length;
    expect(await h.reply(b.bindingRef, { text: "late" })).toEqual({ dropped: "revoked" });
    expect(seen.replies).toHaveLength(before);
  });
});
