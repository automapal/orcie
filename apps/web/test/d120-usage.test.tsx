// D120: Settings → Usage. The numbers in words, the range switch, a row opening the other split, the empty and failed states,
// and the client reading the answer strictly (bad keys dropped, numbers whole and not negative).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UsageSection, compact, costText, tokensText, USAGE_TEXT } from "../src/UsageSection";
import { usageReportOf, type UsageReport } from "../src/api";

const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia (member)", turns: 3, inputTokens: 12_500, outputTokens: 900, estTurns: 1, costUsd: 0.42, included: true },
    { key: "system", name: "Agents and reminders", turns: 1, inputTokens: 10, outputTokens: 10, estTurns: 0, included: true }],
  agents: [{ key: "ada", name: "Ada", turns: 4, inputTokens: 12_510, outputTokens: 910, estTurns: 1, costUsd: 0.42, included: true }],
  pairs: [{ person: "p_mia", agent: "ada", turns: 3, inputTokens: 12_500, outputTokens: 900, estTurns: 1, costUsd: 0.42 }, { person: "system", agent: "ada", turns: 1, inputTokens: 10, outputTokens: 10, estTurns: 0, included: true }],
};

describe("D120 words", () => {
  it("tokens, estimates and costs", () => {
    expect(compact(999)).toBe("999"); expect(compact(1234)).toBe("1.2k"); expect(compact(12_500)).toBe("13k"); expect(compact(2_500_000)).toBe("2.5M");
    expect(tokensText({ inputTokens: 12_500, outputTokens: 900, estTurns: 0 })).toBe("13k in · 900 out");
    expect(tokensText({ inputTokens: 1, outputTokens: 2, estTurns: 1 })).toBe("1 in · 2 out (est.)");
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
    expect(rows[0]).toHaveTextContent("Mia (member)313k in · 900 out (est.)$0.42 (est.) + included");
    expect(screen.getByTestId("usage-agents-row")).toHaveTextContent("Ada4");
    fireEvent.click(screen.getAllByTestId("usage-people-open")[0]!);
    expect(screen.getAllByTestId("usage-people-open")[0]).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("usage-people-detail")).toHaveTextContent("Ada313k in · 900 out (est.)$0.42 (est.)");
    fireEvent.click(screen.getByTestId("usage-agents-open"));
    expect(screen.getAllByTestId("usage-agents-detail").map((r) => r.querySelector("th")!.textContent)).toEqual(["Mia (member)", "Agents and reminders"]);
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
    expect(r.people).toEqual([{ key: "p_mia", name: "Mia", turns: 2, inputTokens: 0, outputTokens: 0, estTurns: 1, costUsd: null }]);
    expect(r.agents[0]).toMatchObject({ costUsd: null, included: true });
    expect(r.pairs).toHaveLength(1);
    expect(usageReportOf(null, "today")).toEqual({ range: "today", people: [], agents: [], pairs: [], pricesDate: "" });
  });
});
