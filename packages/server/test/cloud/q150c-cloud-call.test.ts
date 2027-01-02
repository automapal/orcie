// [automapal-orcie-fe-3] Q150c (#2038 §6.1): `cloud.call`: shared-mode scope only, checked params, the per-instance limits, and a
// metadata-only audit.
import { describe, expect, it } from "vitest";
import { PLUGIN_CLOUD_CALL_LIMITS } from "@orcie/contract";
import { createCloudCall, pathTemplate, type CloudCallSend, type SharedBinding } from "../../src/domain/cloud-call.js";

const SCOPE = { bindingId: "b1", channelId: "chat" };
const SHARED: SharedBinding = { provider: "chat-test", space: "spaces/AAA", bindingRef: "bref_1" };

function world(o: { shared?: boolean; answer?: CloudCallSend | (() => Promise<CloudCallSend>) } = {}) {
  let now = 1_800_000_000_000;
  const audits: string[] = [];
  const sent: unknown[][] = [];
  const c = createCloudCall({
    sharedBinding: (pid, scope) => (o.shared === false || pid !== "chat" || scope.bindingId !== "b1" ? undefined : SHARED),
    send: async (b, req) => { sent.push([b, req]); const a = o.answer ?? { kind: "ok", status: 200, headers: { "content-type": "application/json" }, body: "{}" }; return typeof a === "function" ? a() : a; },
    nowMs: () => now,
    audit: (kind, detail) => { expect(kind).toBe("channel.cloud_call"); audits.push(detail); },
  });
  return { call: (p: unknown, scope: typeof SCOPE | null = SCOPE, pid = "chat") => c.call(pid, p, scope ?? undefined), isShared: c.isShared, audits, sent, tick: (ms: number) => { now += ms; } };
}
const POST = { method: "POST", path: "spaces/AAA/messages", body: JSON.stringify({ text: "hi" }) };

describe("cloud.call", () => {
  it("passes the call on with the binding's provider, space and ref, and audits method, path template and status only", async () => {
    const w = world();
    expect(await w.call({ ...POST, query: { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } })).toEqual({ status: 200, headers: { "content-type": "application/json" }, body: "{}" });
    expect(w.sent).toEqual([[SHARED, { ...POST, query: { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } }]]);
    expect(w.audits).toEqual(["POST spaces/{}/messages 200"]);
    expect(w.audits.join()).not.toContain("hi");
  });
  it("not_shared with no scope, another plugin or an own-mode binding, before the params are looked at", async () => {
    expect(await world().call(POST, null)).toEqual({ error: { code: "not_shared" } });
    expect(await world().call(POST, SCOPE, "other")).toEqual({ error: { code: "not_shared" } });
    const own = world({ shared: false });
    expect(await own.call({ nonsense: true })).toEqual({ error: { code: "not_shared" } });
    expect(own.sent).toEqual([]);
    expect(own.audits).toEqual([]);
  });
  it("isShared (which sets a reply's mode to cloud) is true only for a shared binding of that plugin", () => {
    expect(world().isShared("chat", SCOPE)).toBe(true);
    expect(world().isShared("other", SCOPE)).toBe(false);
    expect(world().isShared("chat", { bindingId: "b2", channelId: "chat" })).toBe(false);
    expect(world({ shared: false }).isShared("chat", SCOPE)).toBe(false);
  });

  it("refuses bad params: method, path shape, dot segments, query, body size or not a JSON object, extra fields", async () => {
    const w = world();
    const bad: unknown[] = [
      null, [], { ...POST, method: "TRACE" }, { ...POST, path: "/spaces/AAA" }, { ...POST, path: "spaces//AAA" }, { ...POST, path: "spaces/../x" },
      { ...POST, path: "spaces/AAA?x=1" }, { ...POST, path: "a".repeat(PLUGIN_CLOUD_CALL_LIMITS.pathChars + 1) }, { ...POST, query: { "bad key": "v" } },
      { ...POST, query: { k: 1 } }, { ...POST, body: { text: "hi" } }, { ...POST, body: JSON.stringify({ t: "x".repeat(PLUGIN_CLOUD_CALL_LIMITS.bodyBytes) }) },
      { ...POST, body: "not json" }, { ...POST, body: "[1]" }, { ...POST, body: "null" }, { ...POST, body: "\"hi\"" },
      { ...POST, media: "yes" }, { ...POST, headers: { authorization: "x" } }, { ...POST, space: "spaces/BBB" },
    ];
    for (const p of bad) expect(await w.call(p), JSON.stringify(p)?.slice(0, 80)).toEqual({ error: { code: "bad_params" } });
    expect(w.sent).toEqual([]);
  });
  it(`${PLUGIN_CLOUD_CALL_LIMITS.perMinute} a minute per instance, then rate_limited until the minute has passed`, async () => {
    const w = world();
    for (let i = 0; i < PLUGIN_CLOUD_CALL_LIMITS.perMinute; i++) expect(await w.call(POST)).toHaveProperty("status", 200);
    expect(await w.call(POST)).toEqual({ error: { code: "rate_limited" } });
    expect(w.audits.at(-1)).toBe("POST spaces/{}/messages rate_limited");
    expect(w.sent).toHaveLength(PLUGIN_CLOUD_CALL_LIMITS.perMinute);
    w.tick(60_000);
    expect(await w.call(POST)).toHaveProperty("status", 200);
  });
  it("50 MB of media a day, then media calls are rate_limited (other calls still go)", async () => {
    const big = "A".repeat(Math.ceil((PLUGIN_CLOUD_CALL_LIMITS.mediaBytesPerDay * 4) / 3));
    const w = world({ answer: { kind: "ok", status: 200, headers: {}, body: big } });
    const GET = { method: "GET", path: "media/xyz", media: true };
    expect(await w.call(GET)).toHaveProperty("status", 200);
    w.tick(60_000);
    expect(await w.call(GET)).toEqual({ error: { code: "rate_limited" } });
    expect(await w.call(POST)).toHaveProperty("status", 200);
    w.tick(86_400_000);
    expect(await w.call(GET)).toHaveProperty("status", 200);
  });
  it("the cloud's refusals come back as codes, and a thrown send is cloud_unreachable", async () => {
    const w = world({ answer: { kind: "error", code: "path_not_allowed" } });
    expect(await w.call({ method: "DELETE", path: "spaces/BBB/messages/m1" })).toEqual({ error: { code: "path_not_allowed" } });
    expect(w.audits).toEqual(["DELETE spaces/{}/messages/{} path_not_allowed"]);
    const t = world({ answer: () => Promise.reject(new Error("down")) });
    expect(await t.call(POST)).toEqual({ error: { code: "cloud_unreachable" } });
  });
  it("the path template keeps collection names and drops every id", () => {
    expect(pathTemplate("spaces/AAA/messages/BBB:update")).toBe("spaces/{}/messages/{}");
    expect(pathTemplate("media/some-resource-name")).toBe("media/{}");
  });
});
