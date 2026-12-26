// Next 2 (a11y) [automapal-orcie-fe]: Settings → Usage by keyboard and by screen reader, in en and zh-CN. The range is one radio
// group with one tab stop (the chosen range); the arrow keys, Home and End move the choice and the focus, and wrap around. The
// loading line is a status, so a range change is announced; each table is named by its heading.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageSection } from "../../src/UsageSection";
import type { UsageReport } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const line = { inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, legacyTokens: 20, pricedTokens: 20, estTurns: 0, included: true };
const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia", turns: 1, ...line }],
  agents: [{ key: "ada", name: "Ada", turns: 1, ...line }],
  pairs: [{ person: "p_mia", agent: "ada", turns: 1, ...line }],
};

for (const loc of ["en", "zh-CN"] as const) describe(`Usage a11y in ${loc}`, () => {
  it("the range is one tab stop and the arrow keys, Home and End move the choice and the focus", async () => {
    act(() => setLocale(loc));
    const usage = vi.fn(async (r: string) => ({ ...report, range: r as UsageReport["range"] }));
    render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
    await screen.findAllByTestId("usage-people-row");
    const radio = (r: string) => screen.getByTestId(`usage-range-${r}`);
    const tabStops = () => ["today", "7d", "30d"].filter((r) => radio(r).tabIndex === 0);
    expect(tabStops()).toEqual(["today"]);
    expect(radio("7d")).toHaveAttribute("tabindex", "-1");

    radio("today").focus();
    for (const [key, want] of [["ArrowRight", "7d"], ["ArrowDown", "30d"], ["ArrowRight", "today"], ["ArrowLeft", "30d"], ["ArrowUp", "7d"], ["Home", "today"], ["End", "30d"]] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      expect(radio(want), `${key} → ${want}`).toHaveAttribute("aria-checked", "true");
      expect(document.activeElement, `${key} focus`).toBe(radio(want));
      expect(tabStops()).toEqual([want]);
    }
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith("30d"));
    // Other keys, and an arrow with a modifier, leave the choice alone.
    fireEvent.keyDown(radio("30d"), { key: "a" });
    fireEvent.keyDown(radio("30d"), { key: "ArrowLeft", altKey: true });
    expect(radio("30d")).toHaveAttribute("aria-checked", "true");
  });

  it("a range change closes an open row and announces loading; the tables are named by their headings", async () => {
    act(() => setLocale(loc));
    let resolve: (v: UsageReport) => void = () => undefined;
    const usage = vi.fn((r: string) => r === "today" ? Promise.resolve(report) : new Promise<UsageReport>((res) => { resolve = res; }));
    render(<UsageSection api={{ usage } as never} onSignedOut={() => undefined} />);
    const people = await screen.findByTestId("usage-people");
    const heading = screen.getAllByRole("heading", { level: 3 })[0]!;
    expect(screen.getByRole("table", { name: heading.textContent! })).toBe(people);
    expect(screen.getAllByRole("table")).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId("usage-people-open")[0]!);
    expect(screen.getAllByTestId("usage-people-open")[0]).toHaveAttribute("aria-expanded", "true");

    screen.getByTestId("usage-range-today").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    // #278 [automapal-orcie-frontend]: the always-mounted usage-result status sits beside the loading one now.
    expect(screen.getAllByRole("status")).toContain(screen.getByTestId("usage-loading"));
    await waitFor(() => expect(usage).toHaveBeenLastCalledWith("7d"));
    await act(async () => { resolve({ ...report, range: "7d" }); });
    await waitFor(() => expect(screen.queryByTestId("usage-loading")).toBeNull());
    expect(screen.getAllByTestId("usage-people-open")[0]).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(screen.getByTestId("usage-range-7d"));
  });
});
