// #1662 slice 3 [automapal-orcie-be]: a channel's per-binding `{{secret:NAME}}` (docs/design/d1662-chat-channels.md §7.3). It is filled
// only for the one binding in scope and only with a slot of that binding's channel; otherwise `secret_scope`, audited plugin.refused.
import { describe, expect, it } from "vitest";
import { pluginFetcher, type PluginFetchOptions } from "../../src/adapters/plugin-fetch.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import { PluginRpcError } from "../../src/domain/plugin-rpc.js";
import type { AuditEvent } from "../../src/ports.js";

const PUBLIC = "93.184.216.34";

function setup(scope: { bindingId: string; channelId: string } | undefined) {
  const audit: string[] = [];
  const sent: Array<{ headers: Record<string, string> }> = [];
  const request: NonNullable<PluginFetchOptions["request"]> = async (_a, _u, init) => {
    sent.push({ headers: { ...(init.headers ?? {}) } });
    return new Response(`echo ${JSON.stringify(init.headers)}`, { status: 200 });
  };
  const values: Record<string, Record<string, string>> = { b1: { BOT_TOKEN: "xoxb-binding-one" }, b2: { BOT_TOKEN: "xoxb-binding-two" } };
  const p: InstalledPlugin = {
    pluginId: "teams", packageDir: "/x", entry: "main.js",
    grants: {
      net: ["api.example.com", "chat.example.com"], secrets: [], people: [],
      ports: { channels: [
        { id: "chat", label: "Chat", secrets: [{ name: "BOT_TOKEN", label: "Bot token", hosts: ["chat.example.com"] }] },
        { id: "other", label: "Other", secrets: [{ name: "OTHER_KEY", label: "Key", hosts: ["chat.example.com"] }] },
      ] },
    },
  };
  const f = pluginFetcher({
    audit: { record: (e: AuditEvent) => { audit.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] } as never,
    resolve: async () => [PUBLIC], own: new Set<string>(), request, now: () => 0,
    secretValue: () => undefined,
    bindingScope: (pluginId) => (pluginId === "teams" ? scope : undefined),
    bindingSecretValue: (pluginId, bindingId, name) => (pluginId === "teams" ? values[bindingId]?.[name] : undefined),
  })(p);
  const code = async (params: unknown) => { try { await f(params); return "ok"; } catch (e) { return e instanceof PluginRpcError ? e.code : String(e); } };
  return { f, audit, sent, code };
}
const call = (name: string, url = "https://chat.example.com/send") => ({ url, method: "POST", headers: { authorization: `Bearer {{secret:${name}}}` }, body: "{}" });

describe("#1662 §7.3 the per-binding secret scope", () => {
  it("no binding in scope: secret_scope, audited, nothing sent", async () => {
    const s = setup(undefined);
    expect(await s.code(call("BOT_TOKEN"))).toBe("secret_scope");
    expect(s.audit).toEqual(["plugin.refused teams secret_scope"]);
    expect(s.sent).toHaveLength(0);
  });

  it("a slot of another channel than the binding's: secret_scope", async () => {
    const s = setup({ bindingId: "b1", channelId: "chat" });
    expect(await s.code(call("OTHER_KEY"))).toBe("secret_scope");
    expect(s.sent).toHaveLength(0);
  });

  it("fills the binding in scope's own value, only to the slot's hosts, and redacts it from the answer", async () => {
    const s = setup({ bindingId: "b1", channelId: "chat" });
    const r = await s.f(call("BOT_TOKEN")) as { body: string };
    expect(s.sent[0]!.headers.authorization).toBe("Bearer xoxb-binding-one");
    expect(r.body).not.toContain("xoxb-binding-one");
    expect(r.body).toContain("[secret]");
    expect(await s.code(call("BOT_TOKEN", "https://api.example.com/x"))).toBe("secret_not_allowed");
    expect(JSON.stringify(s.audit)).not.toContain("xoxb");
  });
});
