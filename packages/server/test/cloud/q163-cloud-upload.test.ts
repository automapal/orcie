// [automapal-orcie-be-2] Q163 (#9347): `cloud.call` gains an `upload` part ({content_type, data}: data base64, as a download gives
// it, or base64url; at most 10 MB decoded, counted in the 50 MB a day). On the wire it is the cloud's one `media` field (cloud
// chat-google.ts), its data unpadded base64url. The rest of the chat/call wire is q150c-chat-call-wire.test.ts (fe-3).
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PLUGIN_CLOUD_CALL_LIMITS as L, type PluginCloudCallRequest, type PluginCloudCallWire } from "@orcie/contract";
import { createCloudSignIn, SIGN_CHAT_CALL } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { base64Bytes, createCloudCall, type CloudCallSend, type SharedBinding } from "../../src/domain/cloud-call.js";

const SCOPE = { bindingId: "b1", channelId: "chat" };
const SHARED: SharedBinding = { provider: "google", space: "spaces/AAA", bindingRef: "bref_1" };
const b64 = (n: number) => Buffer.alloc(n, 7).toString("base64url");
const UPLOAD = { method: "POST", path: "spaces/AAA/attachments:upload", body: JSON.stringify({ filename: "a.png" }), upload: { content_type: "image/png", data: b64(1000) } };
const DOWNLOAD = { method: "GET", path: "media/xyz", media: true };

function world() {
  let now = 1_800_000_000_000;
  const sent: PluginCloudCallWire[] = [];
  const c = createCloudCall({
    sharedBinding: () => SHARED,
    send: async (_b, req): Promise<CloudCallSend> => { sent.push(req); return { kind: "ok", status: 200, headers: {}, body: req.media ? b64(L.mediaBytes) : "{}" }; },
    nowMs: () => now,
    audit: () => {},
  });
  return { call: (p: unknown) => c.call("chat", p, SCOPE), sent, tick: (ms: number) => { now += ms; } };
}

describe("Q163 cloud.call upload (domain)", () => {
  it("passes an upload on, with its content type and data", async () => {
    const w = world();
    expect(await w.call(UPLOAD)).toHaveProperty("status", 200);
    expect(w.sent).toEqual([UPLOAD]);
  });
  it("base64Bytes: the decoded size of base64 or base64url, padded or not, else undefined", () => {
    for (const n of [0, 1, 2, 3, 4, 1000]) {
      const buf = Buffer.alloc(n, 0xfb);
      expect(base64Bytes(buf.toString("base64url"))).toBe(n);
      expect(base64Bytes(buf.toString("base64"))).toBe(n);
    }
    expect(base64Bytes("AA+/")).toBe(3);
    expect(base64Bytes("AAA=")).toBe(2);
    expect(base64Bytes("AA==")).toBe(1);
    for (const bad of ["AAAA=", "AAA==", "A", "AAAAA", "AA*A", "AAAAA===", "A=AA"]) expect(base64Bytes(bad), bad).toBeUndefined();
  });
  it("takes standard padded base64 data too, as a download hands it back", async () => {
    const w = world();
    const up = { ...UPLOAD, upload: { content_type: "image/png", data: Buffer.from([0xfb, 0xff, 0xfe, 0x01]).toString("base64") } };
    expect(up.upload.data).toMatch(/[+/]/);
    expect(await w.call(up)).toHaveProperty("status", 200);
    expect(w.sent).toEqual([up]);
  });
  it("refuses bad uploads and bodies that are not a JSON object as bad_params, before the cloud is asked", async () => {
    const w = world();
    const bad: unknown[] = [
      { ...UPLOAD, method: "PUT" }, { ...UPLOAD, media: true }, { ...UPLOAD, upload: "x" }, { ...UPLOAD, upload: { ...UPLOAD.upload, name: "a" } },
      { ...UPLOAD, upload: { content_type: "image/png; x=1", data: b64(3) } }, { ...UPLOAD, upload: { content_type: "png", data: b64(3) } },
      { ...UPLOAD, upload: { content_type: "a/" + "b".repeat(200), data: b64(3) } }, { ...UPLOAD, upload: { content_type: "image/png", data: "" } },
      { ...UPLOAD, upload: { content_type: "image/png", data: "A" } }, { ...UPLOAD, upload: { content_type: "image/png", data: "AA*A" } },
      { ...UPLOAD, upload: { content_type: "image/png", data: "AAAAA===" } }, { ...UPLOAD, upload: { content_type: "image/png", data: "x".repeat(20_000_000) } },
      { ...UPLOAD, upload: { content_type: "image/png", data: "AAAAA" } }, { ...UPLOAD, upload: { content_type: "image/png" } },
      { ...UPLOAD, upload: { content_type: "image/png", data: b64(L.mediaBytes + 1) } },
      { ...UPLOAD, body: "[]" }, { ...UPLOAD, body: "\"text\"" }, { ...UPLOAD, body: "not json" }, { ...UPLOAD, body: "null" },
    ];
    for (const p of bad) expect(await w.call(p), JSON.stringify(p).slice(0, 120)).toEqual({ error: { code: "bad_params" } });
    expect(w.sent).toEqual([]);
    expect(await w.call({ ...UPLOAD, upload: { content_type: "image/png", data: b64(L.mediaBytes) } })).toHaveProperty("status", 200);
  });
  it("an upload counts toward the 50 MB a day: one that would pass it is refused, a smaller one still goes, and downloads see it", async () => {
    const w = world();
    const full = { ...UPLOAD, upload: { content_type: "image/png", data: b64(L.mediaBytes) } };
    const n = Math.floor(L.mediaBytesPerDay / L.mediaBytes);
    for (let i = 0; i < n - 1; i++) expect(await w.call(full)).toHaveProperty("status", 200);
    const left = L.mediaBytesPerDay - (n - 1) * L.mediaBytes;
    expect(await w.call({ ...UPLOAD, upload: { content_type: "image/png", data: b64(left - 1) } })).toHaveProperty("status", 200);
    expect(await w.call({ ...UPLOAD, upload: { content_type: "image/png", data: b64(2) } })).toEqual({ error: { code: "rate_limited" } });
    expect(await w.call({ ...UPLOAD, upload: { content_type: "image/png", data: b64(1) } })).toHaveProperty("status", 200);
    expect(await w.call(DOWNLOAD)).toEqual({ error: { code: "rate_limited" } });
    expect(await w.call({ method: "POST", path: "spaces/AAA/messages", body: "{}" })).toHaveProperty("status", 200);
    w.tick(86_400_001);
    expect(await w.call(full)).toHaveProperty("status", 200);
  });
  it("downloads count toward the day too, and then stop an upload", async () => {
    const w = world();
    for (let i = 0; i < L.mediaBytesPerDay / L.mediaBytes; i++) expect(await w.call(DOWNLOAD)).toHaveProperty("status", 200);
    expect(await w.call(UPLOAD)).toEqual({ error: { code: "rate_limited" } });
  });
});

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
/** The cloud's chat/call answer (chat-google.ts): the body always base64url, the content type beside it. */
const cloudAnswer = (status: number, body: Buffer | string, contentType = "application/json") =>
  new Response(JSON.stringify({ status, content_type: contentType, body: Buffer.from(body).toString("base64url") }), { status: 200, headers: { "content-type": "application/json" } });

