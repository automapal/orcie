// #1795 §14.1 [automapal-orcie-be-4] (lead #8080): `hook.verify` never signs with a key slot, install-wide or a binding's. A key slot
// holds `{clientId, privateKey, keyId?}` for oauth.token, not a shared hook secret: a hook signed with that text is secret_scope, while
// the same request with a plain slot verifies. Against a real sqlite channel store, as in 1662-channels-deliver.
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const kp = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const KEY = JSON.stringify({ clientId: "bot@example", privateKey: kp.privateKey });
const BOT = "bot-secret-5d2e";
const APP = "app-token-9b41";
const entries: PluginChatChannelEntry[] = [{
  id: "groups", label: "Groups", hook: "events",
  secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.example.com"] }, { name: "CHAT_KEY", label: "Chat key", key: "rs256" }],
}];
const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: ["api.example.com"], secrets: ["APP_TOKEN", "SA_KEY"], people: [] };
const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
const SIG = { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" };

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-1795hv-"));
  dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  const secrets: Record<string, string> = { APP_TOKEN: APP, SA_KEY: KEY };
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7), audit: () => {}, now: () => Date.UTC(2026, 11, 1, 12),
    pluginSecret: (pid, slot) => (pid === "acme" ? secrets[slot] : undefined), canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async () => ({}), markChannelRemoved: () => {},
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
  });
  // As plugin-host sets it: the install's slots with `key: "rs256"`.
  const ctx: PluginChannelsCtx = {
    pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["groups"]), running: true, threadRef: () => "ref", keySlots: ["SA_KEY"],
  };
  ch.setTenants("acme", ["T1"], "owner");
  const verify = (requestId: string, slot: string) => ch.call(ctx, "hook.verify", { requestId, slot, scheme: SIG }) as Promise<{ ok: boolean; code?: string }>;
  return { ch, verify };
}

describe("#1795 §14.1: hook.verify and key slots", () => {
  it("an install-wide hook signed with an install key slot's text is secret_scope; a plain install slot verifies", async () => {
    const t = setup();
    const body = '{"ping":1}';
    const keyed = t.ch.openRequest("acme", "app-hook", undefined, { "x-sig": hmacHex(KEY, body) }, Buffer.from(body));
    expect(await t.verify(keyed, "SA_KEY")).toEqual({ ok: false, code: "secret_scope" });
    const plain = t.ch.openRequest("acme", "app-hook", undefined, { "x-sig": hmacHex(APP, body) }, Buffer.from(body));
    expect(await t.verify(plain, "APP_TOKEN")).toEqual({ ok: true });
  });

  it("a binding's hook signed with its key slot's text is secret_scope; its plain slot verifies", async () => {
    const t = setup();
    const made = t.ch.create("acme", {
      channelId: "groups", grant: "discuss", senders: "all", groupLabel: "#G1", conversationId: "c-G1", agentId: "ag-1", tenant: "T1", group: "G1",
      secrets: { BOT_SECRET: BOT, CHAT_KEY: KEY },
    }, "owner");
    const bid = made.binding.bindingId;
    const body = '{"text":"hi"}';
    const keyed = t.ch.openRequest("acme", "events", bid, { "x-sig": hmacHex(KEY, body) }, Buffer.from(body))!;
    expect(await t.verify(keyed, "CHAT_KEY")).toEqual({ ok: false, code: "secret_scope" });
    const plain = t.ch.openRequest("acme", "events", bid, { "x-sig": hmacHex(BOT, body) }, Buffer.from(body))!;
    expect(await t.verify(plain, "BOT_SECRET")).toEqual({ ok: true });
  });
});
