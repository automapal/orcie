// D120: Settings → Usage. The numbers in words, the range switch, a row opening the other split, the empty and failed states,
// and the client reading the answer strictly (bad keys dropped, numbers whole and not negative).
// #375: both token totals (Legacy-style and Priced) in the tables, the four buckets in an open detail row, the formula note
// (with the column headers described by it), and the old-server fallback when the four buckets are absent.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UsageSection, compact, costText, rangeKeyTarget, totalTokensText, USAGE_TEXT } from "../../src/UsageSection";
import { usageReportOf, type UsageReport } from "../../src/api";

const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [
    { key: "p_mia", name: "Mia (member)", turns: 3, inputTokens: 10_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 900, legacyTokens: 12_900, pricedTokens: 13_800, estTurns: 1, costUsd: 0.42, included: true },
    { key: "system", name: "Agents and reminders", turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, included: true },
  ],
  agents: [{ key: "ada", name: "Ada", turns: 4, inputTokens: 10_010, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 910, legacyTokens: 12_920, pricedTokens: 13_820, estTurns: 1, costUsd: 0.42, included: true }],
  pairs: [
    { person: "p_mia", agent: "ada", turns: 3, inputTokens: 10_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 900, legacyTokens: 12_900, pricedTokens: 13_800, estTurns: 1, costUsd: 0.42 },
    { person: "system", agent: "ada", turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, included: true },
  ],
};

describe("D120 words", () => {
  it("tokens, estimates and costs", () => {
    expect(compact(999)).toBe("999"); expect(compact(1234)).toBe("1.2k"); expect(compact(12_500)).toBe("13k"); expect(compact(2_500_000)).toBe("2.5M");
    expect(totalTokensText(12_500, 0)).toBe("13k");
    expect(totalTokensText(1, 1)).toBe("1 (est.)");
    expect(costText({ included: true })).toBe("included");
    expect(costText({ costUsd: 1.234 })).toBe("$1.23");
    expect(costText({ costUsd: 0.001 })).toBe("under $0.01");
    expect(costText({ costUsd: null })).toBe("no price");
    expect(costText({ costUsd: 0.42, included: true })).toBe("$0.42 + included");
    expect(costText({})).toBe("—");
    expect(costText({ costUsd: 1.5, estTurns: 2 })).toBe("$1.50 (est.)");
    expect(costText({ included: true, estTurns: 2 })).toBe("included");
  });
});

