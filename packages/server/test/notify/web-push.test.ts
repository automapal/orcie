// Q102 #1444 1b [automapal-orcie-be-4]: the web push channel. Checks RFC 8291 against its Appendix A vector, the VAPID token,
// the key file, the subscription store, the egress guard and what send does with each answer.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpError } from "../../src/domain/mcp-connectors.js";
import {
  badSubscription, b64u, encryptPush, fromB64u, guardedPushPost, loadVapidKeys, openSqlitePushSubscriptions, PUSH_SUBS_PER_PERSON,
  vapidAuth, webPushChannel, type PushPost,
} from "../../src/adapters/web-push.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-webpush-")); dirs.push(d); return d; };

// RFC 8291 Appendix A.
const A = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  // §5's example body (Appendix A's header then ciphertext), as the RFC prints it.
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml"
    + "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT"
    + "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** The browser's side: decrypts a body for the Appendix A user agent keys. */
function decrypt(body: Buffer, uaPrivate: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16), idlen = body[20]!, asPublic = body.subarray(21, 21 + idlen);
  const ua = createECDH("prime256v1"); ua.setPrivateKey(uaPrivate);
  const secret = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", secret, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const rec = body.subarray(21 + idlen);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(rec.subarray(rec.length - 16));
  const plain = Buffer.concat([d.update(rec.subarray(0, rec.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString();
}

describe("RFC 8291 encryption", () => {
  it("matches the Appendix A test vector byte for byte", () => {
    const out = encryptPush(Buffer.from(A.plaintext), { p256dh: fromB64u(A.uaPublic), auth: fromB64u(A.auth) }, { asPrivate: fromB64u(A.asPrivate), salt: fromB64u(A.salt) });
    expect(b64u(out)).toBe(A.body);
  });
  it("uses a fresh key and salt each time, and the user agent can still read it", () => {
    const sub = { p256dh: fromB64u(A.uaPublic), auth: fromB64u(A.auth) };
    const a = encryptPush(Buffer.from("hi"), sub), b = encryptPush(Buffer.from("hi"), sub);
    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
    expect(decrypt(a, fromB64u(A.uaPrivate), fromB64u(A.auth))).toBe("hi");
  });
  it("refuses a payload larger than one record", () => {
    expect(() => encryptPush(Buffer.alloc(4080), { p256dh: fromB64u(A.uaPublic), auth: fromB64u(A.auth) })).toThrow(/too large/);
  });
});

describe("VAPID keys and token", () => {
  it("makes the key pair once, in a 0600 file, and reads the same pair back", () => {
    const d = tmp();
    const k1 = loadVapidKeys(d), k2 = loadVapidKeys(d);
    expect(k2.publicKey).toBe(k1.publicKey);
    expect(fromB64u(k1.publicKey)).toHaveLength(65);
    expect(statSync(join(d, "web-push-vapid.json")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(d, "web-push-vapid.json"), "utf8")).d).toBeTruthy();
  });
  it("signs an ES256 token for the endpoint's origin that the public key verifies", () => {
    const keys = loadVapidKeys(tmp());
    const h = vapidAuth(keys, "https://push.example.com/send/abc?x=1", new Date(1_000_000_000_000), "mailto:owner@example.com");
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(keys.publicKey);
    expect(JSON.parse(fromB64u(m[1]!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(fromB64u(m[2]!).toString())).toEqual({ aud: "https://push.example.com", exp: 1_000_000_000 + 43_200, sub: "mailto:owner@example.com" });
    const raw = fromB64u(keys.publicKey);
    const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: "ieee-p1363" }, fromB64u(m[3]!))).toBe(true);
  });
});

describe("subscriptions", () => {
  it("checks what a browser sends", () => {
    expect(badSubscription("https://push.example.com/x", A.uaPublic, A.auth)).toBeUndefined();
    expect(badSubscription("http://push.example.com/x", A.uaPublic, A.auth)).toBe("endpoint");
    expect(badSubscription("https://u:p@push.example.com/x", A.uaPublic, A.auth)).toBe("endpoint");
    expect(badSubscription(`https://push.example.com/${"a".repeat(1100)}`, A.uaPublic, A.auth)).toBe("endpoint");
    expect(badSubscription("https://push.example.com/x", A.auth, A.auth)).toBe("keys");
    expect(badSubscription("https://push.example.com/x", A.uaPublic, A.uaPublic)).toBe("keys");
    expect(badSubscription("https://push.example.com/x", `A${A.uaPublic.slice(1)}`, A.auth)).toBe("keys");
    expect(badSubscription("https://push.example.com/x", b64u(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])), A.auth)).toBe("keys");
  });
  it("keeps the newest few per person, moves an endpoint to whoever subscribed it last, and forgets a person", () => {
    const s = openSqlitePushSubscriptions(tmp(), "w");
    const sub = (i: number) => ({ endpoint: `https://push.example.com/${i}`, p256dh: fromB64u(A.uaPublic), auth: fromB64u(A.auth) });
    for (let i = 0; i < PUSH_SUBS_PER_PERSON + 2; i++) s.put("ann", sub(i), new Date(1000 + i));
    expect(s.list("ann").map((x) => x.endpoint)).toEqual(Array.from({ length: PUSH_SUBS_PER_PERSON }, (_, i) => sub(i + 2).endpoint));
    s.put("bob", sub(5), new Date(5000));
    expect(s.count("ann")).toBe(PUSH_SUBS_PER_PERSON - 1);
    expect(s.list("bob")[0]!.p256dh).toEqual(new Uint8Array(fromB64u(A.uaPublic)));
    expect(s.drop(sub(5).endpoint, "ann")).toBe(false);
    expect(s.drop(sub(5).endpoint, "bob")).toBe(true);
    s.forget("ann");
    expect(s.count("ann")).toBe(0);
    s.close();
  });
});

