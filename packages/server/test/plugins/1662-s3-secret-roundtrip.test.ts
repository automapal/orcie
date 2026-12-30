// #1662 slice 3 [automapal-orcie-be]: the binding secret round trip. The owner's setSecret (slice 2's seal scheme) is what
// slice 3's channel.reply fetch opens through bindingSecret — one scheme, both ways. Only the binding's own live row opens it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels } from "../../src/domain/plugin-chat-channels.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const entries: PluginChatChannelEntry[] = [
  { id: "groups", label: "Groups", secrets: [{ name: "BOT_TOKEN", label: "Bot token", hosts: ["api.example.com"] }] },
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1662rt-"));
  dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  let serverKey: Buffer = Buffer.alloc(32, 9);
  const ch = createPluginChatChannels({
    store, serverKey: () => serverKey,
    audit: () => undefined, now: () => Date.UTC(2026, 11, 1, 12),
    pluginSecret: () => undefined, canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async () => ({}), markChannelRemoved: () => undefined,
    pluginInfo: (pid) => (pid === "acme" || pid === "other" ? { name: pid, installId: `inst-${pid}`, channels: entries } : undefined),
  });
  ch.setTenants("acme", ["T1"], "owner");
  const bind = (group: string) => ch.create("acme", {
    channelId: "groups", grant: "discuss", senders: "all", groupLabel: `#${group}`, conversationId: "c1", agentId: "ag-1", tenant: "T1", group,
  }, "owner").binding.bindingId as string;
  return { ch, store, bind, rekey: (b: Buffer) => { serverKey = b; } };
}

describe("#1662 s3: the binding secret round trip", () => {
  it("setSecret's sealed value is what bindingSecret opens, per binding and per slot", () => {
    const t = setup();
    const a = t.bind("G1");
    const b = t.bind("G2");
    t.ch.setSecret("acme", a, "BOT_TOKEN", "xoxb-one", "owner");
    t.ch.setSecret("acme", b, "BOT_TOKEN", "xoxb-two", "owner");
    // Stored sealed, never as plain text.
    expect(t.store.secret(a, "BOT_TOKEN")).not.toContain("xoxb-one");
    expect(t.ch.bindingSecret("acme", a, "BOT_TOKEN")).toBe("xoxb-one");
    expect(t.ch.bindingSecret("acme", b, "BOT_TOKEN")).toBe("xoxb-two");
    // A second set replaces the value.
    t.ch.setSecret("acme", a, "BOT_TOKEN", "xoxb-one-new", "owner");
    expect(t.ch.bindingSecret("acme", a, "BOT_TOKEN")).toBe("xoxb-one-new");
    expect(t.ch.bindingSecret("acme", a, "OTHER")).toBeUndefined();
  });

  it("another plugin, a revoked binding or another server key opens nothing", async () => {
    const t = setup();
    const a = t.bind("G1");
    t.ch.setSecret("acme", a, "BOT_TOKEN", "xoxb-one", "owner");
    expect(t.ch.bindingSecret("other", a, "BOT_TOKEN")).toBeUndefined();
    t.rekey(Buffer.alloc(32, 8));
    expect(t.ch.bindingSecret("acme", a, "BOT_TOKEN")).toBeUndefined();
    t.rekey(Buffer.alloc(32, 9));
    expect(t.ch.bindingSecret("acme", a, "BOT_TOKEN")).toBe("xoxb-one");
    await t.ch.revoke("acme", a, "owner");
    expect(t.ch.bindingSecret("acme", a, "BOT_TOKEN")).toBeUndefined();
  });
});
