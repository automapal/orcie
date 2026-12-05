// D59 step 1: the one check page, server and CLI share for a pasted Claude token. Test strings use \u escapes (#78).
import { describe, expect, it } from "vitest";
import { CLAUDE_TOKEN_HINT, CLAUDE_TOKEN_MAX, isClaudeToken, normalizeClaudeToken } from "@orcie/contract";
const body = "A".repeat(60) + "_b-9";
const ok = `sk-ant-oat01-${body}`;
const check = (s) => isClaudeToken(normalizeClaudeToken(s));
describe("Claude pasted token (D59)", () => {
    it("accepts a setup-token token, with a trailing newline or line wraps from a terminal, and a later oat version", () => {
        expect(check(ok)).toBe(true);
        expect(check(`${ok}\n`)).toBe(true);
        expect(check(`  ${ok.slice(0, 30)}\r\n${ok.slice(30)}\t`)).toBe(true);
        expect(check(`sk-ant-oat02-${body}`)).toBe(true);
    });
    it("refuses an API key, a zero-width or other non-ASCII space, a short or over-long one, and anything else", () => {
        expect(check(`sk-ant-api03-${body}`)).toBe(false);
        expect(check(`sk-ant-oat01-${body.slice(0, 10)}\u200b${body.slice(10)}`)).toBe(false);
        expect(check(`sk-ant-oat01-${body.slice(0, 10)}\u00a0${body.slice(10)}`)).toBe(false);
        expect(check("sk-ant-oat01-short")).toBe(false);
        expect(check(`sk-ant-oat01-${"a".repeat(CLAUDE_TOKEN_MAX)}`)).toBe(false);
        expect(check(`Bearer ${ok}`)).toBe(false);
        expect(check("")).toBe(false);
    });
    it("only ASCII whitespace is removed", () => {
        expect(normalizeClaudeToken(" a\tb\rc\nd\fe\vf ")).toBe("abcdef");
        expect(normalizeClaudeToken("a\u00a0b\u200bc")).toBe("a\u00a0b\u200bc");
    });
    it("the hint names what is expected and holds no input", () => {
        expect(CLAUDE_TOKEN_HINT).toContain("sk-ant-oat");
    });
});
