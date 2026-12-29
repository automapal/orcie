// #1662 slice 3 [automapal-orcie-be]: channel.reply (docs/design/d1662-chat-channels.md §7) and revoke / disable / remove (§9,
// acceptance 5). The domain runs on a fake channel store, a fake plugin host and hand-fired timers.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PLUGIN_CHAT_CHANNEL_LIMITS as L } from "@orcie/contract";
import { CHANNEL_REPLY_MORE, createChannelReplies, cutChannelReply, type ChannelReplyRequest } from "../../src/domain/channel-replies.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import type { ChannelBindingRow } from "../../src/ports.js";

type Answer = "ok" | "dropped" | { code: string };

function setup(o: { answers?: Answer[]; hold?: boolean } = {}) {
  let now = 1_000_000;
  const rows = new Map<string, ChannelBindingRow>();
  const routes = new Map<string, { group: string; lastMessage: string }>();
  const add = (bindingId: string, extra: Partial<ChannelBindingRow> = {}) => rows.set(bindingId, {
    bindingId, pluginId: "teams", channelId: "chat", groupLabel: "Sales", conversationId: "c1", agentId: "a1", grant: "discuss",
    senders: "all", state: "on", createdBy: "owner", createdAt: 0, hasHookKey: false, tenant: "T", group: "G", ...extra,
  } as ChannelBindingRow);
  const channels = {
    get: (pluginId: string, bindingId: string) => { const r = rows.get(bindingId); return r && r.pluginId === pluginId ? r : undefined; },
    list: (pluginId: string) => [...rows.values()].filter((r) => r.pluginId === pluginId),
    inConversation: (cid: string) => [...rows.values()].filter((r) => r.conversationId === cid),
    revoke: (bindingId: string, by: string, at: number) => {
      const r = rows.get(bindingId);
      if (!r || r.state === "revoked") return false;
      rows.set(bindingId, { ...r, state: "revoked", revokedBy: by, revokedAt: at });
      return true;
    },
    route: (bindingId: string, threadSeq: number) => routes.get(`${bindingId}/${threadSeq}`),
  };
  const calls: Array<{ pluginId: string; req: ChannelReplyRequest; live: () => boolean; done: (a: Answer) => void }> = [];
  const answers = [...(o.answers ?? [])];
  const unbound: string[] = [];
  const host = {
    channelReply: (pluginId: string, req: ChannelReplyRequest, live: () => boolean) => new Promise<Answer>((done) => {
      calls.push({ pluginId, req, live, done });
      if (!o.hold) done(answers.length ? answers.shift()! : "ok");
    }),
    channelUnbound: (_p: string, bindingId: string) => { unbound.push(bindingId); },
  };
  const audit: Array<{ kind: string; detail?: string }> = [];
  const marks: Array<{ cid: string; seq: number; state: string; groupLabel?: string }> = [];
  const removed: string[] = [];
  const timers: Array<{ fn: () => void; ms: number; off: boolean }> = [];
  const replies = createChannelReplies({
    channels, host, now: () => now, redact: (t) => t.replace(/sk-[a-z0-9]+/g, "[secret]"),
    audit: { record: (e: unknown) => { audit.push(e as { kind: string; detail?: string }); }, recent: () => [] } as never,
    mark: (cid, seq, m) => marks.push({ cid, seq, ...m }),
    markRemoved: (b) => removed.push(b),
    setTimer: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return { cancel: () => { t.off = true; } }; },
  });
  const fire = async () => { const t = timers.find((x) => !x.off); if (!t) throw new Error("no timer"); t.off = true; t.fn(); await flush(); return t.ms; };
  return { rows, routes, add, calls, unbound, audit, marks, removed, timers, replies, fire, tick: (ms: number) => { now += ms; } };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const details = (s: { audit: Array<{ kind: string; detail?: string }> }, kind: string) => s.audit.filter((a) => a.kind === kind).map((a) => a.detail);

