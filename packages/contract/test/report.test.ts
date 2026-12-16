// Author: automapal-backend-dev-2. D124 report text rule.
import { describe, expect, it } from "vitest";
import { cleanReportText, REPORT_LIMITS } from "../src/agents.js";

describe("cleanReportText (D124)", () => {
  it("keeps plain text", () => expect(cleanReportText("Building the PR")).toBe("Building the PR"));
  it("turns line breaks and tabs into one space", () => expect(cleanReportText("a\n\nb\tc d")).toBe("a b c d"));
  it("removes other control characters (C0, DEL, C1)", () => expect(cleanReportText("a\u0000b\u001bc\u007fd\u009be")).toBe("abcde"));
  it("returns empty when nothing is left", () => expect(cleanReportText(" \u0000\n ")).toBe(""));
  it("leaves exactly 200 alone and cuts 201 to 200 with …", () => {
    expect(cleanReportText("x".repeat(200))).toBe("x".repeat(200));
    const c = cleanReportText("x".repeat(201));
    expect(Array.from(c).length).toBe(REPORT_LIMITS.textMax);
    expect(c.endsWith("…")).toBe(true);
  });
  it("counts code points, never splits a surrogate pair", () => {
    const c = cleanReportText("😀".repeat(300));
    expect(Array.from(c).length).toBe(200);
    expect(c).toBe("😀".repeat(199) + "…");
  });
});
