// Next 2 (a11y) [automapal-orcie-fe]: the Agents overview by screen reader and keyboard, in en and zh-CN. The page is the h1 and
// each agent row is an h2 (jump row to row); the usage <dl> holds only dt/dd groups (axe definition-list), with the sparkline,
// a named image, beside it. The model picker is named for its agent; Cancel puts the focus back on it.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import type { ProviderModels, UsageLine, UsageReport } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const days = ["2026-12-14", "2026-12-15", "2026-12-16"].map((day, i) => ({ day, pricedTokens: i * 1000 }));
const line = (key: string, name: string, priced: number, daily?: UsageLine["daily"]): UsageLine => ({ key, name, turns: 2, estTurns: 0, inputTokens: priced, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: priced, pricedTokens: priced, ...(daily ? { daily } : {}) });
const report = (range: UsageReport["range"], agents: UsageLine[]): UsageReport => ({ range, people: [], agents, pairs: [], pricesDate: "2026-12-01" });
const PROVIDERS: ProviderModels[] = [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" }];
const AGENTS: OverviewAgent[] = [{ id: "a1", name: "Ada", providerId: "claude", model: "sonnet" }];
const TEXT = {
  en: { page: "Agents", model: "Model for Ada", spark: "Ada: priced tokens per day, last 7 days" },
  "zh-CN": { page: "智能体", model: "Ada 的模型", spark: "Ada：最近 7 天每天的计价 token" },
} as const;

function setup() {
  const api = {
    usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "7d" ? [line("a1", "Ada", 3000, days), line("gone", "Old", 50)] : [])),
    modelsByProvider: vi.fn(async () => PROVIDERS),
    agentActivity: vi.fn(async () => []),
  };
  render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={() => undefined} />);
}

for (const loc of ["en", "zh-CN"] as const) describe(`Agents overview a11y in ${loc}`, () => {
  it("the page is the h1 and each row, active or retired, is an h2 with the agent's name", async () => {
    act(() => setLocale(loc));
    setup();
    await screen.findByTestId("overview-row-a1");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(TEXT[loc].page);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Ada", "Old"]);
    expect(within(screen.getByTestId("overview-row-gone")).getByRole("heading", { level: 2 })).toHaveTextContent("Old");
  });

  it("the usage list holds only dt/dd groups; the sparkline is a named image beside it", async () => {
    act(() => setLocale(loc));
    setup();
    const dl = await screen.findByTestId("overview-usage-a1");
    for (const child of Array.from(dl.children)) {
      expect(child.tagName).toBe("DIV");
      expect(Array.from(child.children).map((c) => c.tagName)).toEqual(["DT", "DD"]);
    }
    const spark = within(screen.getByTestId("overview-row-a1")).getByRole("img", { name: TEXT[loc].spark });
    expect(dl.contains(spark)).toBe(false);
  });

  it("the model picker is named for its agent, and Cancel puts the focus back on it", async () => {
    act(() => setLocale(loc));
    setup();
    const pick = await screen.findByRole("combobox", { name: TEXT[loc].model });
    await waitFor(() => expect(pick).not.toBeDisabled());
    fireEvent.change(pick, { target: { value: "claude/opus" } });
    const confirm = screen.getByTestId("overview-confirm-a1");
    within(confirm).getAllByRole("button")[1]!.focus();
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(screen.queryByTestId("overview-confirm-a1")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("overview-model-a1")));
    expect(screen.getByTestId("overview-model-a1")).toHaveValue("claude/sonnet");
  });
});
