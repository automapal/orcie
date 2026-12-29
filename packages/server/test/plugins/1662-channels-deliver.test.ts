// #1662 slice 2 [automapal-orcie-be-2]: core's chat-channel checks (docs/design/d1662-chat-channels.md §3.4, §4, §5, §12.2) against a
// real sqlite channel store: two bindings never cross, refusals are audited, a duplicate makes one line, `hook.verify` and the hook
// request gate, the dedupe-row cap, and the guest id. Fakes stand in for the room and the plugin.
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { openChannelSecret, openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { derive } from "../../src/adapters/server-key.js";
import { openSecret } from "../../src/adapters/sqlite-vault.js";
import { createPluginChatChannels, type GuestPost, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CANARY = "canary-secret-value-7f3a9c";
const entries: PluginChatChannelEntry[] = [
  { id: "groups", label: "Groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }] },
  { id: "plain", label: "Plain" },
];
const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: ["api.example.com"], secrets: ["APP_TOKEN"], people: [] };

function setup(opts: { eventCap?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1662dl-"));
  dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  const audit: Array<{ kind: string; detail: string }> = [];
  const posts: GuestPost[] = [];
  const pluginCalls: Array<{ method: string; params: unknown }> = [];
  let seq = 0;
  let clock = Date.UTC(2026, 11, 1, 12);
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7),
    audit: (kind, detail) => { audit.push({ kind, detail }); }, now: () => clock,
    pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: (p) => { posts.push(p); seq += 1; return { seq, threadSeq: p.parentSeq ?? seq }; },
    callPlugin: async (_pid, method, params) => { pluginCalls.push({ method, params }); return {}; },
    markChannelRemoved: () => undefined,
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
    ...(opts.eventCap !== undefined ? { eventCap: opts.eventCap } : {}),
  });
  const ctx: PluginChannelsCtx = {
    pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["groups", "plain"]), running: true,
    threadRef: () => "ref",
  };
  ch.setTenants("acme", ["T1"], "owner");
  const bind = (channelId: string, group: string, conv: string, extra: Record<string, unknown> = {}) =>
    ch.create("acme", { channelId, grant: "discuss", senders: "all", groupLabel: `#${group}`, conversationId: conv, agentId: "ag-1", tenant: "T1", group, ...extra }, "owner");
  const deliver = (channel: string, group: string, o: Record<string, unknown> = {}) => ch.call(ctx, "channel.deliver", {
    channel, tenant: "T1", group, event: "ev1", message: "m1", sender: { id: "U1", name: "Ann" }, text: "hello", mention: false, ...o,
  });
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code; } };
  return { ch, store, ctx, audit, posts, pluginCalls, bind, deliver, code, tick: (ms: number) => { clock += ms; }, now: () => clock };
}

