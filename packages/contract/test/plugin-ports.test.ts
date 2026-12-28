// #1601 slice 1 [automapal-orcie-be-2]: the plugin agent ports' numbers, names and protocol (docs/design/plugin-agent-ports.md §2,
// §3, §4, §9.9), as the one copy the host and the SDK share.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_LIMITS, PLUGIN_MESSAGE_AS, PLUGIN_RESERVED_IDS, PLUGIN_TOOL_ERROR_CODE, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME,
  PLUGIN_TOOL_NAME_MAX, PLUGIN_POST_ERRORS, pluginIdTaken, pluginToolName,
  type PluginHostCalls, type PluginManifest, type PluginPluginCalls, type PluginPorts,
} from "../src/index.js";

describe("plugin agent port limits (§9.9)", () => {
  it("holds the recommended numbers next to PLUGIN_LIMITS", () => {
    expect(PLUGIN_LIMITS).toBeDefined();
    expect(PLUGIN_AGENT_LIMITS).toEqual({
      messagesEntries: 4, messageLabelChars: 40, postTextChars: 8000,
      postsPerMinute: 30, postsPerThreadMinute: 10, postsPerDay: 2000,
      postKeyChars: 128, postKeyTtlMs: 24 * 60 * 60 * 1000, postKeys: 10_000,
      tools: 16, toolDescriptionChars: 1024, toolSchemaBytes: 16 * 1024,
      toolTimeoutMs: 30_000, toolInputBytes: 64 * 1024, toolOutputBytes: 64 * 1024,
      repliesPerThread: 5, replyWindowMs: 10 * 60 * 1000, repliesPerDay: 200,
    });
  });
  it("names the post's as values, tool labels and post errors", () => {
    expect(PLUGIN_MESSAGE_AS).toEqual(["self", "member"]);
    expect(PLUGIN_TOOL_LABELS).toEqual(["read", "write"]);
    expect(PLUGIN_POST_ERRORS).toEqual(["no_target", "not_granted", "not_linked", "not_member", "bad_thread", "too_long", "holds_secret", "rate_limited"]);
  });
});

describe("plugin tool names (§2, §4.2)", () => {
  it("matches CONNECTOR_TOOL and builds the mcp__ name", () => {
    for (const n of ["send_reply", "find-chat", "A1", "x".repeat(64)]) expect(PLUGIN_TOOL_NAME.test(n), n).toBe(true);
    for (const n of ["", "x".repeat(65), "a b", "a.b", "a/b", "é"]) expect(PLUGIN_TOOL_NAME.test(n), n).toBe(false);
    expect(pluginToolName("chat-bridge", "send_reply")).toBe("mcp__chat-bridge__send_reply");
    expect(PLUGIN_TOOL_NAME_MAX).toBe(64);
  });
  it("checks a tool error code", () => {
    for (const c of ["stopped", "bad_input", "a".repeat(32)]) expect(PLUGIN_TOOL_ERROR_CODE.test(c), c).toBe(true);
    for (const c of ["", "Bad", "a-b", "a".repeat(33)]) expect(PLUGIN_TOOL_ERROR_CODE.test(c), c).toBe(false);
  });
});

describe("one namespace for plugin ids and connector names (§4.2)", () => {
  it("reserves orcie and browser", () => {
    expect(PLUGIN_RESERVED_IDS).toEqual(["orcie", "browser"]);
    expect(pluginIdTaken("orcie", [])).toBe(true);
    expect(pluginIdTaken("browser", [])).toBe(true);
  });
  it("is taken when a connector has the name, and the reverse check is the same call", () => {
    expect(pluginIdTaken("github", ["github", "linear"])).toBe(true);
    expect(pluginIdTaken("chat-bridge", ["github", "linear"])).toBe(false);
    expect(pluginIdTaken("linear", new Set(["linear"]))).toBe(true); // adding connector "linear" with plugin "linear" installed
  });
});

describe("the protocol types (§3.2, §4.3)", () => {
  it("has messages.post and tool.call", () => {
    expectTypeOf<PluginPluginCalls["messages.post"][0]>().toEqualTypeOf<{ entry: string; text: string; as?: string; thread?: string; key?: string }>();
    expectTypeOf<PluginPluginCalls["messages.post"][1]>().toEqualTypeOf<{ thread: string; seq: number }>();
    expectTypeOf<PluginHostCalls["tool.call"][0]>().toEqualTypeOf<{ name: string; input: Record<string, unknown>; call: { agent: string; person?: string; thread?: string } }>();
    expectTypeOf<PluginHostCalls["tool.call"][1]>().toEqualTypeOf<{ text: string } | { error: { code: string; message?: string } }>();
    expectTypeOf<{ port: "messages"; id: string }>().toMatchTypeOf<PluginPluginCalls["register"][0]>();
    expectTypeOf<{ port: "tools"; name: string }>().toMatchTypeOf<PluginPluginCalls["register"][0]>();
  });
  it("has messages in the ports and tools in the manifest", () => {
    const ports: PluginPorts = { messages: [{ id: "inbox", label: "Chat messages", as: ["self", "member"] }] };
    const m: Pick<PluginManifest, "tools"> = { tools: [{ name: "find_chat", label: "read", description: "Look up a chat.", inputSchema: { type: "object" } }] };
    expect(ports.messages?.[0]?.as).toEqual(["self", "member"]);
    expect(m.tools?.[0]?.label).toBe("read");
  });
});
