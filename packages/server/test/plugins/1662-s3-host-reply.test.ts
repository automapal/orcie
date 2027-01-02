// #1662 slice 3 [automapal-orcie-be]: the plugin host's side of channel.reply and channel.unbound (docs/design/d1662-chat-channels.md
// §7, §7.3, §9 step 4). A fake process stands in for the container and records what it is asked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { ChannelReplyRequest } from "../../src/domain/channel-replies.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Msg = Record<string, unknown> & { id?: number; method?: string; params?: Record<string, unknown> };

/** Registers the "groups" channel, then says ready. Calls other than initialize wait for `answer` when `hold` is on. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly asked: Array<{ method: string; params: Record<string, unknown>; answer: () => void }> = [];
  hold = false;
  constructor(readonly spec: PluginProcessSpec) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      const answer = () => this.send({ jsonrpc: "2.0", id: m.id, result: { ok: true } });
      if (m.method === "initialize") {
        answer();
        void (async () => { await this.call("register", { port: "channels", id: "groups" }); await this.call("ready", {}); })();
        return;
      }
      this.asked.push({ method: m.method, params: m.params ?? {}, answer });
      if (!this.hold) answer();
    } else this.waiting.get(m.id as number)?.(m);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

let dir = "";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function setup(o: { isSharedScope?: (pid: string, scope: { readonly bindingId: string; readonly channelId: string }) => boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1662s3h-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const audit: string[] = [];
  const a = { record: (e: AuditEvent) => { audit.push(`${e.kind} ${e.detail ?? ""}`); }, recent: () => [] } as never;
  const now = () => new Date("2026-12-29T10:00:00Z");
  const procs: FakePlugin[] = [];
  const store = openSqlitePlugins(dir, "w1");
  const host = createPluginHost({
    notifier: createNotifier({ prefs, audit: a, now }), prefs, store, audit: a, now, serverKey: { load: () => Buffer.alloc(32, 7) },
    processes: (spec) => { const p = new FakePlugin(spec); procs.push(p); return p; },
    ...(o.isSharedScope ? { isSharedScope: o.isSharedScope } : {}),
  });
  const plugin: InstalledPlugin = {
    pluginId: "acme-chat", packageDir: "/srv/plugins/acme-chat", entry: "index.js", name: "Acme Chat",
    grants: { ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Chat groups", hook: "events" }] }, net: [], secrets: [], people: [] },
  };
  return { host, plugin, procs, store, audit, proc: () => procs.at(-1)! };
}
const req = (o: Partial<ChannelReplyRequest> = {}): ChannelReplyRequest =>
  ({ bindingId: "b1", channelId: "groups", conversationId: "c1", threadSeq: 10, group: "G", replyTo: "m9", text: "hi", key: "12", ...o });

describe("#1662 §7 host channel.reply", () => {
  it("sends the opaque refs, the route and the key; the binding is in scope only while it runs", async () => {
    const s = setup();
    s.host.add(s.plugin);
    await settle();
    s.proc().hold = true;
    const p = s.host.channelReply("acme-chat", req(), () => true);
    await settle();
    const got = s.proc().asked.find((x) => x.method === "channel.reply")!;
    expect(got.params).toEqual({ bindingRef: s.host.bindingRef("acme-chat", "b1"), group: "G", replyTo: "m9", threadRef: expect.stringMatching(/^10\.[A-Za-z0-9_-]+$/), text: "hi", key: "12" });
    expect(got.params.bindingRef).not.toContain("b1");
    expect(s.host.bindingRef("acme-chat", "b1")).not.toBe(s.host.bindingRef("acme-chat", "b2"));
    expect(s.host.bindingScope("acme-chat")).toEqual({ bindingId: "b1", channelId: "groups" });
    got.answer();
    expect(await p).toBe("ok");
    expect(s.host.bindingScope("acme-chat")).toBeUndefined();
  });

  it("Q150c: a shared-mode binding's reply carries mode cloud; any other binding's carries no mode", async () => {
    const s = setup({ isSharedScope: (pid, scope) => pid === "acme-chat" && scope.bindingId === "b1" && scope.channelId === "groups" });
    s.host.add(s.plugin);
    await settle();
    s.proc().hold = true;
    const p = s.host.channelReply("acme-chat", req(), () => true);
    await settle();
    const got = s.proc().asked.find((x) => x.method === "channel.reply")!;
    expect(got.params).toMatchObject({ text: "hi", mode: "cloud" });
    got.answer();
    expect(await p).toBe("ok");
    const q = s.host.channelReply("acme-chat", req({ bindingId: "b2" }), () => true);
    await settle();
    const own = s.proc().asked.filter((x) => x.method === "channel.reply").at(-1)!;
    expect(own.params).not.toHaveProperty("mode");
    own.answer();
    expect(await q).toBe("ok");
  });

  it("a binding revoked before the write is dropped and the plugin is never asked", async () => {
    const s = setup();
    s.host.add(s.plugin);
    await settle();
    expect(await s.host.channelReply("acme-chat", req(), () => false)).toBe("dropped");
    expect(s.proc().asked.filter((x) => x.method === "channel.reply")).toHaveLength(0);
  });

  it("a channel the plugin didn't register, or a plugin not running, is stopped", async () => {
    const s = setup();
    expect(await s.host.channelReply("acme-chat", req(), () => true)).toEqual({ code: "stopped" });
    s.host.add(s.plugin);
    await settle();
    expect(await s.host.channelReply("acme-chat", req({ channelId: "other" }), () => true)).toEqual({ code: "stopped" });
  });

  it("one reply per plugin at a time, so the scope is one binding; a revoke while waiting in line drops the second", async () => {
    const s = setup();
    s.host.add(s.plugin);
    await settle();
    s.proc().hold = true;
    let live2 = true;
    const p1 = s.host.channelReply("acme-chat", req(), () => true);
    const p2 = s.host.channelReply("acme-chat", req({ bindingId: "b2", key: "13" }), () => live2);
    await settle();
    expect(s.proc().asked.filter((x) => x.method === "channel.reply")).toHaveLength(1);
    expect(s.host.bindingScope("acme-chat")?.bindingId).toBe("b1");
    live2 = false;
    s.proc().asked[0]!.answer();
    expect(await p1).toBe("ok");
    expect(await p2).toBe("dropped");
    expect(s.proc().asked.filter((x) => x.method === "channel.reply")).toHaveLength(1);
    expect(s.host.bindingScope("acme-chat")).toBeUndefined();
  });
});

describe("#1662 §9 step 4 host channel.unbound", () => {
  it("sends the binding's ref; one asked before ready is kept and sent at ready", async () => {
    const s = setup();
    s.host.add(s.plugin);
    s.host.channelUnbound("acme-chat", "b1");
    expect(s.store.queuedUnbounds!("acme-chat")).toEqual([s.host.bindingRef("acme-chat", "b1")]);
    await settle();
    expect(s.proc().asked.filter((x) => x.method === "channel.unbound").map((x) => x.params)).toEqual([{ bindingRef: s.host.bindingRef("acme-chat", "b1") }]);
    expect(s.store.queuedUnbounds!("acme-chat")).toEqual([]);
    s.host.channelUnbound("acme-chat", "b2");
    await settle();
    expect(s.proc().asked.filter((x) => x.method === "channel.unbound")).toHaveLength(2);
    expect(s.audit.filter((x) => x.startsWith("channel.unbound"))).toEqual(["channel.unbound acme-chat queued", "channel.unbound acme-chat ok", "channel.unbound acme-chat ok"]);
    expect(JSON.stringify(s.audit)).not.toContain(s.host.bindingRef("acme-chat", "b1"));
  });

  it("a ref handed over by slice 2's revoke is queued the same way while the plugin can't take it [automapal-orcie-be]", async () => {
    const s = setup();
    s.host.add(s.plugin);
    const ref = s.host.bindingRef("acme-chat", "b3");
    s.host.channelUnboundRef("acme-chat", ref);
    s.host.channelUnboundRef("acme-chat", "");
    s.host.channelUnboundRef("nobody", ref);
    expect(s.store.queuedUnbounds!("acme-chat")).toEqual([ref]);
    expect(s.store.queuedUnbounds!("nobody")).toEqual([]);
    await settle();
    expect(s.proc().asked.filter((x) => x.method === "channel.unbound").map((x) => x.params)).toEqual([{ bindingRef: ref }]);
    expect(s.store.queuedUnbounds!("acme-chat")).toEqual([]);
  });
});
