// #1662 slice 1 [automapal-orcie-be-3]: the chat-channel port's numbers, codes, field rules and protocol
// (docs/design/d1662-chat-channels.md §2, §3, §4, §5, §7), as the one copy the host and the SDK share.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_CHANNEL_DELIVER_ERRORS, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_CHANNEL_PAIR_ERRORS, PLUGIN_CHANNEL_VENDOR_ID,
  PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_HOOK_KEY, PLUGIN_HOOK_VERIFY_CODES, PLUGIN_HOOK_VERIFY_SCHEMES, isChannelVendorId,
  type PluginChannelDeliverFile, type PluginChannelReplyFile, type PluginChatChannelEntry, type PluginHookVerifyCloud, type PluginHookVerifyScheme, type PluginHostCalls, type PluginPluginCalls, type PluginPorts,
} from "../src/index.js";

describe("chat-channel limits (§2, §3, §4, §5, §7)", () => {
  it("holds the design's numbers next to PLUGIN_AGENT_LIMITS", () => {
    expect(PLUGIN_AGENT_LIMITS).toBeDefined();
    expect(PLUGIN_CHAT_CHANNEL_LIMITS).toEqual({
      channelsEntries: 2, channelLabelChars: 40, channelSecrets: 4,
      tenantChars: 255, groupChars: 255, vendorIdChars: 128, senderNameChars: 40, groupLabelChars: 40, deliverTextChars: 8000,
      pairCodeTtlMs: 10 * 60 * 1000, pairBadCodes: 5, pairBadWindowMs: 10 * 60 * 1000, pairLockMs: 10 * 60 * 1000,
      deliversPerBindingMinute: 30, deliversPerSenderMinute: 6, deliversPerInstallMinute: 120, deliversPerInstallDay: 3000,
      eventRows: 100_000, eventKeyTtlMs: 24 * 60 * 60 * 1000, messageKeyTtlMs: 30 * 24 * 60 * 60 * 1000,
      replyTextChars: 4000, repliesPerThread: 10, replyWindowMs: 10 * 60 * 1000, repliesPerBindingDay: 500,
      replyRetries: 3, replyRetryWindowMs: 2 * 60 * 1000,
      hookKeyChars: 22, verifiesPerRequest: 4, requestIdTtlMs: 60_000, timestampWindowMs: 5 * 60 * 1000,
      // #1795 §14.1, §14.2 [automapal-orcie-be]
      issuerChars: 255, audienceChars: 255, jwtTokenBytes: 8192, jwksBytes: 65_536, jwtSkewMs: 5 * 60 * 1000,
      jwksMinMs: 5 * 60 * 1000, jwksMaxMs: 24 * 60 * 60 * 1000, jwksDefaultMs: 60 * 60 * 1000, jwksRefetchMs: 60 * 1000,
      jwksStaleMs: 24 * 60 * 60 * 1000, jwksTimeoutMs: 10_000,
    });
  });
  it("names the deliver, pair and verify codes and the verify schemes", () => {
    expect(PLUGIN_CHANNEL_DELIVER_ERRORS).toEqual([
      "not_granted", "wrong_tenant", "unbound_group", "revoked", "no_agent", "no_room", "sender_blocked", "sender_not_allowed",
      "unverified", "wrong_binding", "events_full", "too_long", "holds_secret", "empty", "rate_limited", "too_many_files", "bad_file",
    ]);
    expect(PLUGIN_CHANNEL_PAIR_ERRORS).toEqual(["bad_code", "group_bound", "pair_locked"]);
    expect(PLUGIN_HOOK_VERIFY_CODES).toEqual(["bad_signature", "stale", "no_header", "no_secret", "no_request", "secret_scope", "no_keys"]);
    expect(PLUGIN_HOOK_VERIFY_SCHEMES).toEqual(["hmac-sha256", "token", "jwt-rs256"]);
  });
});

describe("chat-channel field rules (§3.1, §3.2, §3.3, §3.4)", () => {
  it("takes 1 to max printable ASCII for a vendor id, nothing else", () => {
    for (const v of ["T0123", "a:b/c@d", "!", "~".repeat(255)]) expect(isChannelVendorId(v, 255), v).toBe(true);
    for (const v of ["", "a b", "a\tb", "é", "a\u0000", "~".repeat(256), 5, undefined]) expect(isChannelVendorId(v, 255), String(v)).toBe(false);
    expect(isChannelVendorId("x".repeat(128), 128)).toBe(true);
    expect(isChannelVendorId("x".repeat(129), 128)).toBe(false);
    expect(PLUGIN_CHANNEL_VENDOR_ID.test("a b")).toBe(false);
  });
  it("matches a pairing code and a hook key", () => {
    for (const c of ["orcie-0123ABCD", "orcie-ZZZZ9999"]) expect(PLUGIN_CHANNEL_PAIR_CODE.test(c), c).toBe(true);
    // Crockford base32 has no I, L, O or U.
    for (const c of ["orcie-0123ABC", "orcie-0123ABCDE", "orcie-0123ABCI", "orcie-0123ABCU", "orcie-0123abcd", "ORCIE-0123ABCD", "0123ABCD"]) {
      expect(PLUGIN_CHANNEL_PAIR_CODE.test(c), c).toBe(false);
    }
    expect(PLUGIN_HOOK_KEY.test("A".repeat(21) + "_")).toBe(true);
    for (const k of ["A".repeat(21), "A".repeat(23), "A".repeat(21) + "+", "A".repeat(21) + "="]) expect(PLUGIN_HOOK_KEY.test(k), k).toBe(false);
  });
});

