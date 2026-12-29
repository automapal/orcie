// #1601 slice 3 [automapal-orcie-be-3]: definePlugin with the agent ports (plugin-agent-ports.md §2, §3.2, §4.3, §4.5) and the
// in-process harness that plays the host (plugin-host.md §4), including `messages.post` and `tool.call`.
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { PLUGIN_AGENT_LIMITS, PLUGIN_API_VERSION, PluginError, checkInput, definePlugin, pluginHarness, type PluginDefinition } from "../src/index.js";

const sendReply = {
  label: "write",
  description: "Send a reply to the chat this thread came from.",
  inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 4000 } }, required: ["text"], additionalProperties: false },
} as const;

/** The §0 example: the vendor's hook posts into #support, and `send_reply` answers the origin chat. */
function chatBridge(sent: { origin: string; text: string }[] = []) {
  return definePlugin({
    hooks: {
      async events(req, orcie) {
        const ev = JSON.parse(req.body) as { chat: string; text: string };
        await orcie.messages.post({ entry: "inbox", text: ev.text, origin: ev.chat });
        return { status: 200 };
      },
    },
    messages: ["inbox"],
    reply: async ({ origin, text }) => { sent.push({ origin, text }); },
    tools: {
      send_reply: { ...sendReply, async run(input, call) { await call.reply(String(input.text)); return "sent"; } },
      find_chat: {
        label: "read", description: "Look up a chat by name.",
        inputSchema: { type: "object", properties: { q: { type: "string", minLength: 1 } }, required: ["q"] },
        run: async (input, call) => ({ text: `chat for ${String(input.q)} (asked by ${call.agent})` }),
      },
      fails: { label: "read", description: "Always refuses.", inputSchema: { type: "object" }, run: async () => { throw new PluginError("vendor_down"); } },
      crashes: { label: "read", description: "Throws a plain error.", inputSchema: { type: "object" }, run: async () => { throw new Error("secret detail"); } },
      huge: { label: "read", description: "Answers too much.", inputSchema: { type: "object" }, run: async () => "x".repeat(PLUGIN_AGENT_LIMITS.toolOutputBytes + 1) },
    },
  });
}