describe("#1662 §7 channel.reply", () => {
  it("sends only the binding agent's post in a routed thread, to the route's group, replying to its last message, keyed by seq", async () => {
    const s = setup();
    s.add("b1");
    s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "hi sk-abc123" });
    s.replies.agentPosted({ conversationId: "c1", seq: 13, threadSeq: 10, agentId: "a2", text: "another agent" });
    s.replies.agentPosted({ conversationId: "c1", seq: 14, threadSeq: 11, agentId: "a1", text: "unrouted thread" });
    await flush();
    expect(s.calls.map((c) => c.req)).toEqual([{ bindingId: "b1", channelId: "chat", conversationId: "c1", threadSeq: 10, group: "G", replyTo: "m9", text: "hi [secret]", key: "12" }]);
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 ok"]);
    expect(JSON.stringify(s.audit)).not.toMatch(/hi|m9|"G"/);
  });

  it("cuts at 4000 code points with a note and no link", () => {
    const long = "😀".repeat(L.replyTextChars + 5);
    const cut = cutChannelReply(long);
    expect([...cut].length).toBe(L.replyTextChars);
    expect(cut.endsWith(CHANNEL_REPLY_MORE)).toBe(true);
    expect(cut).not.toMatch(/https?:/);
    expect(cutChannelReply("short")).toBe("short");
  });

  it("retries stopped/timeout 3 times within 2 minutes with the same key, then fails and marks the line", async () => {
    const s = setup({ answers: [{ code: "stopped" }, { code: "timeout" }, { code: "stopped" }, { code: "stopped" }] });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    let total = 0;
    for (let i = 0; i < L.replyRetries; i++) total += await s.fire();
    expect(total).toBeLessThanOrEqual(L.replyRetryWindowMs);
    expect(s.calls).toHaveLength(1 + L.replyRetries);
    expect(new Set(s.calls.map((c) => c.req.key))).toEqual(new Set(["12"]));
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 failed"]);
    expect(s.marks).toEqual([{ cid: "c1", seq: 12, state: "failed", groupLabel: "Sales" }]);
    expect(s.replies.pending()).toBe(0);
  });

  it("another error fails at once with its code", async () => {
    const s = setup({ answers: [{ code: "bad_group" }] });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 error bad_group"]);
    expect(s.marks[0]?.state).toBe("failed");
  });

  it("limits 10 per thread per 10 minutes and 500 per binding a day, marking the line limited", async () => {
    const s = setup();
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" }); s.routes.set("b1/20", { group: "G", lastMessage: "m19" });
    for (let i = 0; i < L.repliesPerThread + 1; i++) s.replies.agentPosted({ conversationId: "c1", seq: 100 + i, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    expect(s.calls).toHaveLength(L.repliesPerThread);
    expect(details(s, "channel.reply")).toContain(`teams b1 c1 ${100 + L.repliesPerThread} limited`);
    expect(s.marks).toEqual([{ cid: "c1", seq: 100 + L.repliesPerThread, state: "limited", groupLabel: "Sales" }]);
    s.tick(L.replyWindowMs + 1);
    s.replies.agentPosted({ conversationId: "c1", seq: 200, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    expect(s.calls).toHaveLength(L.repliesPerThread + 1);
    // the day cap, across threads
    const t = setup();
    t.add("b1");
    for (let i = 0; i < L.repliesPerBindingDay; i++) t.routes.set(`b1/${i}`, { group: "G", lastMessage: "m" });
    t.routes.set(`b1/${L.repliesPerBindingDay}`, { group: "G", lastMessage: "m" });
    for (let i = 0; i <= L.repliesPerBindingDay; i++) t.replies.agentPosted({ conversationId: "c1", seq: 1000 + i, threadSeq: i, agentId: "a1", text: "x" });
    await flush();
    expect(t.calls).toHaveLength(L.repliesPerBindingDay);
    expect(t.marks.map((m) => m.state)).toEqual(["limited"]);
  });
});

describe("#1662 §9 revoke, disable, remove (acceptance 5)", () => {
  it("a post right after revoke is refused, and a reply in flight is dropped before the plugin is asked", async () => {
    const s = setup({ hold: true });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "in flight" });
    expect(s.calls).toHaveLength(1);
    expect(s.replies.revoke("teams", "b1", "owner")).toBe(true);
    // the host asks `live` right before writing to the plugin: it must be false now
    expect(s.calls[0]!.live()).toBe(false);
    s.calls[0]!.done("ok"); // even if the plugin answered, the job is already dropped
    s.replies.agentPosted({ conversationId: "c1", seq: 13, threadSeq: 10, agentId: "a1", text: "after revoke" });
    await flush();
    expect(s.calls).toHaveLength(1);
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 dropped revoked", "teams b1 c1 13 dropped revoked"]);
    expect(details(s, "channel.revoked")).toEqual(["teams b1 owner"]);
    expect(s.unbound).toEqual(["b1"]);
    expect(s.removed).toEqual([]); // revoke keeps guest lines unlabelled
    expect(s.replies.revoke("teams", "b1", "owner")).toBe(false);
    expect(s.unbound).toEqual(["b1"]);
  });

  it("a reply waiting for a retry is dropped on revoke and never retried", async () => {
    const s = setup({ answers: [{ code: "stopped" }] });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    expect(s.replies.pending("b1")).toBe(1);
    s.replies.revoke("teams", "b1", "owner");
    expect(s.replies.pending("b1")).toBe(0);
    expect(s.timers.every((t) => t.off)).toBe(true);
    expect(s.calls).toHaveLength(1);
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 dropped revoked"]);
  });

  it("a binding revoked in the store between retries is read again and dropped (no cache)", async () => {
    const s = setup({ answers: [{ code: "stopped" }] });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    s.rows.set("b1", { ...s.rows.get("b1")!, state: "revoked" });
    await s.fire();
    expect(s.calls).toHaveLength(1);
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 dropped revoked"]);
  });

  it("a disabled plugin (stopped) keeps the reply queued up to 2 minutes, then fails it; the binding stays", async () => {
    const s = setup({ answers: Array.from({ length: 4 }, () => ({ code: "stopped" })) });
    s.add("b1"); s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    await flush();
    while (s.timers.some((t) => !t.off)) await s.fire();
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 failed"]);
    expect(s.rows.get("b1")!.state).toBe("on");
    expect(s.unbound).toEqual([]);
  });

  it("plugin remove revokes every binding by plugin remove, drops replies and labels guest lines", async () => {
    const s = setup({ hold: true });
    s.add("b1"); s.add("b2", { conversationId: "c2" }); s.add("b3", { state: "revoked" });
    s.routes.set("b1/10", { group: "G", lastMessage: "m9" });
    s.replies.agentPosted({ conversationId: "c1", seq: 12, threadSeq: 10, agentId: "a1", text: "x" });
    s.replies.pluginRemoved("teams");
    expect([...s.rows.values()].every((r) => r.state === "revoked")).toBe(true);
    expect(details(s, "channel.revoked")).toEqual(["teams b1 by plugin remove", "teams b2 by plugin remove"]);
    expect(s.unbound).toEqual(["b1", "b2"]);
    expect(s.removed).toEqual(["b1", "b2"]);
    expect(details(s, "channel.reply")).toEqual(["teams b1 c1 12 dropped revoked"]);
    expect(s.calls[0]!.live()).toBe(false);
  });
});

