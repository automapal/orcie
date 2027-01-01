// #211 Q47 [automapal-orcie-be-4]: the vault check compares in time that depends on lengths only (holdsAnySecret), and it gives
// the same answer as the String.includes check it replaced. The route-level checks (a manager's answer is not checked against the
// vault, the owner's still is) are in d211-audit.test.ts criteria 4 and 6b.
import { describe, expect, it } from "vitest";
import { holdsAnySecret } from "../../src/domain/scrub-tokens.js";

/** A string that counts its charCodeAt reads, so the test can see how much work a check did. */
function counted(s: string) {
  const box = { reads: 0 };
  const C = class extends String { override charCodeAt(i: number) { box.reads++; return super.charCodeAt(i); } };
  return { text: new C(s) as unknown as string, box };
}

describe("#211 holdsAnySecret", () => {
  const SAVED = "Correct-Horse-42";
  it("finds a saved password whole, anywhere in the text, and nothing less", () => {
    for (const t of [SAVED, `pw ${SAVED}`, `${SAVED} is it`, `a ${SAVED} b`, `x${SAVED}${SAVED}`]) expect(holdsAnySecret(t, [SAVED]), t).toBe(true);
    for (const t of ["", "Correct-Horse is a phrase", "correct-horse-42", "Correct-Horse-4 2", "Correct-Horse-4", "orrect-Horse-42"]) expect(holdsAnySecret(t, [SAVED]), t).toBe(false);
    expect(holdsAnySecret(`the second: ${"hunter2-hunter2"}`, [SAVED, "hunter2-hunter2"])).toBe(true);
    expect(holdsAnySecret("anything", [])).toBe(false);
    expect(holdsAnySecret("anything", [""])).toBe(false); // an empty secret is not in every text
    expect(holdsAnySecret("short", ["longer than the text"])).toBe(false);
    expect(holdsAnySecret("пароль: Ключ-Вода-42 ок", ["Ключ-Вода-42"])).toBe(true); // UTF-16 code units, as includes
  });

  it("agrees with String.includes on every substring of a text", () => {
    const text = "ab-Correct-Horse-42-zz";
    for (let i = 0; i < text.length; i++) for (let j = i + 1; j <= text.length; j++) {
      const s = text.slice(i, j);
      expect(holdsAnySecret(text, [s]), s).toBe(true);
      expect(holdsAnySecret(text, [`${s}?`]), `${s}?`).toBe(text.includes(`${s}?`));
    }
  });

  it("does the same work for a hit, a near miss and a miss: every secret at every offset, no early exit", () => {
    const secrets = [SAVED, "hunter2-hunter2", "Wrong-Horse-43!!"];
    const reads = (t: string) => { const c = counted(t); holdsAnySecret(c.text, secrets); return c.box.reads; };
    const len = 40, want = secrets.reduce((n, s) => n + (len - s.length + 1) * s.length, 0);
    const hitFirst = `${SAVED}${"x".repeat(len - SAVED.length)}`;
    const nearMiss = `${SAVED.slice(0, -1)}!${"x".repeat(len - SAVED.length)}`;
    const miss = "x".repeat(len);
    expect([reads(hitFirst), reads(nearMiss), reads(miss)]).toEqual([want, want, want]);
  });
});
