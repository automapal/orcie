// [automapal-orcie-be-2] #1440 slice 5, PR 1490 review (lead #6584): a plugin's Activity (GET /api/plugins/:id/audit) carries
// every §7 line about it: plugin.* lines whose detail is "<id>" or "<id> …", and the notify.* lines of its channels ("<id>--<port> …").
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { createPluginHost, PLUGIN_AUDIT_LINES } from "../../src/domain/plugins.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1440s5-activity-"));
  const audit = openSqliteAudit(dir, "w1");
  let t = Date.parse("2026-12-01T00:00:00.000Z");
  const rec = (kind: string, detail: string) => audit.record({ kind, detail }, new Date((t += 1000)));
  const host = createPluginHost({ store: {} as never, audit, notifier: {} as never, prefs: {} as never, now: () => new Date(t) });
  return { audit, rec, host };
}

describe("#1440 slice 5: a plugin's Activity has its notice lines and its bare-id lines (§7)", () => {
  it("answers notify.* for <id>--<port>, plugin.* for <id> alone, newest first, and nothing of a plugin whose id shares the prefix", () => {
    const { audit, rec, host } = setup();
    rec("plugin.installed", "acme-chat 1.0.0 unsigned");
    rec("plugin.started", "acme-chat");
    rec("notify.sent", "acme-chat--dm p-1");
    rec("plugin.started", "acme-chat2");
    rec("notify.sent", "acme-chat2--dm p-1");
    rec("notify.sent", "email p-1");
    rec("notify.failed", "acme-chat--dm p-2");
    rec("plugin.failing", "acme-chat");
    rec("notify.limited", "acme-chat--dm p-1");
    rec("plugin.installed", "acme-chat-two 1.0.0 unsigned");
    expect(host.audit("acme-chat").lines.map((l) => `${l.kind} ${l.detail}`)).toEqual([
      "notify.limited acme-chat--dm p-1",
      "plugin.failing acme-chat",
      "notify.failed acme-chat--dm p-2",
      "notify.sent acme-chat--dm p-1",
      "plugin.started acme-chat",
      "plugin.installed acme-chat 1.0.0 unsigned",
    ]);
    expect(host.audit("acme-chat2").lines.map((l) => `${l.kind} ${l.detail}`)).toEqual(["notify.sent acme-chat2--dm p-1", "plugin.started acme-chat2"]);
    audit.close();
  });

  it("keeps the newest 100 across both kinds", () => {
    const { audit, rec, host } = setup();
    for (let i = 0; i < 80; i++) rec("plugin.secret.set", "acme-chat ACME_TOKEN");
    for (let i = 0; i < 80; i++) rec("notify.sent", `acme-chat--dm p-${i}`);
    const lines = host.audit("acme-chat").lines;
    expect(lines).toHaveLength(PLUGIN_AUDIT_LINES);
    expect(lines.filter((l) => l.kind === "notify.sent")).toHaveLength(80);
    expect(lines[0]!.detail).toBe("acme-chat--dm p-79");
    expect(lines[99]!.kind).toBe("plugin.secret.set");
    audit.close();
  });
});
