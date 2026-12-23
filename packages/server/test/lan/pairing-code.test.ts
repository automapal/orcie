import { describe, expect, it } from "vitest";
import { PAIR_VECTOR } from "@orcie/contract";
import { checkReveal, formatPairCode, pairCode, pairCommit, pairTranscriptHash, type PairTranscript } from "../../src/domain/pairing-code.js";

const d = (s: string) => Buffer.from(s, "base64url");
const v = PAIR_VECTOR;
const base = (): PairTranscript => ({ nameA: v.nameA, nameB: v.nameB, keyA: d(v.keyA), keyB: d(v.keyB), nonceA: d(v.nonceA), nonceB: d(v.nonceB) });

describe("D98 pairing code", () => {
  it("matches the pinned vector", () => {
    expect(pairCode(base())).toBe(v.code);
    expect(pairTranscriptHash(base()).toString("base64url")).toBe(v.transcriptHash);
    expect(pairCommit(d(v.keyA), d(v.nonceA))).toBe(v.commit);
  });
  it("is six digits, zero padded, and shown as 123 456", () => {
    expect(pairCode(base())).toMatch(/^\d{6}$/);
    expect(formatPairCode("007142")).toBe("007 142");
  });
  it("a swapped key on either side gives a different code", () => {
    const other = Buffer.alloc(32, 9);
    expect(pairCode({ ...base(), keyA: other })).not.toBe(v.code);
    expect(pairCode({ ...base(), keyB: other })).not.toBe(v.code);
  });
  it("changing any name or random value gives a different code", () => {
    expect(pairCode({ ...base(), nameA: "gamma" })).not.toBe(v.code);
    expect(pairCode({ ...base(), nameB: "gamma" })).not.toBe(v.code);
    expect(pairCode({ ...base(), nonceA: Buffer.alloc(16, 7) })).not.toBe(v.code);
    expect(pairCode({ ...base(), nonceB: Buffer.alloc(16, 7) })).not.toBe(v.code);
  });
  it("the order of the two sides matters", () => {
    const t = base();
    expect(pairCode({ ...t, nameA: t.nameB, nameB: t.nameA, keyA: t.keyB, keyB: t.keyA, nonceA: t.nonceB, nonceB: t.nonceA })).not.toBe(v.code);
  });
  it("field boundaries cannot be shifted: ab|c and a|bc differ", () => {
    expect(pairCode({ ...base(), nameA: "abc", nameB: "def" })).not.toBe(pairCode({ ...base(), nameA: "abcd", nameB: "ef" }));
  });
  it("a reveal must match the commitment", () => {
    expect(checkReveal(v.commit, d(v.keyA), d(v.nonceA))).toBe(true);
    expect(checkReveal(v.commit, Buffer.alloc(32, 9), d(v.nonceA))).toBe(false);
    expect(checkReveal(v.commit, d(v.keyA), Buffer.alloc(16, 9))).toBe(false);
  });
});