const keyOf = (address: string | undefined) => (address ?? "").split("/").at(-1) as string;
const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
const SIG = { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" };

describe("#1662 s2: channel.deliver", () => {
  it("two bindings in one workspace never cross (acceptance 1)", async () => {
    const t = setup();
    const a = t.bind("plain", "G1", "c-a").binding.bindingId;
    const b = t.bind("plain", "G2", "c-b").binding.bindingId;
    await t.deliver("plain", "G1", { event: "e1", message: "m1", text: "to A" });
    await t.deliver("plain", "G2", { event: "e2", message: "m2", text: "to B" });
    // The same vendor event and message ids in the other group are a separate line.
    await t.deliver("plain", "G2", { event: "e1", message: "m1", text: "to B again" });
    expect(t.posts.map((p) => [p.binding.bindingId, p.binding.conversationId, p.text])).toEqual([
      [a, "c-a", "to A"], [b, "c-b", "to B"], [b, "c-b", "to B again"],
    ]);
    // A sender's guest id is per binding.
    expect(t.posts[0]!.senderId).not.toBe(t.posts[1]!.senderId);
    expect(t.posts[0]!.senderName).toBe("Ann (guest · Acme · #G1)");
  });

  it("wrong tenant, unbound group and blocked sender are refused and audited (acceptance 3)", async () => {
    const t = setup();
    const bid = t.bind("plain", "G1", "c-a").binding.bindingId;
    expect(await t.code(t.deliver("plain", "G1", { tenant: "T9" }))).toBe("wrong_tenant");
    expect(await t.code(t.deliver("plain", "G7"))).toBe("unbound_group");
    t.ch.addSender("acme", bid, { rule: "block", label: "Spammer", senderId: "U1" }, "owner");
    expect(await t.code(t.deliver("plain", "G1"))).toBe("sender_blocked");
    // An unregistered entry, and a stopped plugin, are not granted.
    expect(await t.code(t.ch.call({ ...t.ctx, registered: new Set() }, "channel.deliver", {
      channel: "plain", tenant: "T1", group: "G1", event: "e", message: "m", sender: { id: "U2", name: "B" }, text: "x", mention: false,
    }))).toBe("not_granted");
    expect(t.posts).toEqual([]);
    expect(t.audit.filter((l) => l.kind === "channel.refused").map((l) => l.detail)).toEqual([
      "acme - wrong_tenant", "acme - unbound_group", `acme ${bid} sender_blocked`, "acme - not_granted",
    ]);
    // Vendor ids never reach the audit.
    expect(JSON.stringify(t.audit)).not.toMatch(/\bU1\b|\bT9\b|\bG7\b/);
  });

  it("the same event twice, and the same message under two events, in parallel, make one line (acceptance 4)", async () => {
    const t = setup();
    t.bind("plain", "G1", "c-a");
    const rs = await Promise.allSettled([
      t.deliver("plain", "G1", { event: "e1", message: "m1" }),
      t.deliver("plain", "G1", { event: "e1", message: "m1" }),
      t.deliver("plain", "G1", { event: "e2", message: "m1" }),
    ]);
    expect(t.posts).toHaveLength(1);
    const ok = rs.filter((r): r is PromiseFulfilledResult<any> => r.status === "fulfilled").map((r) => r.value);
    expect(ok[0]).toEqual({ seq: 1, thread: "1.ref" });
    for (const v of ok.slice(1)) expect(v).toEqual({ seq: 1, thread: "1.ref", duplicate: true });
    // In process the first reserve settles before the next runs, so the copies are duplicates, not pending.
    expect(ok).toHaveLength(3);
    expect(t.audit.filter((l) => l.kind === "channel.delivered")).toHaveLength(1);
    expect(t.audit.filter((l) => l.kind === "channel.duplicate")).toHaveLength(1);
  });

  it("at the channel_events cap a new delivery is events_full and a retried event is still a duplicate", async () => {
    const t = setup({ eventCap: 4 });
    t.bind("plain", "G1", "c-a");
    await t.deliver("plain", "G1", { event: "e1", message: "m1" });
    await t.deliver("plain", "G1", { event: "e2", message: "m2" });
    expect(await t.code(t.deliver("plain", "G1", { event: "e3", message: "m3" }))).toBe("events_full");
    expect(await t.deliver("plain", "G1", { event: "e1", message: "m1" })).toMatchObject({ seq: 1, duplicate: true });
    expect(t.posts).toHaveLength(2);
  });

  it("the guest id is guest:<binding>:<32 hex>, and a rule by guest id blocks that sender", async () => {
    const t = setup();
    const bid = t.bind("plain", "G1", "c-a").binding.bindingId;
    await t.deliver("plain", "G1", { event: "e1", message: "m1" });
    const gid = t.posts[0]!.senderId;
    expect(gid).toMatch(/^guest:[0-9a-f]{32}:[0-9a-f]{32}$/);
    expect(gid.split(":")[1]).toBe(bid);
    expect(t.ch.guestIdOf(bid, "T1", "U1")).toBe(gid);
    t.ch.addSender("acme", bid, { rule: "block", label: "Ann", guestId: gid }, "owner");
    expect(await t.code(t.deliver("plain", "G1", { event: "e2", message: "m2" }))).toBe("sender_blocked");
    // Another sender still gets in.
    await t.deliver("plain", "G1", { event: "e3", message: "m3", sender: { id: "U2", name: "Bo" } });
    expect(t.posts).toHaveLength(2);
  });

  it("a revoked binding refuses and tells the plugin it is unbound", async () => {
    const t = setup();
    const bid = t.bind("plain", "G1", "c-a").binding.bindingId;
    await t.ch.revoke("acme", bid, "owner");
    expect(await t.code(t.deliver("plain", "G1"))).toBe("revoked");
    expect(t.pluginCalls).toEqual([{ method: "channel.unbound", params: { bindingRef: expect.any(String) } }]);
  });
});

describe("#1662 s2: hook.verify (§3.4)", () => {
  async function hooked(t: ReturnType<typeof setup>, group: string, secret = CANARY) {
    const made = t.bind("groups", group, `c-${group}`, { secrets: { BOT_SECRET: secret } });
    const key = keyOf(made.binding.hookAddress);
    const hit = t.ch.lookup("acme", "events", key);
    expect(hit).toEqual({ bindingId: made.binding.bindingId, bindingRef: expect.any(String) });
    return { bid: made.binding.bindingId, key };
  }
  const verify = (t: ReturnType<typeof setup>, requestId: string, scheme: unknown = SIG, slot = "BOT_SECRET") =>
    t.ch.call(t.ctx, "hook.verify", { requestId, slot, scheme }) as Promise<{ ok: boolean; code?: string }>;

  it("a good signature delivers; a bad or stale one and a missing or reused requestId are unverified", async () => {
    const t = setup();
    const { bid } = await hooked(t, "G1");
    const body = '{"text":"hi"}';
    // Good.
    const good = t.ch.openRequest("acme", "events", bid, { "X-Sig": hmacHex(CANARY, body) }, Buffer.from(body));
    expect(await verify(t, good)).toEqual({ ok: true });
    expect(await t.deliver("groups", "G1", { requestId: good, event: "e1", message: "m1" })).toEqual({ seq: 1, thread: "1.ref" });
    // Reused.
    expect(await t.code(t.deliver("groups", "G1", { requestId: good, event: "e2", message: "m2" }))).toBe("unverified");
    // Missing, unknown.
    expect(await t.code(t.deliver("groups", "G1", { event: "e3", message: "m3" }))).toBe("unverified");
    expect(await t.code(t.deliver("groups", "G1", { requestId: "rq_nope", event: "e3", message: "m3" }))).toBe("unverified");
    // Bad signature: verify says so and the request can't deliver.
    const bad = t.ch.openRequest("acme", "events", bid, { "x-sig": hmacHex("other", body) }, Buffer.from(body));
    expect(await verify(t, bad)).toEqual({ ok: false, code: "bad_signature" });
    expect(await t.code(t.deliver("groups", "G1", { requestId: bad, event: "e4", message: "m4" }))).toBe("unverified");
    // Stale: a timestamp outside the window.
    const ts = String(Math.floor(t.now() / 1000) - 600);
    const tsScheme = { ...SIG, signed: "timestamp.body", timestampHeader: "X-Ts" };
    const stale = t.ch.openRequest("acme", "events", bid, { "x-sig": hmacHex(CANARY, `${ts}.${body}`), "x-ts": ts }, Buffer.from(body));
    expect(await verify(t, stale, tsScheme)).toEqual({ ok: false, code: "stale" });
    // A fresh one under the same scheme passes.
    const ts2 = String(Math.floor(t.now() / 1000));
    const fresh = t.ch.openRequest("acme", "events", bid, { "x-sig": hmacHex(CANARY, `${ts2}.${body}`), "x-ts": ts2 }, Buffer.from(body));
    expect(await verify(t, fresh, tsScheme)).toEqual({ ok: true });
    // An expired request id.
    t.tick(61_000);
    expect(await t.code(t.deliver("groups", "G1", { requestId: fresh, event: "e5", message: "m5" }))).toBe("unverified");
    expect(await verify(t, fresh, tsScheme)).toEqual({ ok: false, code: "no_request" });
    expect(t.posts).toHaveLength(1);
    expect(t.audit.filter((l) => l.kind === "plugin.hook").map((l) => l.detail)).toEqual([
      `acme events ${bid} 401 bad_signature`, `acme events ${bid} 401 stale`,
    ]);
  });

  it("binding A's request can't deliver to B (wrong_binding); a slot outside the binding is secret_scope", async () => {
    const t = setup();
    const a = await hooked(t, "GA");
    await hooked(t, "GB", "b-secret");
    const body = "{}";
    const rq = t.ch.openRequest("acme", "events", a.bid, { "x-sig": hmacHex(CANARY, body) }, Buffer.from(body));
    expect(await verify(t, rq)).toEqual({ ok: true });
    expect(await t.code(t.deliver("groups", "GB", { requestId: rq }))).toBe("wrong_binding");
    expect(await verify(t, rq, SIG, "APP_TOKEN")).toEqual({ ok: false, code: "secret_scope" });
    expect(t.posts).toEqual([]);
  });

  it("an unknown or revoked hook key finds no binding, and no secret value reaches the plugin (canary)", async () => {
    const t = setup();
    const { bid, key } = await hooked(t, "G1");
    expect(t.ch.lookup("acme", "events", "A".repeat(22))).toBeUndefined();
    expect(t.ch.lookup("acme", "events", "short")).toBeUndefined();
    expect(t.ch.lookup("acme", "other-path", key)).toBeUndefined();
    expect(t.ch.lookup("nobody", "events", key)).toBeUndefined();
    // A new key retires the old one.
    const fresh = keyOf(t.ch.newHookKey("acme", bid, "owner").hookAddress);
    expect(t.ch.lookup("acme", "events", key)).toBeUndefined();
    expect(t.ch.lookup("acme", "events", fresh)).toMatchObject({ bindingId: bid });
    // Everything the plugin and the owner can see, and the audit, holds no secret value.
    const body = "{}";
    const seen: unknown[] = [];
    for (const sig of [hmacHex(CANARY, body), "00"]) {
      const rq = t.ch.openRequest("acme", "events", bid, { "x-sig": sig }, Buffer.from(body));
      seen.push(await verify(t, rq), await verify(t, rq, { type: "token", header: "X-Sig" }));
    }
    seen.push(t.ch.view("acme"), t.ch.lookup("acme", "events", fresh), t.ch.create("acme", {
      channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#G2", conversationId: "c-2", agentId: "ag-1", secrets: { BOT_SECRET: CANARY },
    }, "owner"));
    await t.ch.revoke("acme", bid, "owner");
    expect(t.ch.lookup("acme", "events", fresh)).toBeUndefined();
    seen.push(t.audit, t.pluginCalls);
    expect(JSON.stringify(seen)).not.toContain(CANARY);
    // Sealed at rest, too.
    expect(t.store.secret(t.ch.view("acme").bindings.find((b) => b.state === "pairing")!.bindingId, "BOT_SECRET")).not.toContain(CANARY);
  });

  it("a sealed slot opens with exactly the key and namespace channel.reply's fetch uses, and only for its own binding and slot", async () => {
    const t = setup();
    const { bid } = await hooked(t, "G1");
    const other = (await hooked(t, "G2", "other-secret")).bid;
    const sealed = t.store.secret(bid, "BOT_SECRET")!;
    // The read #1741 makes when it fills a slot (server.ts): derive(serverKey, "channel-secrets"), `channel:${bindingId}`, slot.
    expect(openSecret(derive(Buffer.alloc(32, 7), "channel-secrets"), `channel:${bid}`, "BOT_SECRET", sealed)).toBe(CANARY);
    expect(openChannelSecret(Buffer.alloc(32, 7), bid, "BOT_SECRET", sealed)).toBe(CANARY);
    expect(() => openChannelSecret(Buffer.alloc(32, 7), other, "BOT_SECRET", sealed)).toThrow();
    expect(() => openChannelSecret(Buffer.alloc(32, 7), bid, "OTHER", sealed)).toThrow();
    expect(() => openChannelSecret(Buffer.alloc(32, 8), bid, "BOT_SECRET", sealed)).toThrow();
  });
});
