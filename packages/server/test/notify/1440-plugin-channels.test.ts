// #1440 slice 2, notifier part: Notifier.unregister, NotificationPrefs.forgetChannel and the host helper that builds a plugin's
// channel (docs/design/plugin-host.md §4 and §7, lines 96-104, 250 and 257). [automapal-orcie-be-2]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNotifier } from "../../src/domain/notifications.js";
import { buildPluginChannel, pluginChannelId, splitPluginChannelId } from "../../src/domain/plugin-channel.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, NotificationChannel } from "../../src/ports.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440-"));
  const prefs = openSqliteNotificationPrefs(dir, "w1");
  const log: AuditEvent[] = [];
  const n = createNotifier({ prefs, audit: { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never, now: () => new Date("2026-12-26T10:00:00Z") });
  const got: string[] = [];
  const channel = (id: string, extra: Partial<NotificationChannel> = {}): NotificationChannel => ({ id, label: id, send: (to) => { got.push(`${id} ${to.personId}`); }, ...extra });
  return { n, prefs, got, log, channel };
}

describe("#1440 Notifier.unregister (plugin-host.md line 250)", () => {
  it("notify and list skip the channel, setOn refuses it, and the same id can be registered again", async () => {
    const { n, got, channel, prefs } = setup();
    n.register(channel("inbox", { defaultOn: true }));
    n.register(channel("feishu--bot"));
    n.setOn("p1", "feishu--bot", true);
    await n.notify(["p1"], { title: "T", text: "X" });
    expect(got.sort()).toEqual(["feishu--bot p1", "inbox p1"]);

    expect(n.unregister("feishu--bot")).toBe(true);
    got.length = 0;
    await n.notify(["p1"], { title: "T", text: "X" });
    expect(got).toEqual(["inbox p1"]);
    expect(n.list("p1").map((c) => c.id)).toEqual(["inbox"]);
    expect(n.setOn("p1", "feishu--bot", false)).toBe(false);
    expect(n.unregister("feishu--bot")).toBe(false);
    expect(n.unregister("never")).toBe(false);

    // Disable keeps the member's choice, so enabling again restores it.
    expect(prefs.get("p1", "feishu--bot")).toBe(true);
    expect(() => n.register(channel("feishu--bot"))).not.toThrow();
    got.length = 0;
    await n.notify(["p1"], { title: "T", text: "X" });
    expect(got.sort()).toEqual(["feishu--bot p1", "inbox p1"]);
    prefs.close();
  });

  it("an unregistered channel's rate limit does not carry over to the one registered again", async () => {
    const { n, got, channel, prefs } = setup();
    n.register(channel("a--b", { defaultOn: true }));
    for (let i = 0; i < 25; i++) await n.notify(["p1"], { title: "T", text: "X" });
    expect(got).toHaveLength(20);
    n.unregister("a--b");
    n.register(channel("a--b", { defaultOn: true }));
    await n.notify(["p1"], { title: "T", text: "X" });
    expect(got).toHaveLength(21);
    prefs.close();
  });
});