describe("D120 section", () => {
  it("shows both tables, opens a person's agents, and loads another range", async () => {
    const usage = vi.fn(async (r: string) => ({ ...report, range: r as UsageReport["range"] }));
    render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-since")).toHaveTextContent("Counted per person since 2026-12-14.");
    expect(usage).toHaveBeenCalledWith("today");
    expect(screen.getByTestId("usage-range-today")).toHaveAttribute("aria-checked", "true");
    const rows = screen.getAllByTestId("usage-people-row");
    expect(rows[0]).toHaveTextContent("Mia (member)313k (est.)14k (est.)$0.42 (est.) + included");
    expect(screen.getByTestId("usage-agents-row")).toHaveTextContent("Ada4");
    // #375: the formula note explains both totals in one line, and both token headers are described by it.
    expect(screen.getByTestId("usage-formulas")).toHaveTextContent(USAGE_TEXT.formula);
    for (const label of [USAGE_TEXT.legacy, USAGE_TEXT.priced]) {
      const th = screen.getAllByRole("columnheader", { name: label })[0]!;
      expect(th).toHaveAttribute("aria-describedby", "usage-formulas");
      expect(th).toHaveAttribute("title");
    }
    fireEvent.click(screen.getAllByTestId("usage-people-open")[0]!);
    expect(screen.getAllByTestId("usage-people-open")[0]).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("usage-people-detail")).toHaveTextContent("Ada313k (est.)14k (est.)$0.42 (est.)");
    // #375: the open detail row shows the four buckets for that pair.
    const buckets = screen.getByTestId("usage-people-buckets");
    expect(buckets).toHaveTextContent("Uncached input10kCache write2kCache read4kOutput900");
    expect(buckets.querySelector("dl")).toHaveAttribute("aria-label", USAGE_TEXT.buckets("Ada"));
    expect(within(buckets).getAllByRole("term").map((d) => d.textContent)).toEqual(["Uncached input", "Cache write", "Cache read", "Output"]);
    expect(within(buckets).getAllByRole("definition").map((d) => d.textContent)).toEqual(["10k", "2k", "4k", "900"]);
    fireEvent.click(screen.getByTestId("usage-agents-open"));
    expect(screen.getAllByTestId("usage-agents-detail").map((r) => r.querySelector("th")!.textContent)).toEqual(["Mia (member)", "Agents and reminders"]);
    expect(screen.getAllByTestId("usage-agents-buckets")).toHaveLength(2);
    expect(screen.getAllByTestId("usage-agents-buckets")[1]).toHaveTextContent("Uncached input10Cache write0Cache read0Output10");
    fireEvent.click(screen.getByTestId("usage-range-30d"));
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith("30d"));
    expect(screen.getByTestId("usage-note")).toHaveTextContent("providers' published prices on 2026-12-14");
  });
  it("empty, failed and signed out", async () => {
    render(<UsageSection api={{ usage: async () => ({ ...report, since: undefined, people: [], agents: [], pairs: [] }) } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-empty")).toHaveTextContent(USAGE_TEXT.empty);
    expect(screen.queryByTestId("usage-since")).toBeNull();
  });
  it("a failed load says so", async () => {
    render(<UsageSection api={{ usage: async () => { throw new Error("x"); } } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-error")).toHaveTextContent(USAGE_TEXT.failed);
  });
});

describe("D120 api reading", () => {
  it("drops bad keys and rows, clamps numbers, keeps null cost, ignores a bad since", () => {
    const r = usageReportOf({ since: "yesterday", pricesDate: "2026-12-14",
      people: [{ key: "p_mia", name: "Mia", turns: 2.7, inputTokens: -5, outputTokens: "x", estTurns: 1, costUsd: null }, { key: "<script>", name: "x" }, "junk"],
      agents: [{ key: "ada", name: "Ada", turns: 1, inputTokens: 1, outputTokens: 1, estTurns: 0, costUsd: -1, included: true }],
      pairs: [{ person: "p_mia", agent: "ada", turns: 1 }, { person: "bad\nkey", agent: "ada" }] }, "7d");
    expect(r.since).toBeUndefined();
    expect(r.people).toEqual([{ key: "p_mia", name: "Mia", turns: 2, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: 0, pricedTokens: 0, estTurns: 1, costUsd: null }]);
    expect(r.agents[0]).toMatchObject({ costUsd: null, included: true });
    expect(r.pairs).toHaveLength(1);
    expect(usageReportOf(null, "today")).toEqual({ range: "today", people: [], agents: [], pairs: [], pricesDate: "" });
  });
  it("#375 keeps the four buckets and both totals, derives them on an old server, and drops bad bucket values", () => {
    const r = usageReportOf({ people: [
      { key: "p_new", name: "New", turns: 2, inputTokens: 1000, cacheWriteTokens: 200, cacheReadTokens: 3000, outputTokens: 100, legacyTokens: 1300, pricedTokens: 1650, estTurns: 1 },
      { key: "p_derived", name: "Derived", turns: 1, inputTokens: 1000, cacheWriteTokens: 200, cacheReadTokens: 3000, outputTokens: 100, estTurns: 0 },
      { key: "p_old", name: "Old server", turns: 1, inputTokens: 500, outputTokens: 50, estTurns: 0 },
      { key: "p_bad", name: "Bad buckets", turns: 1, inputTokens: 40, cacheWriteTokens: "x", cacheReadTokens: -1, outputTokens: 2, legacyTokens: -5, pricedTokens: "x", estTurns: 0 },
    ] }, "today");
    expect(r.people[0]).toMatchObject({ inputTokens: 1000, cacheWriteTokens: 200, cacheReadTokens: 3000, outputTokens: 100, legacyTokens: 1300, pricedTokens: 1650 });
    // The server's two totals are used when sent; without them the page derives both from the buckets.
    expect(r.people[1]).toMatchObject({ legacyTokens: 1300, pricedTokens: 1650 });
    // An old server has no cache buckets: both totals fall back to input + output.
    expect(r.people[2]).toMatchObject({ inputTokens: 500, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 50, legacyTokens: 550, pricedTokens: 550 });
    expect(r.people[3]).toMatchObject({ inputTokens: 40, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 2, legacyTokens: 42, pricedTokens: 42 });
  });
});

describe("#474 default account label", () => {
  it("is translated in zh-CN, not hardcoded English", async () => {
    const { setLocale } = await import("../../src/i18n");
    const { act } = await import("@testing-library/react");
    act(() => setLocale("zh-CN"));
    try {
      const withAcct: UsageReport = { ...report, agents: [{ ...report.agents[0]!, providerAccountId: "default", ranProviderId: "claude" } as never] };
      const api = { usage: async () => withAcct, providerAccounts: async () => { throw new Error("no"); } };
      render(<UsageSection api={api as never} onSignedOut={() => undefined} />);
      const row = await screen.findByTestId("usage-agents-row");
      await waitFor(() => expect(row).toHaveTextContent("默认"));
      expect(row).not.toHaveTextContent("Default");
    } finally { act(() => setLocale("en")); }
  });
});

// #190 (QA-2 walk) [automapal-orcie-frontend]: the range radio group is one Tab stop and moves with the arrow keys, Home and End,
// choosing as it moves; the loading line is a status so a screen reader hears it.
describe("#190 range keys", () => {
  it("rangeKeyTarget wraps and knows Home/End", () => {
    expect(rangeKeyTarget("today", "ArrowRight")).toBe("7d");
    expect(rangeKeyTarget("30d", "ArrowDown")).toBe("today");
    expect(rangeKeyTarget("today", "ArrowLeft")).toBe("30d");
    expect(rangeKeyTarget("7d", "ArrowUp")).toBe("today");
    expect(rangeKeyTarget("7d", "End")).toBe("30d");
    expect(rangeKeyTarget("7d", "Home")).toBe("today");
    expect(rangeKeyTarget("today", "Home")).toBeUndefined();
    expect(rangeKeyTarget("today", "Tab")).toBeUndefined();
  });
  it("one Tab stop, arrows choose and move focus, loading is a status", async () => {
    const usage = vi.fn(async (r: string) => ({ ...report, range: r as UsageReport["range"] }));
    render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("usage-loading")).toHaveAttribute("role", "status");
    await screen.findByTestId("usage-since");
    const tabIndexes = () => ["today", "7d", "30d"].map((r) => screen.getByTestId(`usage-range-${r}`).tabIndex);
    expect(tabIndexes()).toEqual([0, -1, -1]);
    screen.getByTestId("usage-range-today").focus();
    fireEvent.keyDown(screen.getByTestId("usage-range-today"), { key: "ArrowRight" });
    expect(screen.getByTestId("usage-range-7d")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("usage-range-7d")).toHaveFocus();
    expect(tabIndexes()).toEqual([-1, 0, -1]);
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith("7d"));
    fireEvent.keyDown(screen.getByTestId("usage-range-7d"), { key: "End" });
    expect(screen.getByTestId("usage-range-30d")).toHaveFocus();
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith("30d"));
  });
});
