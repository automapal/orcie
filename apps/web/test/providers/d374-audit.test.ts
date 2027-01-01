// #374 audit (Q77), the web side: the page reads the four buckets and both totals the server sends, and when an older server
// leaves a total out the page derives it with the same formulas as the contract (so budgets and the Usage page agree).
// Server side: packages/server/test/usage/d374-audit.test.ts. Author: [automapal-orcie-fe]
import { describe, expect, it } from "vitest";
import { usageLegacyTokens, usagePricedTokens } from "@orcie/contract";
import { usageReportOf } from "../../src/api";

const line = (b: Record<string, number>) => ({ key: "p_a", name: "A", turns: 1, estTurns: 0, ...b });

describe("#374 audit: web usage fields", () => {
  it("(3) keeps every bucket and both totals the server sends, on people, agents and pairs", () => {
    const all = { inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2, legacyTokens: 12, pricedTokens: 13 };
    const r = usageReportOf({ range: "today", pricesDate: "2027-01-01", people: [line(all)], agents: [{ ...line(all), key: "ada" }], pairs: [{ person: "p_a", agent: "ada", turns: 1, estTurns: 0, ...all }] }, "today");
    expect(r.people[0]).toMatchObject(all);
    expect(r.agents[0]).toMatchObject(all);
    expect(r.pairs[0]).toMatchObject(all);
  });

  it("(3) a missing total is derived with the contract's legacy and priced formulas, rounding included", () => {
    for (const b of [{ inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2 }, { inputTokens: 0, cacheWriteTokens: 1, cacheReadTokens: 15, outputTokens: 0 }]) {
      const r = usageReportOf({ range: "today", pricesDate: "2027-01-01", people: [line(b)], agents: [], pairs: [] }, "today");
      expect(r.people[0]).toMatchObject({ legacyTokens: usageLegacyTokens(b), pricedTokens: usagePricedTokens(b) });
    }
  });
});
