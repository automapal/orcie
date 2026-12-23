// [automapal-orcie-fe-2] #130: an old agent record with only id and name must come out of normalizeAgent with every string field a string.
import { describe, it, expect } from "vitest";
import { normalizeAgent } from "../../src/api";

describe("normalizeAgent on an old record", () => {
  it("fills model, role and name so string methods can't throw", () => {
    const a = normalizeAgent({ id: "a1" } as never) as unknown as Record<string, unknown>;
    expect(a["model"]).toBe("");
    expect(a["role"]).toBe("worker");
    expect(a["name"]).toBe("");
    expect(() => `${a["name"]}`.toLowerCase() + `${a["model"]}`.replace(/^claude-/, "")).not.toThrow();
  });
  it("keeps real values", () => {
    const a = normalizeAgent({ id: "a1", name: "Ann", model: "claude-opus-4", role: "hr" } as never) as unknown as Record<string, unknown>;
    expect([a["name"], a["model"], a["role"]]).toEqual(["Ann", "claude-opus-4", "hr"]);
  });
});
