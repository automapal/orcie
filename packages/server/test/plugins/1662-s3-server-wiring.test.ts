// #1662 slice 3 §7 [automapal-orcie-be]: the channel store and createChannelReplies are wired into the server. An agent's line in a
// room with a channel binding reaches channel replies: a broken binding drops it at once with a `channel.reply … dropped revoked`
// audit; a room without a binding gets no channel.reply audit at all.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import type { ChannelBindingRow } from "../../src/ports.js";

let dir = ""; let srv: RunningServer | undefined; const closers: Array<() => void> = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const c of closers.splice(0)) c(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("#1662 §7: channel replies in the running server", () => {
  it("an agent line in a routed thread of a broken binding is dropped with an audit; an unbound room gets none", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1662w-"));
    const providers = createProviderRegistry(); const claude = new FakeProvider("claude"); providers.register(claude);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ada = (await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).json()) as { id: string };
    const bound = (await (await call("POST", "/api/rooms", { title: "Sales", agentIds: [ada.id] })).json()) as { id: string };
    const plain = (await (await call("POST", "/api/rooms", { title: "Plain", agentIds: [ada.id] })).json()) as { id: string };

    const ch = openSqliteChannels(dir, "default"); closers.push(() => ch.close());
    const row = { bindingId: "b1", pluginId: "teams", channelId: "chat", tenant: "T", group: "G", groupLabel: "Sales", conversationId: bound.id, agentId: ada.id,
      grant: "discuss", senders: "all", state: "on", createdBy: "owner", createdAt: 0, hasHookKey: false } as ChannelBindingRow;
    expect(ch.create(row)).toBe("ok");
    ch.update("b1", { state: "broken", brokenReason: "no_agent" });
    // Route every thread the reply could land in (the owner's line and the next few seqs).
    for (let s = 1; s <= 12; s++) ch.addRoute("b1", s, "G", "m1", "m1");

    const audits = async () => ((await (await call("GET", "/api/audit")).json()) as { entries: Array<{ kind: string; detail?: string }> }).entries.filter((e) => e.kind === "channel.reply");
    claude.script([{ text: "plain answer" }]);
    await call("POST", `/api/conversations/${plain.id}/messages`, { text: "@Ada hi", clientMessageId: "p1" });
    await srv.idle(); await new Promise((r) => setTimeout(r, 20));
    expect(await audits()).toEqual([]);

    claude.script([{ text: "sales answer" }]);
    await call("POST", `/api/conversations/${bound.id}/messages`, { text: "@Ada hi", clientMessageId: "s1" });
    await srv.idle();
    let got: Array<{ kind: string; detail?: string }> = [];
    for (let i = 0; i < 100 && got.length === 0; i++) { got = await audits(); if (got.length === 0) await new Promise((r) => setTimeout(r, 20)); }
    expect(got.map((e) => e.detail)).toEqual([expect.stringMatching(new RegExp(`^teams b1 ${bound.id} \\d+ dropped revoked$`))]);
  });
});