describe("definePlugin: initialize, register, ready", () => {
  it("registers each granted messages entry, hook, notify entry and tool, then sends ready", async () => {
    const plugin = definePlugin({
      notify: { alerts: { send: async () => {} } },
      hooks: { events: async () => ({ status: 204 }) },
      messages: ["inbox", "audit"],
      tools: { find_chat: { label: "read", description: "d", inputSchema: { type: "object" }, run: async () => "ok" } },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    expect(h.registered).toEqual([
      { port: "notify", id: "alerts", label: "alerts" },
      { port: "hooks", path: "events" },
      { port: "messages", id: "inbox" },
      { port: "messages", id: "audit" },
      { port: "tools", name: "find_chat" },
    ]);
    expect(h.ready).toBe(true);
  });

  it("skips what the owner didn't grant, and the host would refuse it anyway", async () => {
    const plugin = definePlugin({ messages: ["inbox", "audit"], hooks: { events: async () => ({ status: 204 }) } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", grants: { ports: { messages: [{ id: "inbox", label: "Inbox", as: ["self"] }] } } });
    await h.start();
    expect(h.registered).toEqual([{ port: "messages", id: "inbox" }]);
    expect(h.ready).toBe(true);
  });

  it("refuses a definition the manifest validator would refuse", () => {
    const tool = { label: "read", description: "d", inputSchema: { type: "object" }, run: async () => "" } as const;
    expect(() => definePlugin({ tools: { "bad name": tool } })).toThrow(/tool name/);
    expect(() => definePlugin({ tools: { t: { ...tool, label: "admin" as "read" } } })).toThrow(/label/);
    expect(() => definePlugin({ tools: { t: { ...tool, inputSchema: { type: "string" } as unknown as { type: "object" } } } })).toThrow(/inputSchema/);
    expect(() => definePlugin({ messages: ["Inbox"] })).toThrow(/messages entry/);
    expect(() => definePlugin({ messages: ["a", "b", "c", "d", "e"] })).toThrow(/messages/);
  });
});

describe("orcie.messages.post through the harness", () => {
  it("posts into a new thread, then replies in it, and the harness records each post", async () => {
    let posted: unknown[] = [];
    const plugin = definePlugin({
      messages: ["inbox"],
      hooks: {
        async events(_req, orcie) {
          const first = await orcie.messages.post({ entry: "inbox", text: "hello" });
          const second = await orcie.messages.post({ entry: "inbox", text: "again", thread: first.thread, key: "k1" });
          posted = [first, second];
          return { status: 200 };
        },
      },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    expect(await h.hook("events", { body: "{}" })).toEqual({ status: 200 });
    expect(h.posts).toEqual([{ entry: "inbox", text: "hello" }, { entry: "inbox", text: "again", thread: (posted[0] as { thread: string }).thread, key: "k1" }]);
    expect(posted).toEqual([{ thread: "th_1", seq: 1 }, { thread: "th_1", seq: 2 }]);
  });

  it("passes the host's refusal code to the plugin as a PluginError", async () => {
    let caught: unknown;
    const plugin = definePlugin({
      messages: ["inbox"],
      hooks: { async events(_req, orcie) { try { await orcie.messages.post({ entry: "nope", text: "x" }); } catch (e) { caught = e; } return { status: 200 }; } },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    await h.hook("events", { body: "" });
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe("not_granted");
  });

  it("lets a test answer the host's side, e.g. a rate limit", async () => {
    let caught: unknown;
    const plugin = definePlugin({
      messages: ["inbox"],
      hooks: { async events(_req, orcie) { try { await orcie.messages.post({ entry: "inbox", text: "x" }); } catch (e) { caught = e; } return { status: 200 }; } },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge", answer: (m) => { if (m === "messages.post") throw new PluginError("rate_limited", { retryAfterMs: 500 }); } });
    await h.start();
    await h.hook("events", { body: "" });
    expect((caught as PluginError).code).toBe("rate_limited");
    expect((caught as PluginError).data).toEqual({ code: "rate_limited", retryAfterMs: 500 });
  });

  it("refuses a post over the text limit before it leaves the plugin", async () => {
    let caught: unknown;
    const plugin = definePlugin({
      messages: ["inbox"],
      hooks: { async events(_req, orcie) { try { await orcie.messages.post({ entry: "inbox", text: "x".repeat(PLUGIN_AGENT_LIMITS.postTextChars + 1) }); } catch (e) { caught = e; } return { status: 200 }; } },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    await h.hook("events", { body: "" });
    expect((caught as PluginError).code).toBe("too_long");
    expect(h.posts).toEqual([]);
  });
});

describe("tool.call through the harness", () => {
  it("runs the tool and answers {text}", async () => {
    const h = pluginHarness(chatBridge(), { pluginId: "chat-bridge" });
    await h.start();
    expect(await h.callTool("find_chat", { q: "ops" }, { agent: "ag_1" })).toEqual({ text: "chat for ops (asked by ag_1)" });
  });

  it("answers bad_input when the input doesn't match inputSchema, without calling run", async () => {
    let ran = false;
    const plugin = definePlugin({ tools: { send_reply: { ...sendReply, run: async () => { ran = true; return ""; } } } });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    for (const input of [{}, { text: 5 }, { text: "x".repeat(4001) }, { text: "ok", extra: 1 }]) {
      const res = await h.callTool("send_reply", input as Record<string, unknown>);
      expect(res).toMatchObject({ error: { code: "bad_input" } });
    }
    expect(ran).toBe(false);
  });

  it("answers a tool's refusal code, hides a crash's message, and refuses an over-long answer", async () => {
    const h = pluginHarness(chatBridge(), { pluginId: "chat-bridge" });
    await h.start();
    expect(await h.callTool("fails", {})).toEqual({ error: { code: "vendor_down" } });
    const crash = await h.callTool("crashes", {});
    expect(crash).toEqual({ error: { code: "error" } });
    expect(JSON.stringify(crash)).not.toContain("secret detail");
    expect(await h.callTool("huge", {})).toEqual({ error: { code: "output_too_large" } });
    expect(await h.callTool("missing", {})).toEqual({ error: { code: "unknown_tool" } });
  });

  it("§0 loop: a hook posts with an origin, and send_reply's reply() goes back to that origin only", async () => {
    const sent: { origin: string; text: string }[] = [];
    const h = pluginHarness(chatBridge(sent), { pluginId: "chat-bridge" });
    await h.start();
    await h.hook("events", { body: JSON.stringify({ chat: "vendor-chat-42", text: "Where is my order?" }) });
    const thread = h.lastPost()!.thread;
    expect(await h.callTool("send_reply", { text: "On its way." }, { agent: "ag_1", thread })).toEqual({ text: "sent" });
    expect(sent).toEqual([{ origin: "vendor-chat-42", text: "On its way." }]);
  });

  it("a later post into an existing thread keeps the thread's first origin, even with an origin of its own (§4.5)", async () => {
    const sent: { origin: string; text: string }[] = [];
    const plugin = definePlugin({
      hooks: {
        async events(req, orcie) {
          const ev = JSON.parse(req.body) as { chat: string; text: string; thread?: string };
          await orcie.messages.post({ entry: "inbox", text: ev.text, origin: ev.chat, ...(ev.thread === undefined ? {} : { thread: ev.thread }) });
          return { status: 200 };
        },
      },
      messages: ["inbox"],
      reply: async ({ origin, text }) => { sent.push({ origin, text }); },
      tools: { send_reply: { ...sendReply, async run(input, call) { await call.reply(String(input.text)); return "sent"; } } },
    });
    const h = pluginHarness(plugin, { pluginId: "chat-bridge" });
    await h.start();
    await h.hook("events", { body: JSON.stringify({ chat: "vendor-chat-42", text: "Where is my order?" }) });
    const thread = h.lastPost()!.thread;
    await h.hook("events", { body: JSON.stringify({ chat: "vendor-chat-99", text: "Me too", thread }) });
    expect(h.lastPost()!.thread).toBe(thread);
    expect(await h.callTool("send_reply", { text: "On its way." }, { agent: "ag_1", thread })).toEqual({ text: "sent" });
    expect(sent).toEqual([{ origin: "vendor-chat-42", text: "On its way." }]);
  });

  it("reply() refuses with not_origin without a thread, or for a thread this plugin didn't start", async () => {
    const sent: { origin: string; text: string }[] = [];
    const h = pluginHarness(chatBridge(sent), { pluginId: "chat-bridge" });
    await h.start();
    expect(await h.callTool("send_reply", { text: "x" }, { agent: "ag_1" })).toEqual({ error: { code: "not_origin" } });
    expect(await h.callTool("send_reply", { text: "x" }, { agent: "ag_1", thread: "th_other" })).toEqual({ error: { code: "not_origin" } });
    expect(sent).toEqual([]);
  });

  it("speaks the wire protocol over stdio: one JSON-RPC message per line", async () => {
    const toPlugin = new PassThrough();
    const fromPlugin = new PassThrough();
    const plugin = definePlugin({ tools: { find_chat: { label: "read", description: "d", inputSchema: { type: "object" }, run: async () => "hi" } } });
    plugin.serve({ input: toPlugin, output: fromPlugin });
    const lines: Record<string, unknown>[] = [];
    const got = new Promise<void>((resolve) => {
      createInterface({ input: fromPlugin }).on("line", (l) => {
        const msg = JSON.parse(l) as Record<string, unknown>;
        lines.push(msg);
        if (msg.method !== undefined) toPlugin.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })}\n`);
        if (msg.method === "ready") toPlugin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tool.call", params: { name: "find_chat", input: {}, call: { agent: "a" } } })}\n`);
        if (msg.id === 2 && msg.method === undefined) resolve();
      });
    });
    toPlugin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { api: "1.0.0", pluginId: "p1", grants: { ports: {}, net: [], secrets: [], people: [] } } })}\n`);
    await got;
    expect(lines[0]).toEqual({ jsonrpc: "2.0", id: 1, result: { api: PLUGIN_API_VERSION } });
    expect(lines.map((l) => l.method).filter(Boolean)).toEqual(["register", "ready"]);
    expect(lines.at(-1)).toEqual({ jsonrpc: "2.0", id: 2, result: { text: "hi" } });
  });
});

describe("the harness's other host calls", () => {
  it("plays fetch, kv and log, and sends notify.send", async () => {
    const def: PluginDefinition = {
      notify: {
        alerts: {
          async send({ notice }, orcie) {
            await orcie.kv.put("last", notice.title);
            const res = await orcie.fetch({ url: "{{secret:URL}}", method: "POST", body: notice.text });
            await orcie.log("info", `status ${res.status} last ${await orcie.kv.get("last")}`);
          },
        },
      },
    };
    const h = pluginHarness(definePlugin(def), { pluginId: "p1", fetch: () => ({ status: 202, headers: {}, body: "" }) });
    await h.start();
    expect(await h.call("notify.send", { id: "alerts", personRef: "pr_1", notice: { title: "T", text: "body" } })).toEqual({ ok: true });
    expect(h.fetches).toEqual([{ url: "{{secret:URL}}", method: "POST", body: "body" }]);
    expect(h.kv.get("last")).toBe("T");
    expect(h.logs).toEqual([{ level: "info", text: "status 202 last T" }]);
  });

  it("answers an unknown port or method with a refusal code", async () => {
    const h = pluginHarness(definePlugin({ notify: { alerts: { send: async () => {} } } }), { pluginId: "p1" });
    await h.start();
    await expect(h.call("notify.send", { id: "other", personRef: "pr_1", notice: { title: "", text: "" } })).rejects.toMatchObject({ code: "unknown_port" });
    await expect(h.call("signin.begin", { id: "x", state: "s", redirect: "r" })).rejects.toMatchObject({ code: "unknown_method" });
  });
});

describe("checkInput: the JSON Schema subset the SDK checks", () => {
  const schema = {
    type: "object",
    properties: {
      s: { type: "string", minLength: 1, maxLength: 3, pattern: "^[a-z]+$" },
      n: { type: "integer", minimum: 1, maximum: 9 },
      e: { enum: ["a", "b"] },
      l: { type: "array", items: { type: "number" }, maxItems: 2 },
      o: { type: "object", properties: { b: { type: "boolean" } }, required: ["b"] },
    },
    required: ["s"],
  };
  it.each([
    [{ s: "ab" }, true],
    [{ s: "ab", n: 3, e: "a", l: [1, 2.5], o: { b: false } }, true],
    [{}, false],
    [{ s: "" }, false],
    [{ s: "abcd" }, false],
    [{ s: "AB" }, false],
    [{ s: "a", n: 1.5 }, false],
    [{ s: "a", n: 10 }, false],
    [{ s: "a", e: "c" }, false],
    [{ s: "a", l: [1, 2, 3] }, false],
    [{ s: "a", l: ["x"] }, false],
    [{ s: "a", o: {} }, false],
    [[], false],
    [null, false],
  ])("%j → %s", (input, ok) => expect(checkInput(schema, input) === undefined).toBe(ok));
});
