// D84 step 2, the cloud side: the signed register (name, the instance's nonce, iat), the user code and the approve link's own
// token, and the id_token handed over once, only to the key that started the flow (docs/design/d84-connect.md, Headless D86).
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ID_TOKEN_TTL_S, Registry, SIGN_D84_REGISTER, SIGN_REGISTER, USER_CODE_LETTERS } from "../src/registry.js";
import { rawX, TEST_NOW } from "./helpers.js";

const inst = () => { const k = generateKeyPairSync("ed25519"); return { priv: k.privateKey, x: rawX(k.publicKey) }; };
const nonce = () => randomBytes(32).toString("base64url");
/** The register body an instance sends, signed with its key over the label and the fields. */
function body(i: { priv: KeyObject; x: string }, f: { name?: string; nonce?: string; iat?: number } = {}, signAs?: Partial<{ name: string; nonce: string; iat: number }>) {
  const b = { public_key: i.x, name: f.name ?? "alice", nonce: f.nonce ?? nonce(), iat: f.iat ?? TEST_NOW };
  const s = { ...b, ...signAs };
  const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${s.public_key}\n${s.name}\n${s.nonce}\n${s.iat}`), i.priv).toString("base64url");
  return { ...b, sig };
}
const poll = (i: { priv: KeyObject }, challenge: string) => sign(null, Buffer.from(SIGN_REGISTER + challenge), i.priv).toString("base64url");
function reg() {
  const now = { s: TEST_NOW };
  const r = new Registry({ dbPath: join(mkdtempSync(join(tmpdir(), "orcie-d84-")), "reg.db"), nowMs: () => now.s * 1000 });
  return { r, now };
}

describe("D84 signed register", () => {
  it("gives a user code of 8 letters from the safe set, an approve token, and keeps the instance's nonce", () => {
    const { r } = reg();
    const i = inst(), b = body(i);
    const s = r.startD84(b, "c1");
    if (!s.ok) throw new Error(s.code);
    expect(s.userCode).toMatch(new RegExp(`^[${USER_CODE_LETTERS}]{8}$`));
    expect(s.approveToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.approveToken).not.toBe(s.requestId);
    expect(r.takeApproveToken(s.approveToken)).toBe(s.requestId);
    expect(r.nonceOf(s.requestId)).toBe(b.nonce);
    expect(r.pending(s.requestId)?.name).toBe("alice");
  });
  it("a changed name, nonce or iat fails the signature; another key's signature too; nothing is stored", () => {
    const { r } = reg();
    const i = inst();
    expect(r.startD84(body(i, {}, { name: "mallory" }), "c")).toEqual({ ok: false, code: "bad_signature" });
    expect(r.startD84(body(i, {}, { nonce: nonce() }), "c")).toEqual({ ok: false, code: "bad_signature" });
    expect(r.startD84(body(i, {}, { iat: TEST_NOW + 1 }), "c")).toEqual({ ok: false, code: "bad_signature" });
    const other = inst();
    expect(r.startD84({ ...body(other), public_key: i.x }, "c")).toEqual({ ok: false, code: "bad_signature" });
    expect(r.startD84({ ...body(i), sig: undefined }, "c")).toEqual({ ok: false, code: "malformed" });
    expect(r.startD84(body(i, { name: "Bad Name" }), "c")).toEqual({ ok: false, code: "malformed" });
    expect(r.startD84(body(i, { nonce: "short" }), "c")).toEqual({ ok: false, code: "malformed" });
  });
  it("an iat more than 10 minutes off is stale, and a nonce is used once", () => {
    const { r } = reg();
    const i = inst();
    expect(r.startD84(body(i, { iat: TEST_NOW - 601 }), "c")).toEqual({ ok: false, code: "stale" });
    expect(r.startD84(body(i, { iat: TEST_NOW + 601 }), "c")).toEqual({ ok: false, code: "stale" });
    const b = body(i);
    expect(r.startD84(b, "c").ok).toBe(true);
    expect(r.startD84(b, "c")).toEqual({ ok: false, code: "stale" });
  });
  it("one pending request per key: a new one replaces it, and the old approve token and request are gone", () => {
    const { r } = reg();
    const i = inst();
    const a = r.startD84(body(i), "c"), b = r.startD84(body(i), "c");
    if (!a.ok || !b.ok) throw new Error();
    expect(r.takeApproveToken(a.approveToken)).toBeUndefined();
    expect(r.pending(a.requestId)).toBeUndefined();
    expect(r.takeApproveToken(b.approveToken)).toBe(b.requestId);
  });
  it("an approve token works only while its request is pending and young", () => {
    const { r, now } = reg();
    const s = r.startD84(body(inst()), "c");
    if (!s.ok) throw new Error();
    expect(r.takeApproveToken("x".repeat(43))).toBeUndefined();
    now.s += 601;
    expect(r.takeApproveToken(s.approveToken)).toBeUndefined();
  });
});

describe("D84 complete: the id_token, once, to the key that started the flow", () => {
  function approved(token = "google.id.token") {
    const t = reg();
    const i = inst();
    const s = t.r.startD84(body(i), "c");
    if (!s.ok) throw new Error();
    expect(t.r.complete(s.requestId, poll(i, s.challenge))).toEqual({ status: "waiting" });
    expect(t.r.approve(s.requestId, "google:sub-1", token).ok).toBe(true);
    return { ...t, i, s };
  }
  it("the first good poll gets instance id, name and the token; every later poll gets the same answer as unknown", () => {
    const { r, i, s } = approved();
    const first = r.complete(s.requestId, poll(i, s.challenge));
    expect(first).toMatchObject({ status: "registered", name: "alice", idToken: "google.id.token" });
    expect(r.complete(s.requestId, poll(i, s.challenge))).toEqual({ status: "unknown" });
  });
  it("a poll signed by another key gets unknown, and doesn't use up the token", () => {
    const { r, i, s } = approved();
    expect(r.complete(s.requestId, poll(inst(), s.challenge))).toEqual({ status: "unknown" });
    expect(r.complete(s.requestId, poll(i, s.challenge))).toMatchObject({ idToken: "google.id.token" });
  });
  it("a token nobody fetched within 10 minutes of approval is gone", () => {
    const { r, i, s, now } = approved();
    now.s += ID_TOKEN_TTL_S + 1;
    expect(r.complete(s.requestId, poll(i, s.challenge))).toEqual({ status: "unknown" });
  });
  it("an older Mac's unsigned request is unchanged: no token, and it may ask again", () => {
    const { r } = reg();
    const i = inst();
    const s = r.start(i.x, "c");
    if (!s.ok) throw new Error();
    const a = r.approve(s.requestId, "google:sub-1", "ignored.id.token");
    if (!a.ok) throw new Error();
    expect(r.complete(s.requestId, poll(i, s.challenge))).toEqual({ status: "registered", instanceId: a.instanceId });
    expect(r.complete(s.requestId, poll(i, s.challenge))).toEqual({ status: "registered", instanceId: a.instanceId });
    expect(r.nonceOf(s.requestId)).toBeUndefined();
  });
});

describe("D84 limits and outcomes", () => {
  it("10 signed starts per client address per hour; another address is unaffected; the next hour works again", () => {
    const { r, now } = reg();
    for (let n = 0; n < 10; n++) expect(r.startD84(body(inst()), "c1").ok).toBe(true);
    expect(r.startD84(body(inst()), "c1")).toEqual({ ok: false, code: "rate_limited" });
    expect(r.startD84(body(inst()), "c2").ok).toBe(true);
    now.s += 3601;
    expect(r.startD84(body(inst(), { iat: now.s }), "c1").ok).toBe(true);
  });
  it("a nonce stays used after its request was replaced", () => {
    const { r } = reg();
    const i = inst(), first = body(i);
    expect(r.startD84(first, "c").ok).toBe(true);
    expect(r.startD84(body(i), "c").ok).toBe(true);
    expect(r.startD84(first, "c")).toEqual({ ok: false, code: "stale" });
  });
  it("polling sooner than the interval is slow_down and doesn't count; expiry is the D84 expired", () => {
    const { r, now } = reg();
    const i = inst();
    const s = r.startD84(body(i), "c");
    if (!s.ok) throw new Error();
    const p = () => r.complete(s.requestId, poll(i, s.challenge));
    expect(p()).toEqual({ status: "waiting" });
    now.s += 4;
    expect(p()).toEqual({ status: "slow_down" });
    now.s += 1;
    expect(p()).toEqual({ status: "waiting" });
    now.s += 3;
    expect(p()).toEqual({ status: "slow_down" });
    now.s += 600;
    expect(p()).toEqual({ status: "expired", d84: true });
  });
  it("two keys asking for one name: the first approved gets it, the second ends as name_taken", () => {
    const { r } = reg();
    const a = inst(), b = inst();
    const sa = r.startD84(body(a, { name: "bob" }), "c"), sb = r.startD84(body(b, { name: "bob" }), "c");
    if (!sa.ok || !sb.ok) throw new Error();
    expect(r.approve(sa.requestId, "google:1").ok).toBe(true);
    expect(r.approve(sb.requestId, "google:2")).toEqual({ ok: false, code: "name_taken" });
    expect(r.complete(sb.requestId, poll(b, sb.challenge))).toEqual({ status: "name_taken" });
    expect(r.takeUserCode(sb.userCode)).toBeUndefined();
    // The same key asking again for its own name isn't a conflict.
    const again = r.startD84(body(a, { name: "bob" }), "c");
    if (!again.ok) throw new Error();
    expect(r.approve(again.requestId, "google:1").ok).toBe(true);
  });
  it("the user code: case, spaces and the dash ignored; works once; not after 600 s; not after deny; nothing else matches", () => {
    const { r, now } = reg();
    const s = r.startD84(body(inst()), "c");
    if (!s.ok) throw new Error();
    const typed = ` ${s.userCode.slice(0, 4).toLowerCase()}-${s.userCode.slice(4)} `;
    expect(r.takeUserCode(typed)).toBe(s.requestId);
    expect(r.takeUserCode(s.userCode)).toBeUndefined();
    const d = r.startD84(body(inst()), "c");
    if (!d.ok) throw new Error();
    r.deny(d.requestId);
    expect(r.takeUserCode(d.userCode)).toBeUndefined();
    const e = r.startD84(body(inst()), "c");
    if (!e.ok) throw new Error();
    for (const bad of ["", "AAAAAAAA", e.userCode.slice(0, 7), `${e.userCode}B`, e.userCode.replace(/./, "0")]) expect(r.takeUserCode(bad), bad).toBeUndefined();
    now.s += 601;
    expect(r.takeUserCode(e.userCode)).toBeUndefined();
  });
  it("the approve token works once", () => {
    const { r } = reg();
    const s = r.startD84(body(inst()), "c");
    if (!s.ok) throw new Error();
    expect(r.takeApproveToken(s.approveToken)).toBe(s.requestId);
    expect(r.takeApproveToken(s.approveToken)).toBeUndefined();
  });
});
