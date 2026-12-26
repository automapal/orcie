// #1444: the NotificationChannel port's host (createNotifier), the per-member on/off store, and the "notify" stream event's
// filter. [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNotifier, NOTICE_LIMITS, PER_MINUTE } from "../../src/domain/notifications.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import { canSend, eventForViewer, type Viewer } from "../../src/domain/stream-filter.js";
import type { AuditEvent, MemberNotification, NotificationChannel, NotificationPrefs } from "../../src/ports.js";

const memPrefs = (): NotificationPrefs => {
  const m = new Map<string, boolean>();
  return { get: (p, c) => m.get(`${p} ${c}`), set: (p, c, on) => { m.set(`${p} ${c}`, on); }, forget: (p) => { for (const k of [...m.keys()]) if (k.startsWith(`${p} `)) m.delete(k); }, forgetChannel: (c) => { for (const k of [...m.keys()]) if (k.endsWith(` ${c}`)) m.delete(k); } };
};
function setup(opts: { timeoutMs?: number } = {}) {
  const log: AuditEvent[] = [];
  let t = Date.parse("2026-12-01T10:00:00Z");
  const prefs = memPrefs();
  const n = createNotifier({ prefs, audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never, now: () => new Date(t), ...opts });
  const got: Array<{ ch: string; to: string; n: MemberNotification }> = [];
  const channel = (id: string, extra: Partial<NotificationChannel> = {}): NotificationChannel => ({ id, label: id.toUpperCase(), send: (to, x) => { got.push({ ch: id, to: to.personId, n: x }); }, ...extra });
  return { n, log, got, channel, prefs, tick: (ms: number) => { t += ms; } };
}

describe("#1444 notifier: registering channels", () => {
  it("refuses a bad or a repeated id", () => {
    const { n, channel } = setup();
    for (const id of ["", "A", "x", "has space", "UPPER", "1abc", "a".repeat(33), "a/b"]) expect(() => n.register(channel(id))).toThrow();
    n.register(channel("ok-1"));
    expect(() => n.register(channel("ok-1"))).toThrow(/already registered/);
  });

  it("lists each channel with the person's on/off: the default until they choose, then their choice", () => {
    const { n, channel } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    n.register(channel("chat"));
    expect(n.list("p1")).toEqual([{ id: "inbox", label: "INBOX", on: true }, { id: "chat", label: "CHAT", on: false }]);
    expect(n.setOn("p1", "chat", true)).toBe(true);
    expect(n.setOn("p1", "inbox", false)).toBe(true);
    expect(n.list("p1")).toEqual([{ id: "inbox", label: "INBOX", on: false }, { id: "chat", label: "CHAT", on: true }]);
    expect(n.list("p2").map((c) => c.on)).toEqual([true, false]); // one person's choice is theirs only
    expect(n.setOn("p1", "nope", true)).toBe(false);
  });
});

