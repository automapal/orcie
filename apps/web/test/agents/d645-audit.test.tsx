// #645 acceptance audit, web side [automapal-orcie-fe]: the Needs card names the chosen option with the same 1-based number as the
// answer message in the chat, plus its label (PR 740). Server side: packages/server/test/tools/d645-audit.test.ts. No gaps found.
import { afterEach, describe, expect, it } from "vitest";
import { act } from "@testing-library/react";
import { setLocale } from "../../src/i18n";
import { answerWords } from "../../src/NeedsPage";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

// The issue's own request #4 and its two options.
const OPTS = ["Keep D43; vouch switch later", "Trust owner-linked agents now"];
const req = (over: Record<string, unknown> = {}) => ({
  id: 4, agentId: "ada", conversationId: "dm-ada", kind: "decision", state: "answered", urgency: "normal", title: "Vouching",
  createdAt: "2026-12-04T10:00:00Z", options: OPTS, answer: { option: 1 }, ...over,
}) as never;

describe("#645 audit: the Needs card names the option the owner chose", () => {
  it("1. the second option reads as option 2 with its label, the first as option 1", () => {
    expect(answerWords(req())).toBe(`You chose option 2: ${OPTS[1]}`);
    expect(answerWords(req({ answer: { option: 0 } }))).toBe(`You chose option 1: ${OPTS[0]}`);
  });

  it("2. the same number in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(answerWords(req())).toBe(`你选择了第 2 项：${OPTS[1]}`);
  });

  it("3. someone else's answer keeps the 1-based number", () => {
    expect(answerWords(req({ answeredByMember: "p1" }), { personName: () => "Pat" })).toBe(`Chose option 2: ${OPTS[1]}, by Pat`);
  });

  it("4. with no label for the position, it still says option 2", () => {
    expect(answerWords(req({ options: undefined }))).toBe("You chose option 2");
  });

  it("5. approvals still read approved/denied", () => {
    expect(answerWords(req({ kind: "approval", options: ["approve", "deny"], answer: { option: 0 } }))).toMatch(/approved/i);
    expect(answerWords(req({ kind: "approval", options: ["approve", "deny"], answer: { option: 1 } }))).toMatch(/denied/i);
  });
});