describe("the channel", () => {
  const n = { title: "Alex asks", text: "Approve the deploy?", link: "/requests" };
  function setup(answer: (endpoint: string) => number | Error) {
    const d = tmp();
    const subs = openSqlitePushSubscriptions(d, "w");
    const calls: Array<{ endpoint: string; headers: Record<string, string>; body: Uint8Array }> = [];
    const post: PushPost = async (endpoint, init) => {
      calls.push({ endpoint, headers: init.headers, body: init.body });
      const a = answer(endpoint);
      if (a instanceof Error) throw a;
      return new Response(null, { status: a });
    };
    const ch = webPushChannel({ subs, keys: loadVapidKeys(d), post, now: () => new Date(1_000_000_000_000) });
    const uaPriv = fromB64u(A.uaPrivate);
    const add = (who: string, i: number) => subs.put(who, { endpoint: `https://push.example.com/${i}`, p256dh: fromB64u(A.uaPublic), auth: fromB64u(A.auth) }, new Date(i));
    return { ch, subs, calls, add, uaPriv };
  }
  it("is off by default and sends nothing to a member with no subscription", async () => {
    const t = setup(() => 201);
    expect(t.ch).toMatchObject({ id: "web-push", defaultOn: false });
    await t.ch.send({ personId: "ann" }, n);
    expect(t.calls).toEqual([]);
    t.subs.close();
  });
  it("posts the encrypted notice with VAPID and aes128gcm headers to each of the member's browsers", async () => {
    const t = setup(() => 201);
    t.add("ann", 1); t.add("ann", 2); t.add("bob", 3);
    await t.ch.send({ personId: "ann" }, n);
    expect(t.calls.map((c) => c.endpoint).sort()).toEqual(["https://push.example.com/1", "https://push.example.com/2"]);
    const c = t.calls[0]!;
    expect(c.headers).toMatchObject({ "content-encoding": "aes128gcm", ttl: "86400" });
    expect(c.headers["authorization"]).toMatch(/^vapid t=.+, k=/);
    expect(JSON.parse(decrypt(Buffer.from(c.body), t.uaPriv, fromB64u(A.auth)))).toEqual(n);
    t.subs.close();
  });
  it("drops a subscription the push service says has ended (404, 410) and does not count that as a failure", async () => {
    const t = setup((e) => (e.endsWith("/1") ? 410 : 404));
    t.add("ann", 1); t.add("ann", 2);
    await t.ch.send({ personId: "ann" }, n);
    expect(t.subs.count("ann")).toBe(0);
    t.subs.close();
  });
  it("throws when no browser took the notice, and not when one did", async () => {
    const bad = setup(() => 500);
    bad.add("ann", 1);
    await expect(bad.ch.send({ personId: "ann" }, n)).rejects.toThrow();
    expect(bad.subs.count("ann")).toBe(1);
    bad.subs.close();
    const mixed = setup((e) => (e.endsWith("/1") ? new Error("refused") : 201));
    mixed.add("ann", 1); mixed.add("ann", 2);
    await mixed.ch.send({ personId: "ann" }, n);
    mixed.subs.close();
  });
});

describe("the egress guard", () => {
  const post = (ips: string[]) => guardedPushPost(async () => ips)("https://push.example.com/x", { headers: {}, body: new Uint8Array(1), signal: AbortSignal.timeout(1000) });
  it.each([["127.0.0.1"], ["10.0.0.5"], ["169.254.169.254"], ["::1"]])("refuses an endpoint that resolves to %s", async (ip) => {
    await expect(post([ip])).rejects.toMatchObject({ code: "private_address" });
  });
  it("refuses a mixed answer and a name that does not resolve", async () => {
    await expect(post(["93.184.216.34", "127.0.0.1"])).rejects.toBeInstanceOf(McpError);
    await expect(post([])).rejects.toMatchObject({ code: "unreachable" });
  });
});