describe("#1444 notifier: sending", () => {
  it("sends on the channels each person has on, once per person", async () => {
    const { n, got, channel } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    n.register(channel("chat"));
    n.setOn("p2", "chat", true);
    n.setOn("p3", "inbox", false);
    await n.notify(["p1", "p2", "p1", "p3"], { title: "T", text: "X" });
    expect(got.map((g) => `${g.ch} ${g.to}`).sort()).toEqual(["chat p2", "inbox p1", "inbox p2"]);
  });

  it("cuts long words, keeps only a link on this Orcie", async () => {
    const { n, got, channel } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    await n.notify(["p1"], { title: "t".repeat(500), text: "x".repeat(2000), link: "/needs" });
    expect(got[0]!.n.title).toHaveLength(NOTICE_LIMITS.title);
    expect(got[0]!.n.text).toHaveLength(NOTICE_LIMITS.text);
    expect(got[0]!.n.title.endsWith("…")).toBe(true);
    expect(got[0]!.n.link).toBe("/needs");
    for (const link of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "/a b", "needs"]) {
      got.length = 0;
      await n.notify(["p1"], { title: "T", text: "X", link });
      expect(got[0]!.n).not.toHaveProperty("link");
    }
  });

  it("a failing or hanging channel never throws, the others still send, and the error text is not logged", async () => {
    const { n, got, log, channel } = setup({ timeoutMs: 20 });
    n.register(channel("boom", { defaultOn: true, send: () => { throw new Error("token=SECRET-123 refused"); } }));
    n.register(channel("reject", { defaultOn: true, send: () => Promise.reject(new Error("SECRET-123")) }));
    n.register(channel("hang", { defaultOn: true, send: () => new Promise(() => {}) }));
    n.register(channel("inbox", { defaultOn: true }));
    await expect(n.notify(["p1"], { title: "T", text: "X" })).resolves.toBeUndefined();
    expect(got.map((g) => g.ch)).toEqual(["inbox"]);
    expect(log.map((e) => `${e.kind} ${e.detail}`).sort()).toEqual(["notify.failed boom p1", "notify.failed hang p1", "notify.failed reject p1", "notify.sent inbox p1"]);
    expect(JSON.stringify(log)).not.toContain("SECRET");
  });

  it("audits who and which channel, never the words of the notice", async () => {
    const { n, log, channel } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    await n.notify(["p1"], { title: "Private title", text: "Private text", link: "/needs" });
    expect(log).toEqual([{ kind: "notify.sent", detail: "inbox p1" }]);
  });

  it(`sends at most ${PER_MINUTE} a minute per person and channel; the rest are dropped and audited`, async () => {
    const { n, got, log, channel, tick } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    for (let i = 0; i < PER_MINUTE + 3; i++) await n.notify(["p1"], { title: `T${i}`, text: "X" });
    await n.notify(["p2"], { title: "other", text: "X" });
    expect(got.filter((g) => g.to === "p1")).toHaveLength(PER_MINUTE);
    expect(got.filter((g) => g.to === "p2")).toHaveLength(1);
    expect(log.filter((e) => e.kind === "notify.limited")).toHaveLength(3);
    tick(61_000);
    await n.notify(["p1"], { title: "later", text: "X" });
    expect(got.at(-1)!.n.title).toBe("later");
  });
});

describe("#1444 notification prefs store", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
  it("keeps on/off per workspace, person and channel, across a reopen; forget clears a person", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-notify-prefs-"));
    const a = openSqliteNotificationPrefs(dir, "w1");
    expect(a.get("p1", "inbox")).toBeUndefined();
    a.set("p1", "inbox", false); a.set("p1", "chat", true); a.set("p2", "inbox", true);
    a.set("p1", "chat", false);
    a.close();
    const b = openSqliteNotificationPrefs(dir, "w1");
    expect([b.get("p1", "inbox"), b.get("p1", "chat"), b.get("p2", "inbox")]).toEqual([false, false, true]);
    const other = openSqliteNotificationPrefs(dir, "w2");
    expect(other.get("p1", "inbox")).toBeUndefined();
    other.close();
    b.forget("p1");
    expect([b.get("p1", "inbox"), b.get("p1", "chat"), b.get("p2", "inbox")]).toEqual([undefined, undefined, true]);
    b.close();
  });
});

describe("#1444 the notify event reaches only its person's streams", () => {
  const ev = { id: 1, type: "notify", personId: "p1", title: "T", text: "X" };
  const member = (personId?: string): Viewer => ({ role: "member", ...(personId ? { personId } : {}), canSeeConversation: () => true, sharesAgent: () => true });
  it("owner or member: theirs passes, another person's or an unnamed stream's does not", () => {
    expect(canSend({ role: "owner", personId: "p1" }, ev)).toBe(true);
    expect(canSend(member("p1"), ev)).toBe(true);
    expect(eventForViewer(member("p1"), ev)).toMatchObject({ type: "notify", personId: "p1" });
    expect(canSend({ role: "owner", personId: "owner" }, ev)).toBe(false);
    expect(canSend(member("p2"), ev)).toBe(false);
    expect(canSend({ role: "owner" }, ev)).toBe(false);
    expect(canSend(member(), ev)).toBe(false);
  });
});
