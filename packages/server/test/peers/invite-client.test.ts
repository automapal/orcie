import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { inviteRequestMessage } from "@orcie/contract";
import { createInviteClient, refusal } from "../../src/adapters/invite-client.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
type Seen = { url: string; method: string; headers: Record<string, string>; body: string };

function setup(answer: (s: Seen) => { status: number; body?: unknown; retryAfter?: string } = () => ({ status: 200, body: { ok: true } }), id: string | null = "inst-1") {
  const seen: Seen[] = [];
  let n = 0;
  const f = (async (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer }) => {
    const s = { url, method: init.method, headers: init.headers, body: init.body ? init.body.toString() : "" };
    seen.push(s);
    const a = answer(s);
    return { status: a.status, headers: { get: (k: string) => (k === "retry-after" ? a.retryAfter ?? null : null) }, json: async () => { if (a.body === undefined) throw new Error("empty"); return a.body; } };
  }) as unknown as typeof fetch;
  const c = createInviteClient({ base: "http://127.0.0.1:9/", fetch: f, instanceId: () => id ?? undefined, sign: (m) => sign(null, Buffer.from(m), privateKey), nowS: () => 1_700_000_000, nonce: () => "n".repeat(16) + ++n });
  return { c, seen };
}
const goodSig = (s: Seen, path: string) => verify(null, Buffer.from(inviteRequestMessage({ method: s.method, path, iat: s.headers["orcie-iat"]!, nonce: s.headers["orcie-nonce"]!, body: Buffer.from(s.body) })), publicKey, Buffer.from(s.headers["orcie-instance-signature"]!, "base64url"));

