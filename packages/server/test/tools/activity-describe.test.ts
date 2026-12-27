// Owner (activity visibility): every activity line says what the call is for, and a token in the shown value is scrubbed even
// when it is not a vault entry. Author: automapal-orcie-fe-2.
import { describe, expect, it } from "vitest";
import { activitySummary, builtinSummary } from "../../src/domain/activity.js";

const GHP = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

describe("activity lines say what a call does", () => {
  it("Bash shows its description, or the program name the runner sent", () => {
    expect(builtinSummary("Bash", "Run routing tests")).toBe('Bash "Run routing tests"');
    expect(builtinSummary("Bash", "git")).toBe('Bash "git"');
    expect(builtinSummary("Bash", "")).toBe("Bash");
  });

  it("a token in a Bash description is shown scrubbed", () => {
    const s = builtinSummary("Bash", `Push with ${GHP} to origin`);
    expect(s).not.toContain(GHP);
    expect(s).toBe('Bash "Push with [token:github] to origin"');
    expect(builtinSummary("Grep", `Bearer ${"x".repeat(20)}`)).toBe('Grep "Bearer [token]"');
  });

  it("a token past the line's width is still scrubbed, never cut in two first", () => {
    const s = builtinSummary("Task", `${"word ".repeat(30)}${GHP}`);
    expect(s).not.toMatch(/ghp_/);
  });

  it("a platform tool's shown argument is scrubbed too", () => {
    const s = activitySummary("mcp__orcie__recall", { query: `deploy key ${GHP}` });
    expect(s).toBe('recall "deploy key [token:github]"');
  });

  it("files, patterns and sub-agents keep their one field", () => {
    expect(builtinSummary("Read", "/workspace/repo/src/app.ts")).toBe('Read "…/repo/src/app.ts"');
    expect(builtinSummary("Edit", "notes.md")).toBe('Edit "notes.md"');
    expect(builtinSummary("Glob", "src/**/*.ts")).toBe('Glob "src/**/*.ts"');
    expect(builtinSummary("Agent", "Review the diff")).toBe('Agent "Review the diff"');
  });
});
