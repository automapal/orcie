// [automapal-orcie-fe-4] #393 acceptance audit (the Agents overview): one test per criterion, on main. A criterion that is met is
// a plain `it`; a gap is an `it.fails` that says why. The server half (the activity counts) is packages/server/test/agent/d393-audit.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ProviderModels, type UsageLine, type UsageReport } from "../../src/api";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import { resourcesErrorText } from "../../src/ResourcesDialog";
import { totalTokensText, USAGE_TEXT } from "../../src/UsageSection";
import { setLocale, t } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const line = (key: string, name: string, priced: number, turns = 2, daily?: UsageLine["daily"]): UsageLine => ({ key, name, turns, estTurns: 0, inputTokens: priced, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: priced, pricedTokens: priced, ...(daily ? { daily } : {}) });
const report = (range: UsageReport["range"], agents: UsageLine[]): UsageReport => ({ range, people: [], agents, pairs: [], pricesDate: "2026-12-01" });
const PROVIDERS: ProviderModels[] = [
  { id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat", "deepseek-r"], defaultModel: "deepseek-chat" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
];
const AGENTS: OverviewAgent[] = [
  { id: "a1", name: "Ada", providerId: "deepseek", model: "deepseek-chat" },
  { id: "a2", name: "Bo", providerId: "openai", model: "gpt-5.5", paused: true },
];
const week = ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"].map((day, i) => ({ day, pricedTokens: i * 100 }));
const USAGE: Record<UsageReport["range"], UsageLine[]> = {
  today: [line("a1", "Ada", 10)],
  "7d": [line("a1", "Ada", 300, 2, week), line("a2", "Bo", 4000)],
  "30d": [line("a1", "Ada", 900), line("a2", "Bo", 5000), line("old", "Old", 70), line("zero", "Zero", 0, 0)],
};
const act7 = [{ agentId: "a1", name: "Ada", retired: false, messages: 12, turns: 4, actions: 9, tasksDone: 3, noReplyTurns: 0, replyTurns: 0, noReplyRate: null, agentOnlyRuns: 0, prsLinked: null },
  { agentId: "a2", name: "Bo", retired: false, messages: 1, turns: 1, actions: 0, tasksDone: 0, noReplyTurns: 0, replyTurns: 0, noReplyRate: null, agentOnlyRuns: 0, prsLinked: 2 }];
function setup(onSet = vi.fn(async () => undefined)) {
  const api = {
    usage: vi.fn(async (r: UsageReport["range"]) => report(r, USAGE[r])),
    modelsByProvider: vi.fn(async () => PROVIDERS),
    agentActivity: vi.fn(async () => act7),
  };
  render(<AgentsOverview api={api as never} agents={AGENTS} onSet={onSet} onSignedOut={vi.fn()} />);
  return { api, onSet };
}
async function picker(id: string) {
  const pick = await screen.findByTestId(id);
  await waitFor(() => expect(pick).not.toBeDisabled());
  return pick as HTMLSelectElement;
}
const rowKeys = () => screen.getAllByTestId(/^overview-row-/).map((el) => el.dataset.testid!.replace("overview-row-", ""));

describe("#393 acceptance audit [automapal-orcie-fe-4]", () => {
  it("1. one row per agent: active ones first by usage, then retired ones that used tokens; each says paused or running", async () => {
    setup();
    await screen.findByTestId("overview-row-a1");
    // Bo used more in 30 days than Ada, so comes first; Old (retired, 70 priced) after them; Zero (retired, nothing used) is not listed.
    expect(rowKeys()).toEqual(["a2", "a1", "old"]);
    expect(screen.getByTestId("overview-state-a1")).toHaveTextContent(t("tasks.state.running"));
    expect(screen.getByTestId("overview-state-a2")).toHaveTextContent(t("header.paused"));
    expect(screen.getByTestId("overview-state-old")).toHaveTextContent(t("overview.retired"));
    expect(screen.queryByTestId("overview-model-old")).toBeNull(); // a retired agent has no switch
  });

  it("1. the inline switch: D100 payloads (the provider only with its model), the settings' move note and error text", async () => {
    const onSet = vi.fn(async (_id: string, c: { providerId?: string }) => { if (c.providerId) throw new ApiError(409, "provider_signed_out"); });
    setup(onSet as never);
    const pick = await picker("overview-model-a1");
    fireEvent.change(pick, { target: { value: "deepseek/deepseek-r" } });
    expect(onSet).not.toHaveBeenCalled(); // asks first
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a1", { model: "deepseek-r" }));
    fireEvent.change(pick, { target: { value: "openai/gpt-5.5" } });
    expect(screen.getByTestId("overview-move-a1")).toHaveTextContent(t("res.move", { name: "Ada", to: "OpenAI" })); // the settings' own note
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    await waitFor(() => expect(onSet).toHaveBeenLastCalledWith("a1", { providerId: "openai", model: "gpt-5.5" }));
    expect(await screen.findByTestId("overview-error-a1")).toHaveTextContent(resourcesErrorText(new ApiError(409, "provider_signed_out")));
  });

  it("2. token usage for today, 7d and 30d: the total and the priced total, a per-day sparkline", async () => {
    setup();
    await screen.findByTestId("overview-row-a1");
    for (const [r, l] of [["today", USAGE.today[0]!], ["7d", USAGE["7d"][0]!], ["30d", USAGE["30d"][0]!]] as const) {
      const cell = screen.getByTestId(`overview-usage-a1-${r}`);
      expect(cell).toHaveTextContent(USAGE_TEXT.ranges[r]);
      expect(cell).toHaveTextContent(totalTokensText(l.legacyTokens, l.estTurns));
      expect(cell).toHaveTextContent(USAGE_TEXT.priced);
    }
    expect(screen.getByTestId("overview-usage-a2-today")).toHaveTextContent("—");
    const spark = screen.getByTestId("overview-row-a1").querySelector("[data-testid=overview-spark]")!;
    expect(spark.querySelectorAll("rect")).toHaveLength(7); // one bar a day
  });

  it("3. Work done shows messages, turns, actions, tasks finished and PRs (a dash without a code-host link)", async () => {
    setup();
    const a1 = await screen.findByTestId("overview-work-text-a1");
    expect([...a1.querySelectorAll(".ov-count")].map((x) => x.textContent)).toEqual(["Messages 12", "Turns 4", "Actions 9", "Tasks done 3", "PRs linked —"]);
    expect(screen.getByTestId("overview-work-text-a2")).toHaveTextContent("PRs linked 2");
  });

  // Gap: the issue asks for Work done "for the same range" as the usage (today, 7d and 30d, and the endpoint takes all three), but
  // the page asks GET /api/agents/activity for range=7d only and labels it "Last 7 days": there are no today or 30-day counts.
  // Closed by Q103 [automapal-orcie-fe-3]
  it("3. Work done follows the usage ranges: the page asks the activity endpoint for today, 7d and 30d", async () => {
    const { api } = setup();
    await screen.findByTestId("overview-work-text-a1");
    expect(api.agentActivity.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(["30d", "7d", "today"]);
  });

  it("4. zh-CN: every overview string is translated", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("overview"));
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) {
      const z = (zh as Record<string, unknown>)[k] as string | undefined;
      expect(z, k).toBeTruthy();
      expect(/[一-鿿]/.test(z!) || z === (en as Record<string, unknown>)[k], k).toBe(true);
    }
  });

  it("4. light and dark: the overview styles take their colours from the theme; below 720px (390 and 320) a row is one column", () => {
    const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
    const rules = css.match(/[^{}]*\.(ov-[\w-]+|spark)\b[^{}]*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(10);
    for (const r of rules) expect(r, r).not.toMatch(/(?:color|background|fill|border)[^;]*(#[0-9a-f]{3,8}\b|rgb\(|hsl\()/i);
    expect(css).toMatch(/@media \(max-width: 720px\) \{ \.ov-row \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
  });

  it("4. one e2e spec opens the page, switches a model and sees the usage row", () => {
    const spec = readFileSync(join(__dirname, "../../../../packages/e2e/tests/agents-overview-ui.spec.ts"), "utf8");
    expect(spec).toContain('getByTestId("open-agents").click()');
    expect(spec).toMatch(/overview-model-\$\{agent\.id\}`\)\.selectOption/);
    expect(spec).toMatch(/overview-save-\$\{agent\.id\}`\)\.click/);
    expect(spec).toMatch(/overview-usage-\$\{agent\.id\}-7d`\)\)\.toBeVisible/);
  });
});
