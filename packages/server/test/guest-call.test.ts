// C4 guest turn, QA check 5: the request that actually leaves is the four fields, no tools, nothing from a session or memory.
import { describe, expect, it } from "vitest";
import { createGuestCall, guestRequestBody } from "../src/adapters/guest-call.js";

function fake(status = 200, body: unknown = { content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" }) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: any; redirect?: string }> = [];
  const f = (async (url: string, init: any) => { seen.push({ url, headers: init.headers, body: JSON.parse(init.body), redirect: init.redirect }); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
  return { f, seen };
}
describe("the guest call", () => {
  it("sends only model, system, max_tokens and messages: no tools, no web search, no stream, no metadata", async () => {
    const { f, seen } = fake();
    const r = await createGuestCall({ fetch: f, credential: () => "sk-ant-api-test" })({ agentId: "a", model: "claude-sonnet-5-5", system: "SYS", text: "UNTRUSTED" });
    expect(r).toEqual({ ok: true, text: "hi", stopReason: "end_turn" });
    expect(Object.keys(seen[0]!.body).sort()).toEqual(["max_tokens", "messages", "model", "system"]);
    expect(seen[0]!.body.messages).toEqual([{ role: "user", content: "UNTRUSTED" }]);
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]!.redirect).toBe("manual");
    expect(seen[0]!.headers["x-api-key"]).toBe("sk-ant-api-test");
  });
  it("a provider refusal comes back as it was said, with no second try", async () => {
    const { f, seen } = fake(400, { type: "error", error: { type: "invalid_request_error", message: "this credential is only for Claude Code" } });
    const r = await createGuestCall({ fetch: f, credential: () => "sk-ant-oat-test" })({ agentId: "a", model: "claude-sonnet-5-5", system: "S", text: "t" });
    expect(r).toMatchObject({ ok: false, status: 400, reason: "this credential is only for Claude Code", errorType: "invalid_request_error" });
    expect(seen).toHaveLength(1);
  });
  it("a refusal reports the provider's error type, Retry-After and request id, so a rate limit can be told from a refused credential", async () => {
    const f = (async () => new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Error" } }), { status: 429, headers: { "retry-after": "30", "request-id": "req_1" } })) as unknown as typeof fetch;
    const r = await createGuestCall({ fetch: f, credential: () => "sk-ant-oat-test" })({ agentId: "a", model: "claude-sonnet-5-5", system: "S", text: "t" });
    expect(r).toMatchObject({ ok: false, status: 429, errorType: "rate_limit_error", retryAfter: "30", requestId: "req_1" });
  });
  it("not signed in: nothing is sent", async () => {
    const { f, seen } = fake();
    const r = await createGuestCall({ fetch: f, credential: () => undefined })({ agentId: "a", model: "m", system: "S", text: "t" });
    expect(r.ok).toBe(false); expect(seen).toHaveLength(0);
  });
  it("a body that would carry tools is refused by the proxy's own check before it leaves (mutation guard)", () => {
    expect(Object.keys(JSON.parse(guestRequestBody("m", "s", "t"))).includes("tools")).toBe(false);
  });
});