function client(reply: () => Response) {
  const d = mkdtempSync(join(tmpdir(), "orcie-q163-")); dirs.push(d);
  const inst = generateKeyPairSync("ed25519"), root = generateKeyPairSync("ed25519");
  const calls: Array<{ url: string; body: string; sig: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? ""), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "" });
    return reply();
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(d);
  store.setRegistration({ instanceId: "inst_abc", registeredAt: "2026-12-06T00:00:00Z" });
  const c = createCloudSignIn({ store, root: root.publicKey, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000, fetch: fetchFn, base: "https://cloud.test" });
  return { chatCall: (req: PluginCloudCallWire) => c.chatCall!(SHARED, req), calls, inst };
}
const sentJson = (w: { calls: Array<{ body: string }> }) => JSON.parse(w.calls[0]!.body) as Record<string, unknown>;

describe("Q163 chatCall upload on the wire (cloud client)", () => {
  it("an upload sends media {content_type, data} with the data as unpadded base64url, signed, and the metadata body as an object", async () => {
    const w = client(() => cloudAnswer(200, JSON.stringify({ attachmentDataRef: { resourceName: "r1" } })));
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x01, 0x02]);
    const r = await w.chatCall({ method: "POST", path: "spaces/AAA/attachments:upload", body: JSON.stringify({ filename: "a.png" }), upload: { content_type: "image/png", data: bytes.toString("base64") } });
    expect(r).toEqual({ kind: "ok", status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ attachmentDataRef: { resourceName: "r1" } }) });
    expect(w.calls[0]!.url).toBe("https://cloud.test/api/v1/chat/call");
    const s = sentJson(w);
    expect(s).toMatchObject({ method: "POST", path: "spaces/AAA/attachments:upload", body: { filename: "a.png" }, media: { content_type: "image/png", data: bytes.toString("base64url") } });
    expect((s["media"] as { data: string }).data).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from((s["media"] as { data: string }).data, "base64url")).toEqual(bytes);
    expect(verify(null, Buffer.from(SIGN_CHAT_CALL + w.calls[0]!.body), w.inst.publicKey, Buffer.from(w.calls[0]!.sig, "base64url"))).toBe(true);
  });
  it("base64url upload data goes as it is; a call with no upload sends no media", async () => {
    const w = client(() => cloudAnswer(200, "{}"));
    const data = Buffer.from([0xfb, 0xff]).toString("base64url");
    await w.chatCall({ method: "POST", path: "spaces/AAA/attachments:upload", upload: { content_type: "image/png", data } });
    await w.chatCall({ method: "POST", path: "spaces/AAA/messages", body: "{}" });
    expect((JSON.parse(w.calls[0]!.body) as { media: unknown }).media).toEqual({ content_type: "image/png", data });
    expect(JSON.parse(w.calls[1]!.body)).not.toHaveProperty("media");
  });
  it("a download's bytes come back as base64, which an upload takes again", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]);
    const w = client(() => cloudAnswer(200, png, "image/png"));
    const r = await w.chatCall({ method: "GET", path: "media/xyz", media: true });
    expect(r).toEqual({ kind: "ok", status: 200, headers: { "content-type": "image/png" }, body: png.toString("base64") });
    expect(base64Bytes((r as { body: string }).body)).toBe(png.length);
  });
  it("a cloud refusal of an upload (413 too_large, 400 malformed) is cloud_refused, 429 is rate_limited", async () => {
    const err = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status });
    const up: PluginCloudCallWire = { method: "POST", path: "spaces/AAA/attachments:upload", upload: { content_type: "image/png", data: b64(3) } };
    expect(await client(err(413, "too_large")).chatCall(up)).toEqual({ kind: "error", code: "cloud_refused" });
    expect(await client(err(400, "malformed")).chatCall(up)).toEqual({ kind: "error", code: "cloud_refused" });
    expect(await client(err(429, "rate_limited")).chatCall(up)).toEqual({ kind: "error", code: "rate_limited" });
  });
});
