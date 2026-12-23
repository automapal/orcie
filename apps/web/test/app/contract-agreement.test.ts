import { ID_PATTERN, isValidId, isValidSeq } from "@orcie/contract";
import { describe, expect, it } from "vitest";
import { isValidConversationId, parseLocation } from "../../src/routes";

// The address parser must accept exactly what the contract accepts, so the two cannot drift.
describe("client and contract agree on ids", () => {
  const samples = ["a", "Room_1-x", "a".repeat(64), "a".repeat(65), "", "..", "a b", "a/b", "a%2Fb", "中", "a\u0000b"];
  it.each(samples)("isValidConversationId matches the contract for %j", (id) => {
    expect(isValidConversationId(id)).toBe(isValidId(id));
  });
  it("uses the contract's pattern for addresses", () => {
    for (const id of samples) {
      const loc = parseLocation(`/c/${encodeURIComponent(id)}`);
      expect(loc.kind === "conversation").toBe(ID_PATTERN.test(id));
    }
  });
  it("accepts the same message numbers as the contract", () => {
    for (const seq of [0, 1, 7, 9007199254740991, 9007199254740992]) {
      expect(parseLocation(`/c/r/m/${seq}`).kind === "conversation").toBe(isValidSeq(seq));
    }
  });
});