describe("#1662 §7 stores", () => {
  it("reads a thread's route and marks an agent line's reply, publishing it again", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-1662s3-"));
    try {
      const ch = openSqliteChannels(dir, "w");
      ch.addRoute("b1", 10, "G", "m1", "m1");
      ch.addRoute("b1", 10, "G", "m1", "m7");
      expect(ch.route("b1", 10)).toEqual({ group: "G", lastMessage: "m7" });
      expect(ch.route("b1", 11)).toBeUndefined();
      expect(ch.route("b2", 10)).toBeUndefined();
      ch.close();
      const store = openSqliteStore(dir, { now: () => new Date(Date.UTC(2026, 11, 29)) }, "w");
      const a = store.createAgent({ name: "Helper", providerId: "fake", model: "m" });
      const owner = store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "q" });
      const agent = store.append({ conversationId: a.dmId, senderId: a.id, senderName: "Helper", senderRole: "agent", text: "answer" });
      if (owner.status !== "created" || agent.status !== "created") throw new Error("append");
      const seen: string[] = [];
      store.onEvent((_id, json) => seen.push(json));
      expect(store.setChannelReply!(a.dmId, owner.message.seq, { state: "failed" })).toBeUndefined();
      const v = store.setChannelReply!(a.dmId, agent.message.seq, { state: "failed", groupLabel: "Sales" });
      expect(v?.channelReply).toEqual({ state: "failed", groupLabel: "Sales" });
      expect(seen.some((j) => j.includes('"channelReply"'))).toBe(true);
      expect(store.messages(a.dmId, {})?.find((m) => m.seq === agent.message.seq)?.channelReply).toEqual({ state: "failed", groupLabel: "Sales" });
      store.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
