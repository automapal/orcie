// Q150c: chatCall speaks the cloud's /api/v1/chat/call wire (cloud chat-google.ts call()): the body goes as a JSON object, no
// media field (the cloud tells a download from its media/ path), and the answer {status, content_type, body (base64url)} is
// decoded: text for a call, standard base64 for a media call. Found by automapal-orcie-be-2. Author: automapal-orcie-fe-3.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn, SIGN_CHAT_CALL } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const B = { provider: "chat", space: "spaces/AAA", bindingRef: "bref_1" };
const b64u = (s: string | Buffer) => Buffer.from(s).toString("base64url");

function client(reply: () => Response, registered = true) {
  const d = mkdtempSync(join(tmpdir(), "orcie-q150c-wire-")); dirs.push(d);
  const inst = generateKeyPairSync("ed25519"), root = generateKeyPairSync("ed25519");
  const calls: Array<{ url: string; body: string; sig: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? ""), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "" });
    return reply();
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(d);
  if (registered) store.setRegistration({ instanceId: "inst_abc", registeredAt: "2026-12-06T00:00:00Z" });
  const c = createCloudSignIn({ store, root: root.publicKey, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000, fetch: fetchFn, base: "https://cloud.test" });
  return { chatCall: c.chatCall!.bind(c), calls, inst };
}

describe("Q150c chatCall wire (cloud client)", () => {
  it("posts the body as a JSON object, signed with the chat-call label, with no media field", async () => {
    const w = client(() => json(200, { status: 200, content_type: "application/json", body: b64u('{"name":"spaces/AAA/messages/m1"}') }));
    const r = await w.chatCall(B, { method: "POST", path: "spaces/AAA/messages", query: { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" }, body: '{"text":"hi"}' });
    expect(r).toEqual({ kind: "ok", status: 200, headers: { "content-type": "application/json" }, body: '{"name":"spaces/AAA/messages/m1"}' });
    const call = w.calls[0]!;
    expect(call.url).toBe("https://cloud.test/api/v1/chat/call");
    const sent = JSON.parse(call.body);
    expect(Object.keys(sent).sort()).toEqual(["binding_ref", "body", "iat", "instance_id", "method", "nonce", "path", "provider", "query", "space"]);
    expect(sent).toMatchObject({ instance_id: "inst_abc", provider: "chat", space: "spaces/AAA", binding_ref: "bref_1", method: "POST", path: "spaces/AAA/messages", iat: 1_800_000_000 });
    expect(sent.body).toEqual({ text: "hi" });
    expect(verify(null, Buffer.from(SIGN_CHAT_CALL + call.body), w.inst.publicKey, Buffer.from(call.sig, "base64url"))).toBe(true);
  });
  it("a media GET sends no media field and hands back the bytes as standard base64", async () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x3e, 0x3f, 0xfb]);
    const w = client(() => json(200, { status: 200, content_type: "image/png", body: b64u(bytes) }));
    const r = await w.chatCall(B, { method: "GET", path: "media/abc", media: true });
    expect(r).toEqual({ kind: "ok", status: 200, headers: { "content-type": "image/png" }, body: bytes.toString("base64") });
    const sent = JSON.parse(w.calls[0]!.body);
    expect(sent).not.toHaveProperty("media");
    expect(sent).not.toHaveProperty("body");
  });
  it("an empty answer with no content type is an empty text body with no headers", async () => {
    const w = client(() => json(200, { status: 204, body: "" }));
    expect(await w.chatCall(B, { method: "DELETE", path: "spaces/AAA/messages/m1" })).toEqual({ kind: "ok", status: 204, headers: {}, body: "" });
  });
  it("a body that is not a JSON object is bad_params without a call", async () => {
    const w = client(() => json(200, {}));
    for (const body of ["not json", "[1]", "null", '"hi"']) expect(await w.chatCall(B, { method: "POST", path: "spaces/AAA/messages", body }), body).toEqual({ kind: "error", code: "bad_params" });
    expect(w.calls).toEqual([]);
  });
  it("a malformed answer is bad_response", async () => {
    for (const a of [{ status: 200, body: "not base64url!" }, { status: 200, body: 5 }, { status: 99, body: "" }, { status: 200, body: "", content_type: 7 }, { status: 200, body: "", content_type: "x".repeat(201) }])
      expect(await client(() => json(200, a)).chatCall(B, { method: "GET", path: "spaces/AAA" }), JSON.stringify(a)).toEqual({ kind: "error", code: "bad_response" });
  });
  it("maps the cloud's refusals: 5xx unreachable, 429 rate_limited, 403 path_not_allowed, other refused; no registration is refused", async () => {
    const at = async (status: number, body: unknown) => (await client(() => json(status, body)).chatCall(B, { method: "GET", path: "spaces/AAA" }));
    expect(await at(503, { error: "unavailable" })).toEqual({ kind: "error", code: "cloud_unreachable" });
    expect(await at(502, { error: "upstream" })).toEqual({ kind: "error", code: "cloud_unreachable" });
    expect(await at(429, { error: "rate_limited" })).toEqual({ kind: "error", code: "rate_limited" });
    expect(await at(403, { error: "path_not_allowed" })).toEqual({ kind: "error", code: "path_not_allowed" });
    expect(await at(403, { error: "not_member" })).toEqual({ kind: "error", code: "cloud_refused" });
    expect(await at(400, { error: "malformed" })).toEqual({ kind: "error", code: "cloud_refused" });
    const none = client(() => json(200, {}), false);
    expect(await none.chatCall(B, { method: "GET", path: "spaces/AAA" })).toEqual({ kind: "error", code: "cloud_refused" });
    expect(none.calls).toEqual([]);
  });
});
