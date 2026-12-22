// #576 autonomous mode: the contract's limits, name rule, level gate and owner routes.
import { describe, expect, it } from "vitest";
import { M1_ROUTES, PROFILE_LIMITS, RUNBOOK_LIMITS, SELF_EDIT_FIELDS, SELF_EDIT_FIELD_MAX, SELF_EDIT_LIMITS, isRunbookName, isSelfEditField, mayWriteSelf, runbookBytes, AUTONOMY_LEVELS } from "../src/index.js";

describe("#576 self-edit contract", () => {
  it("an agent may edit only instructions and skills, with the profile's own limits", () => {
    expect([...SELF_EDIT_FIELDS]).toEqual(["instructions", "skills"]);
    for (const f of ["role", "description", "team", "startingMemory", "autonomy", "budget", "resources", "tools", "secrets", "provider", "providerId", "", 3, null]) expect(isSelfEditField(f)).toBe(false);
    expect(isSelfEditField("instructions") && isSelfEditField("skills")).toBe(true);
    expect(SELF_EDIT_FIELD_MAX).toEqual({ instructions: PROFILE_LIMITS.instructions, skills: PROFILE_LIMITS.skills });
  });
  it("runbook names are [a-z0-9-]{1,40}; limits are 20 runbooks of 8 KB; 10 self-edits a day", () => {
    expect(RUNBOOK_LIMITS).toEqual({ perAgent: 20, bytes: 8192, nameMax: 40 });
    expect(SELF_EDIT_LIMITS.selfEditsPerDay).toBe(10);
    for (const ok of ["a", "release-notes", "0", "a".repeat(40)]) expect(isRunbookName(ok)).toBe(true);
    for (const bad of ["", "A", "a_b", "a b", "a/b", "../x", "a.md", "a".repeat(41), "é", "a\n", 5, null]) expect(isRunbookName(bad)).toBe(false);
  });
  it("the size is in UTF-8 bytes, not characters", () => {
    expect(runbookBytes("abc")).toBe(3);
    expect(runbookBytes("é")).toBe(2);
    expect(runbookBytes("日本")).toBe(6);
  });
  it("only autonomous may write; every level is a valid autonomy level", () => {
    expect(AUTONOMY_LEVELS.map(mayWriteSelf)).toEqual([false, false, true]);
  });
  it("every route is owner-only and the table has no duplicate", () => {
    const mine = M1_ROUTES.filter((r) => /\/(profile\/(history|revert)|runbooks|proposals)/.test(r.pattern));
    expect(mine.map((r) => `${r.method} ${r.pattern}`).sort()).toEqual([
      "DELETE /api/agents/:id/runbooks/:name", "GET /api/agents/:id/profile/history", "GET /api/agents/:id/proposals",
      "GET /api/agents/:id/runbooks", "GET /api/agents/:id/runbooks/:name", "POST /api/agents/:id/profile/revert",
      "POST /api/agents/:id/proposals/:pid/approve", "POST /api/agents/:id/proposals/:pid/reject", "PUT /api/agents/:id/runbooks/:name",
    ]);
    expect(mine.every((r) => r.access === "owner")).toBe(true);
    const keys = M1_ROUTES.map((r) => `${r.method} ${r.pattern}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
