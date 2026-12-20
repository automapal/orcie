// #374: the usage token buckets and their two derived totals (legacy-style and priced).
import { describe, expect, it } from "vitest";
import { usageCacheTokens, usageCost, usageLegacyTokens, usagePricedInputTokens, usagePricedTokens, withUsageTotals } from "../src/usage.js";

describe("#374 usage totals", () => {
  it("legacy = input + output + cacheWrite; priced = input + output + 1.25*cacheWrite + 0.1*cacheRead (integers)", () => {
    const b = { inputTokens: 1_000_000, cacheWriteTokens: 400_000, cacheReadTokens: 2_000_000, outputTokens: 100_000 };
    expect(usageLegacyTokens(b)).toBe(1_500_000);
    expect(usageCacheTokens(b)).toBe(700_000);
    expect(usagePricedInputTokens(b)).toBe(1_700_000);
    expect(usagePricedTokens(b)).toBe(1_800_000);
    expect(Number.isInteger(usagePricedTokens(b))).toBe(true);
    expect(withUsageTotals(b)).toEqual({ ...b, legacyTokens: 1_500_000, pricedTokens: 1_800_000 });
  });
  it("rounds fractional cache weights to a whole token and counts no cache reads in legacy", () => {
    expect(usageLegacyTokens({ inputTokens: 3, cacheWriteTokens: 2, outputTokens: 4 })).toBe(9);
    expect(usagePricedTokens({ inputTokens: 3, cacheWriteTokens: 1, cacheReadTokens: 5, outputTokens: 4 })).toBe(9); // 7 + round(1.25 + 0.5)
    expect(usagePricedTokens({ inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 100, outputTokens: 0 })).toBe(20); // 10 + 10
    expect(usagePricedTokens({ inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 })).toBe(0);
  });
  it("pricing still takes the weighted input and raw output", () => {
    const b = { inputTokens: 1_000_000, cacheWriteTokens: 400_000, cacheReadTokens: 2_000_000, outputTokens: 100_000 };
    expect(usageCost("openrouter", "anthropic/claude-sonnet-4.5", usagePricedInputTokens(b), b.outputTokens)).toBeCloseTo(6.6, 6);
  });
});