describe("#1440 NotificationPrefs.forgetChannel (plugin-host.md line 257)", () => {
  it("drops every person's choice for that channel only, in this workspace only, across a reopen", () => {
    const { prefs } = setup();
    const other = openSqliteNotificationPrefs(dir, "w2");
    prefs.set("p1", "feishu--bot", true); prefs.set("p2", "feishu--bot", false); prefs.set("p1", "inbox", false); prefs.set("p1", "feishu--bot2", true);
    other.set("p1", "feishu--bot", true);
    prefs.forgetChannel("feishu--bot");
    expect([prefs.get("p1", "feishu--bot"), prefs.get("p2", "feishu--bot"), prefs.get("p1", "inbox"), prefs.get("p1", "feishu--bot2")]).toEqual([undefined, undefined, false, true]);
    expect(other.get("p1", "feishu--bot")).toBe(true);
    other.close(); prefs.close();
    const again = openSqliteNotificationPrefs(dir, "w1");
    expect(again.get("p1", "feishu--bot")).toBeUndefined();
    again.close();
  });

  it("after Remove, a later install of the same id starts off for everyone", async () => {
    const { n, got, prefs } = setup();
    const send: NotificationChannel["send"] = (to) => { got.push(to.personId); };
    n.register(buildPluginChannel("feishu", { port: "notify", id: "bot", label: "Feishu bot" }, send));
    n.setOn("p1", "feishu--bot", true);
    n.unregister("feishu--bot");
    prefs.forgetChannel("feishu--bot");
    n.register(buildPluginChannel("feishu", { port: "notify", id: "bot", label: "Feishu bot" }, send));
    expect(n.list("p1")).toEqual([{ id: "feishu--bot", label: "Feishu bot", on: false }]);
    await n.notify(["p1"], { title: "T", text: "X" });
    expect(got).toEqual([]);
    prefs.close();
  });
});

describe("#1440 the host's plugin channel (plugin-host.md lines 96-104)", () => {
  const send = () => undefined;
  it("names it <pluginId>--<id>, always off by default, and splits it back at the one --", () => {
    const ch = buildPluginChannel("feishu", { port: "notify", id: "bot", label: "Feishu bot" }, send);
    expect(ch).toEqual({ id: "feishu--bot", label: "Feishu bot", defaultOn: false, send });
    expect(Object.isFrozen(ch)).toBe(true);
    expect(buildPluginChannel("my-plug", { id: "a", label: "A" }, send).id).toBe("my-plug--a"); // 1-character id is allowed
    expect(splitPluginChannelId("my-plug--team-bot")).toEqual({ pluginId: "my-plug", id: "team-bot" });
    expect(splitPluginChannelId("inbox")).toBeUndefined();
  });

  it("refuses unknown fields, defaultOn among them, and a port other than notify", () => {
    for (const reg of [
      { id: "bot", label: "B", defaultOn: false },
      { id: "bot", label: "B", defaultOn: true },
      { id: "bot", label: "B", secret: "x" },
      { port: "signin", id: "bot", label: "B" },
      { label: "B" }, { id: 7, label: "B" }, { id: "bot" }, { id: "bot", label: "" }, { id: "bot", label: " " }, { id: "bot", label: "x".repeat(81) },
      null, "bot", ["bot"],
    ]) expect(() => buildPluginChannel("feishu", reg, send), JSON.stringify(reg)).toThrow();
  });

  it("refuses parts with --, a leading or trailing -, or a full id past 32 characters", () => {
    for (const [p, id] of [
      ["ab-", "cd"], ["ab", "-cd"], ["a--b", "c"], ["ab", "c--d"], ["-ab", "c"], ["ab", "cd-"], // the edge and -- rules
      ["a", "bot"], ["Feishu", "bot"], ["feishu", "Bot"], ["1ab", "c"], ["ab", "1c"], ["ab", ""], ["ab", "a_b"], ["ab", "a b"],
      ["a".repeat(20), "b".repeat(11)], // 33 characters
    ]) expect(() => pluginChannelId(p!, id!), `${p} ${id}`).toThrow();
    expect(pluginChannelId("a".repeat(20), "b".repeat(10))).toHaveLength(32);
  });
});

describe("#1440 buildPluginChannel label (§2, lead's nit on #1463)", () => {
  it("refuses control, bidi and zero-width characters in the label", () => {
    for (const bad of ["Fei\u202eshu", "a\u200bb", "line\nbreak", "\u0007bell", "\ufeffbom", "x\u2066y"]) {
      expect(() => buildPluginChannel("feishu", { port: "notify", id: "bot", label: bad }, () => {})).toThrow(/control, direction or zero-width/);
    }
    expect(buildPluginChannel("feishu", { port: "notify", id: "bot", label: "Feishu 机器人" }, () => {}).label).toBe("Feishu 机器人");
  });
});
