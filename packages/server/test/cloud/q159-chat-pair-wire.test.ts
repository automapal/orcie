// Q159: chatCode / chatBind / chatUnbind speak the cloud's wire (cloud chat-google.ts registerCode / bind / unbind): the paths,
// the body keys, the SIGN_CHAT_* labels, and how each answer maps to a kind. Author: automapal-orcie-fe-2.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn, SIGN_CHAT_BIND, SIGN_CHAT_CODE, SIGN_CHAT_UNBIND } from "../../src/adapters/cloud-client.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function client(reply: () => Response | Promise<Response>, registered = true) {
  const d = mkdtempSync(join(tmpdir(), "orcie-q159-wire-")); dirs.push(d);
  const inst = generateKeyPairSync("ed25519"), root = generateKeyPairSync("ed25519");
  const calls: Array<{ url: string; body: string; sig: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? ""), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "" });
    return reply();
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(d);
  if (registered) store.setRegistration({ instanceId: "inst_abc", registeredAt: "2026-12-06T00:00:00Z" });
  const c = createCloudSignIn({ store, root: root.publicKey, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000, fetch: fetchFn, base: "https://cloud.test" });
  return { c, calls, inst };
}
const signedBy = (w: ReturnType<typeof client>, label: string) => verify(null, Buffer.from(label + w.calls[0]!.body), w.inst.publicKey, Buffer.from(w.calls[0]!.sig, "base64url"));

describe("Q159 chat pairing wire (cloud client)", () => {
  it("chatCode posts /api/v1/chat/codes with the code hash and exp, signed with the chat-code label", async () => {
    const w = client(() => json(200, { ok: true }));
    expect(await w.c.chatCode!("google", "h".repeat(43), 1_800_000_500)).toEqual({ kind: "ok" });
    expect(w.calls[0]!.url).toBe("https://cloud.test/api/v1/chat/codes");
    const sent = JSON.parse(w.calls[0]!.body);
    expect(Object.keys(sent).sort()).toEqual(["code_hash", "exp", "iat", "instance_id", "nonce", "provider"]);
    expect(sent).toMatchObject({ instance_id: "inst_abc", provider: "google", code_hash: "h".repeat(43), exp: 1_800_000_500, iat: 1_800_000_000 });
    expect(signedBy(w, SIGN_CHAT_CODE)).toBe(true);
    expect(signedBy(w, SIGN_CHAT_BIND)).toBe(false);
  });
  it("chatBind posts /api/v1/chat/spaces with the space and binding ref, signed with the chat-bind label", async () => {
    const w = client(() => json(200, { ok: true }));
    expect(await w.c.chatBind!("google", "spaces/AAA", "bref_1")).toEqual({ kind: "ok" });
    expect(w.calls[0]!.url).toBe("https://cloud.test/api/v1/chat/spaces");
    const sent = JSON.parse(w.calls[0]!.body);
    expect(Object.keys(sent).sort()).toEqual(["binding_ref", "iat", "instance_id", "nonce", "provider", "space"]);
    expect(sent).toMatchObject({ instance_id: "inst_abc", provider: "google", space: "spaces/AAA", binding_ref: "bref_1", iat: 1_800_000_000 });
    expect(signedBy(w, SIGN_CHAT_BIND)).toBe(true);
    expect(signedBy(w, SIGN_CHAT_CODE)).toBe(false);
  });
  it("chatUnbind posts /api/v1/chat/spaces/delete with the space, signed with the chat-unbind label", async () => {
    const w = client(() => json(200, { deleted: true }));
    expect(await w.c.chatUnbind!("google", "spaces/AAA")).toEqual({ kind: "deleted" });
    expect(w.calls[0]!.url).toBe("https://cloud.test/api/v1/chat/spaces/delete");
    const sent = JSON.parse(w.calls[0]!.body);
    expect(Object.keys(sent).sort()).toEqual(["iat", "instance_id", "nonce", "provider", "space"]);
    expect(sent).toMatchObject({ instance_id: "inst_abc", provider: "google", space: "spaces/AAA", iat: 1_800_000_000 });
    expect(signedBy(w, SIGN_CHAT_UNBIND)).toBe(true);
    expect(signedBy(w, SIGN_CHAT_BIND)).toBe(false);
  });
  it("chatCode maps the answers: 429 too_many_codes, 409 duplicate, 5xx or no answer unreachable, other refused", async () => {
    const at = async (r: () => Response | Promise<Response>) => (await client(r).c.chatCode!("google", "h", 1_800_000_500)).kind;
    expect(await at(() => json(429, { error: "too_many_codes" }))).toBe("too_many_codes");
    expect(await at(() => json(409, { error: "duplicate" }))).toBe("duplicate");
    expect(await at(() => json(503, { error: "unavailable" }))).toBe("cloud_unreachable");
    expect(await at(() => json(500, {}))).toBe("cloud_unreachable");
    expect(await at(() => Promise.reject(new Error("down")))).toBe("cloud_unreachable");
    expect(await at(() => json(400, { error: "malformed" }))).toBe("refused");
    expect(await at(() => json(429, { error: "other" }))).toBe("refused");
    expect(await at(() => json(200, { ok: false }))).toBe("refused");
  });
  it("chatBind maps the answers: 404 not_pending, 409 space_taken, 429 too_many_spaces, 5xx unreachable, other refused", async () => {
    const at = async (r: () => Response) => (await client(r).c.chatBind!("google", "spaces/AAA", "bref_1")).kind;
    expect(await at(() => json(404, { error: "not_found" }))).toBe("not_pending");
    expect(await at(() => json(409, { error: "space_taken" }))).toBe("space_taken");
    expect(await at(() => json(429, { error: "too_many_spaces" }))).toBe("too_many_spaces");
    expect(await at(() => json(502, {}))).toBe("cloud_unreachable");
    expect(await at(() => json(409, { error: "duplicate" }))).toBe("refused");
    expect(await at(() => json(403, { error: "forbidden" }))).toBe("refused");
  });
  it("chatUnbind maps the answers: 404 unknown, 5xx unreachable, other refused", async () => {
    const at = async (r: () => Response) => (await client(r).c.chatUnbind!("google", "spaces/AAA")).kind;
    expect(await at(() => json(404, { error: "not_found" }))).toBe("unknown");
    expect(await at(() => json(503, {}))).toBe("cloud_unreachable");
    expect(await at(() => json(200, { deleted: false }))).toBe("refused");
    expect(await at(() => json(403, { error: "forbidden" }))).toBe("refused");
  });
  it("with no registration all three are refused without a call", async () => {
    const w = client(() => json(200, { ok: true, deleted: true }), false);
    expect(await w.c.chatCode!("google", "h", 1_800_000_500)).toEqual({ kind: "refused" });
    expect(await w.c.chatBind!("google", "spaces/AAA", "bref_1")).toEqual({ kind: "refused" });
    expect(await w.c.chatUnbind!("google", "spaces/AAA")).toEqual({ kind: "refused" });
    expect(w.calls).toEqual([]);
  });
});
