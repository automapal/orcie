import { describe, expect, it } from "vitest";
import { PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel } from "../src/providers.js";
import { M1_ROUTES } from "../src/routes.js";

describe("provider accounts (#474)", () => {
  it("trims labels and enforces 1..60 characters", () => {
    expect(normalizeAccountLabel("  Work  ")).toBe("Work");
    expect(normalizeAccountLabel("   ")).toBeUndefined();
    expect(normalizeAccountLabel("a".repeat(PROVIDER_ACCOUNT_LABEL_MAX))).toBeDefined();
    expect(normalizeAccountLabel("a".repeat(PROVIDER_ACCOUNT_LABEL_MAX + 1))).toBeUndefined();
  });
  it("lists the account routes as owner only", () => {
    for (const [method, pattern] of [["GET", "/api/providers/:id/accounts"], ["PATCH", "/api/providers/:id/accounts/:accountId"], ["DELETE", "/api/providers/:id/accounts/:accountId"]])
      expect(M1_ROUTES.find((r) => r.method === method && r.pattern === pattern)?.access).toBe("owner");
  });
});
