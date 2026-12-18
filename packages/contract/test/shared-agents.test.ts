import { describe, expect, it } from "vitest";
import { REPLY_CUT_MARKER, SHARED_AGENT_LIMITS, capReply, isDmId } from "../src/index.js";

const bytes = (s: string) => new TextEncoder().encode(s).length;
describe("C3 contract", () => {
  it("leaves a reply that fits alone", () => { expect(capReply("hello")).toBe("hello"); });
  it("cuts a long reply to the cap with the marker, inside the frame limit", () => {
    const out = capReply("a".repeat(40 * 1024));
    expect(bytes(out)).toBeLessThanOrEqual(SHARED_AGENT_LIMITS.replyMaxBytes);
    expect(out.endsWith(REPLY_CUT_MARKER)).toBe(true);
    expect(SHARED_AGENT_LIMITS.replyMaxBytes).toBeLessThan(SHARED_AGENT_LIMITS.frameMaxBytes);
  });
  it("never cuts inside a multi-byte character or a surrogate pair", () => {
    for (const ch of ["é", "€", "😀"]) {
      const out = capReply(ch.repeat(20000));
      expect(bytes(out)).toBeLessThanOrEqual(SHARED_AGENT_LIMITS.replyMaxBytes);
      expect(out).not.toContain("�");
      expect(out.slice(0, -REPLY_CUT_MARKER.length)).toBe(ch.repeat([...out.slice(0, -REPLY_CUT_MARKER.length)].length));
    }
  });
  it("accepts only UUIDs as dmId", () => {
    expect(isDmId("3f2b8c1e-5a4d-4e7b-9c1a-0d2e4f6a8b1c")).toBe(true);
    for (const bad of ["", "abc", "../x", 5, null, "3f2b8c1e-5a4d-4e7b-9c1a-0d2e4f6a8b1c "]) expect(isDmId(bad)).toBe(false);
  });
});
