// @vitest-environment jsdom
// #465 [automapal-orcie-fe-4]: the points PRs 1303 and 1308 left for later. On the embedded enrol page Back sits beside the
// heading, so the heading's name is only its title. After the Activity agent filter changes, a polite status says how many
// calls the list shows. The hover-only hints can now be reached without a mouse: an Activity row's full date and the Agents
// overview "Priced" formula are also in the text, for a screen reader. In en and zh-CN. Each of these fails on main.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityFeed } from "../../src/ActivityFeed";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import type { Api, ProviderModels, UsageLine, UsageReport } from "../../src/api";
import type { ActivityEntry } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { EnrollScreen } from "../../src/TwoFactor";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.restoreAllMocks(); });

const entry = (id: number, agentId = "a1"): ActivityEntry => ({ id, agentId, conversationId: "c1", tool: "web_search", summary: "x", startedAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:00:01Z", ok: true } as ActivityEntry);
const page = (from: number, n: number, agentId?: string) => Array.from({ length: n }, (_, i) => entry(from - i, agentId));
function feed(activity: Api["activity"]) {
  render(<ActivityFeed api={{ activity } as Api} agents={[{ id: "a1", name: "Scout" }, { id: "a2", name: "Ada" }]} conversationTitle={() => undefined}
    isWorking={() => false} onOpenConversation={() => {}} onSignedOut={() => {}} />);
}

const PROVIDERS: ProviderModels[] = [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet"], defaultModel: "sonnet" }];
const AGENTS: OverviewAgent[] = [{ id: "a1", name: "Ada", providerId: "claude", model: "sonnet" }];
const line: UsageLine = { key: "a1", name: "Ada", turns: 2, estTurns: 0, inputTokens: 900, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: 900, pricedTokens: 900 };
const report = (range: UsageReport["range"]): UsageReport => ({ range, people: [], agents: [line], pairs: [], pricesDate: "2026-12-01" });

describe.each(["en", "zh-CN"] as const)("deferred a11y points (%s)", (locale) => {
  it("on the embedded enrol page Back is beside the heading, not in it", () => {
    act(() => setLocale(locale));
    render(<EnrollScreen api={{ publicAddress: false } as unknown as Api} required={false} embedded onCancel={() => undefined} onDone={() => undefined} onSignedOut={() => undefined} />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent(new RegExp(`^${t("twofa.enroll.heading")}$`));
    expect(within(h1).queryByRole("button")).toBeNull();
    expect(screen.getByRole("button", { name: t("twofa.enroll.back") })).toBe(screen.getByTestId("back"));
  });

  it("after the agent filter changes a polite status says how many calls are shown", async () => {
    act(() => setLocale(locale));
    const activity = vi.fn(async (q: { agentId?: string }) => (q.agentId === "a2" ? page(50, 3, "a2") : q.agentId === "a1" ? page(900, 100) : page(1000, 7)));
    feed(activity as never);
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(7));
    const status = screen.getByTestId("activity-count");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(/^$/); // the first load says nothing: the list is what the page opened with
    fireEvent.change(screen.getByTestId("activity-agent"), { target: { value: "a2" } });
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(3));
    expect(screen.getByTestId("activity-count")).toBe(status);
    expect(status).toHaveTextContent(t("activity.count", { count: 3 }));
    fireEvent.change(screen.getByTestId("activity-agent"), { target: { value: "a1" } });
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(100));
    expect(status).toHaveTextContent(t("activity.countMore", { count: 100 }));
  });

  it("an Activity row's full date is in its text, not only in a hover title", async () => {
    act(() => setLocale(locale));
    feed(async () => page(10, 1));
    const row = await screen.findByTestId("activity-row");
    const time = row.querySelector("time")!;
    expect(within(row).getByTestId("activity-full-date")).toHaveClass("sr-only");
    expect(time.textContent).toContain(time.getAttribute("title")!);
  });

  it("the Agents overview Priced formula is in the text, not only in a hover title", async () => {
    act(() => setLocale(locale));
    const api = { usage: vi.fn(async (r: UsageReport["range"]) => report(r)), modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => []) };
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={async () => undefined} onSignedOut={() => undefined} />);
    const hints = await screen.findAllByTestId("ov-priced-hint");
    expect(hints.length).toBeGreaterThan(0);
    for (const h of hints) {
      expect(h).toHaveClass("sr-only");
      expect(h).toHaveTextContent(t("settings.usage.pricedHint"));
    }
  });
});