describe("D98 invite mailbox client", () => {
  it("D135: sends the release and OS when given, and nothing extra when not", async () => {
    const mk = (client?: { version: string; os: string }) => {
      const seen: Seen[] = [];
      const f = (async (url: string, init: { method: string; headers: Record<string, string> }) => { seen.push({ url, method: init.method, headers: init.headers, body: "" }); return { status: 200, headers: { get: () => null }, json: async () => ({ frames: [], ended: [] }) }; }) as unknown as typeof fetch;
      return { seen, c: createInviteClient({ base: "http://127.0.0.1:9/", fetch: f, instanceId: () => "inst-1", sign: (m) => sign(null, Buffer.from(m), privateKey), nowS: () => 1_700_000_000, nonce: () => "n".repeat(16), ...(client ? { client } : {}) }) };
    };
    const a = mk({ version: "0.1.94", os: "darwin" }); await a.c.poll();
    expect(a.seen[0]!.headers["orcie-version"]).toBe("0.1.94"); expect(a.seen[0]!.headers["orcie-os"]).toBe("darwin");
    const b = mk(); await b.c.poll();
    expect(Object.keys(b.seen[0]!.headers).some((k) => k === "orcie-version" || k === "orcie-os")).toBe(false);
  });
  it("signs every request with the shared message and sends the four headers", async () => {
    const { c, seen } = setup(() => ({ status: 200, body: { frames: [], ended: [] } }));
    await c.send("beta", "invite", "inv1", { commit: "x" });
    await c.poll();
    await c.decline("inv1");
    await c.cancel("inv1");
    await c.received([1, 2]);
    expect(seen.map((s) => s.method + " " + new URL(s.url).pathname)).toEqual(["POST /api/v1/invites", "GET /api/v1/mailbox", "POST /api/v1/invites/inv1/decline", "DELETE /api/v1/invites/inv1", "POST /api/v1/mailbox/received"]);
    seen.forEach((s) => { expect(s.headers["orcie-instance-id"]).toBe("inst-1"); expect(goodSig(s, new URL(s.url).pathname)).toBe(true); });
    expect(JSON.parse(seen[0]!.body)).toEqual({ to: "beta", kind: "invite", inviteId: "inv1", payload: { commit: "x" } });
  });
  it("a changed body or path fails the signature (the signature covers both)", async () => {
    const { c, seen } = setup();
    await c.send("beta", "invite", "inv1", {});
    expect(goodSig({ ...seen[0]!, body: seen[0]!.body + " " }, "/api/v1/invites")).toBe(false);
    expect(goodSig(seen[0]!, "/api/v1/mailbox")).toBe(false);
  });
  it("uses a fresh nonce each time and goes only to the given base", async () => {
    const { c, seen } = setup(() => ({ status: 200, body: { frames: [], ended: [] } }));
    await c.poll(); await c.poll();
    expect(seen[0]!.headers["orcie-nonce"]).not.toBe(seen[1]!.headers["orcie-nonce"]);
    expect(seen.every((s) => s.url.startsWith("http://127.0.0.1:9/api/v1/"))).toBe(true);
    expect(seen[0]!.url).not.toContain("//api");
  });
  it("not linked: no_name and nothing is sent", async () => {
    const { c, seen } = setup(undefined, null);
    await expect(c.send("beta", "invite", "i", {})).rejects.toMatchObject({ code: "no_name" });
    await expect(c.poll()).rejects.toMatchObject({ code: "no_name" });
    expect(seen).toHaveLength(0);
  });
  it.each([["name_unknown", 404], ["self_invite", 400], ["already_open", 409], ["invite_blocked", 403], ["invite_ended", 409]] as const)("maps %s", async (code, status) => {
    const { c } = setup(() => ({ status, body: { error: code } }));
    await expect(c.send("beta", "invite", "i", {})).rejects.toMatchObject({ code });
  });
  it("a 429 is rate_limited for the owner only with the body daily_cap, whatever the headers; every other 429 is cloud_unreachable", async () => {
    const send = async (answer: { status: number; body?: unknown; retryAfter?: string }) => { const { c } = setup(() => answer); return c.send("beta", "invite", "i", {}).then(() => "ok", (e: { code: string }) => e.code); };
    expect(await send({ status: 429, body: { error: "daily_cap" } })).toBe("rate_limited");                            // the daily cap
    expect(await send({ status: 429, body: { error: "daily_cap" }, retryAfter: "30" })).toBe("rate_limited");          // retry-after does not decide
    expect(await send({ status: 429, body: { error: "rate_limited" }, retryAfter: "30" })).toBe("cloud_unreachable");  // the per-instance or per-address limit
    expect(await send({ status: 429, body: { error: "rate_limited" } })).toBe("cloud_unreachable");                    // the same code without the header: still busy
    expect(await send({ status: 429, body: { error: "mailbox_full" } })).toBe("cloud_unreachable");                    // a full mailbox
    expect(await send({ status: 429, body: { error: "mailbox_full" }, retryAfter: "30" })).toBe("cloud_unreachable");
    expect(await send({ status: 429 })).toBe("cloud_unreachable");                                                      // no body at all
  });
  it("a hung request ends when its signal aborts: cloud_unreachable, and the next call can go", async () => {
    const ac = new AbortController();
    let given: AbortSignal | undefined;
    const hung = ((_u: string, init: { signal: AbortSignal }) => new Promise((_, rej) => { given = init.signal; init.signal.addEventListener("abort", () => rej(new Error("aborted"))); })) as unknown as typeof fetch;
    const c = createInviteClient({ base: "http://x", fetch: hung, instanceId: () => "i", sign: () => new Uint8Array(64), nowS: () => 1, nonce: () => "n".repeat(16), signal: () => ac.signal });
    const p = c.poll(); ac.abort();
    await expect(p).rejects.toMatchObject({ code: "cloud_unreachable" });
    expect(given).toBe(ac.signal);
  });
  it("409 out_of_order and invite_exists mean the cloud already has the frame or invite: invite_ended, not a retry", async () => {
    expect(refusal(409, { error: "out_of_order" }).code).toBe("invite_ended");
    expect(refusal(409, { error: "invite_exists" }).code).toBe("invite_ended");
  });
  it("anything unknown, or a dead connection, is cloud_unreachable", async () => {
    expect(refusal(500, { error: "internal" }).code).toBe("cloud_unreachable");
    expect(refusal(401, { error: "auth" }).code).toBe("cloud_unreachable");
    expect(refusal(502, undefined).code).toBe("cloud_unreachable");
    const c = createInviteClient({ base: "http://x", fetch: (async () => { throw new Error("down"); }) as unknown as typeof fetch, instanceId: () => "i", sign: () => new Uint8Array(64), nowS: () => 1, nonce: () => "n".repeat(16) });
    await expect(c.poll()).rejects.toMatchObject({ code: "cloud_unreachable" });
  });
  it("poll drops malformed frames and keeps well-formed ones", async () => {
    const good = { id: 3, inviteId: "i", kind: "respond", from: "beta", payload: { key: "k" } };
    const { c } = setup(() => ({ status: 200, body: { frames: [good, { id: "x" }, null, { ...good, payload: null }], ended: ["a", 5] } }));
    expect(await c.poll()).toEqual({ frames: [good], ended: ["a"] });
  });
  it("received sends nothing for an empty list", async () => {
    const { c, seen } = setup();
    await c.received([]);
    expect(seen).toHaveLength(0);
  });
});