describe("the chat-channel protocol types (§2, §3.3, §3.4)", () => {
  it("has channels in the ports", () => {
    const e: PluginChatChannelEntry = { id: "groups", label: "Chat groups", hook: "events", secrets: [{ name: "BOT_SECRET", label: "Bot secret", hosts: ["api.chat.example"] }] };
    const ports: PluginPorts = { hooks: [{ path: "events" }], channels: [e] };
    expect(ports.channels?.[0]?.hook).toBe("events");
    // #1795 §14.1 [automapal-orcie-be-4]: a channel's slots are host slots or rs256 key slots, never URL slots;
    // with `jwt`, audience slots too [automapal-orcie-be].
    expectTypeOf<PluginChatChannelEntry["secrets"]>().toEqualTypeOf<readonly (
      | { readonly name: string; readonly label: string; readonly hosts: readonly string[]; readonly url?: undefined; readonly key?: undefined }
      | { readonly name: string; readonly label: string; readonly key: "rs256"; readonly hosts?: undefined; readonly url?: undefined }
      | { readonly name: string; readonly label: string; readonly audience: true; readonly hosts?: undefined; readonly url?: undefined; readonly key?: undefined }
    )[] | undefined>();
  });
  it("has the plugin → core calls", () => {
    expectTypeOf<PluginPluginCalls["channel.pair"]>().toEqualTypeOf<[{ channel: string; code: string; tenant: string; group: string; groupLabel?: string }, { bindingRef: string }]>();
    expectTypeOf<PluginPluginCalls["channel.deliver"][0]>().toEqualTypeOf<{
      channel: string; tenant: string; group: string; event: string; message: string; thread?: string;
      sender: { id: string; name: string }; text: string; mention: boolean; requestId?: string;
      files?: readonly PluginChannelDeliverFile[]; // #1794 §3.1 [automapal-orcie-be-2]
    }>();
    expectTypeOf<PluginPluginCalls["channel.deliver"][1]>().toEqualTypeOf<{ seq: number; thread: string; duplicate?: true }>();
    expectTypeOf<PluginPluginCalls["hook.verify"]>().toEqualTypeOf<[{ requestId: string; scheme: PluginHookVerifyScheme; slot: string } | { requestId: string; scheme: PluginHookVerifyCloud; slot?: undefined }, { ok: true } | { ok: false; code: (typeof PLUGIN_HOOK_VERIFY_CODES)[number] }]>();
    expectTypeOf<{ port: "channels"; id: string }>().toMatchTypeOf<PluginPluginCalls["register"][0]>();
  });
  it("has the verify schemes' shapes", () => {
    const h: PluginHookVerifyScheme = { type: "hmac-sha256", header: "x-sig", encoding: "hex", prefix: "sha256=", timestampHeader: "x-ts", signed: "timestamp:body" };
    const t1: PluginHookVerifyScheme = { type: "token", header: "x-token" };
    const t2: PluginHookVerifyScheme = { type: "token", field: "token" };
    expect([h.type, t1.type, t2.type]).toEqual(["hmac-sha256", "token", "token"]);
    // @ts-expect-error a token scheme names a header or a field, not both
    const bad: PluginHookVerifyScheme = { type: "token", header: "x", field: "y" };
    // @ts-expect-error encoding is hex or base64
    const bad2: PluginHookVerifyScheme = { type: "hmac-sha256", header: "x", encoding: "utf8", signed: "body" };
    expect([bad, bad2]).toHaveLength(2);
  });
  it("has the core → plugin calls, and hook.request carries the binding", () => {
    // #1794 §6 [automapal-orcie-be-2]: files[] on the reply, answered per file. Q150c [automapal-orcie-fe-3]: mode, absent = own.
    expectTypeOf<PluginHostCalls["channel.reply"]>().toEqualTypeOf<[
      { bindingRef: string; group: string; replyTo: string; threadRef: string; text: string; key: string; files?: readonly PluginChannelReplyFile[]; mode?: "cloud" | "own" },
      { ok: true; files?: readonly ({ ok: true } | { error: string })[] } | { error: { code: string } },
    ]>();
    expectTypeOf<PluginHostCalls["channel.unbound"]>().toEqualTypeOf<[{ bindingRef: string }, { ok: true }]>();
    expectTypeOf<PluginHostCalls["hook.request"][0]>().toEqualTypeOf<{ path: string; bindingRef?: string; requestId?: string; headers: Record<string, string>; body: string }>();
  });
});
