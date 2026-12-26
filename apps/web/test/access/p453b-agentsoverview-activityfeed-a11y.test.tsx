// @vitest-environment jsdom
// #453 [automapal-orcie-fe-4]: AgentsOverview and ActivityFeed by screen reader, the gaps left by overview-a11y,
// fe3-local-model-agents-a11y, p558-local-a11y and a11y-216-mirror-activity. On the Activity page the empty and loading
// statuses are in the page before their words come, Load older says "Loading…" in a status and the list is busy meanwhile, a
// failed Load older is described by why, and a conversation link says it opens that conversation. On the Agents overview a failed
// model change describes the picker focus comes back to, and the Work column says "Loading…" instead of "…". In en and zh-CN.
// Each of these fails on main.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityFeed } from "../../src/ActivityFeed";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import type { Api, ProviderModels, UsageReport } from "../../src/api";
import type { ActivityEntry } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.restoreAllMocks(); });

const entry = (id: number): ActivityEntry => ({ id, agentId: "a1", conversationId: "c1", tool: "web_search", summary: "x", startedAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:00:01Z", ok: true } as ActivityEntry);
const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => entry(from - i));
function feed(activity: Api["activity"], title?: string) {
  render(<ActivityFeed api={{ activity } as Api} agents={[{ id: "a1", name: "Scout" }]} conversationTitle={() => title}
    isWorking={() => false} onOpenConversation={() => {}} onSignedOut={() => {}} />);
}

const PROVIDERS: ProviderModels[] = [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" }];
const AGENTS: OverviewAgent[] = [{ id: "a1", name: "Ada", providerId: "claude", model: "sonnet" }];
const report = (range: UsageReport["range"]): UsageReport => ({ range, people: [], agents: [], pairs: [], pricesDate: "2026-12-01" });
function overview(onSet: () => Promise<unknown>, agentActivity: () => Promise<unknown> = async () => []) {
  const api = { usage: vi.fn(async (r: UsageReport["range"]) => report(r)), modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(agentActivity) };
  render(<AgentsOverview api={api as never} agents={AGENTS} onSet={onSet} onSignedOut={() => undefined} />);
}

describe.each(["en", "zh-CN"] as const)("Activity page a11y (%s)", (locale) => {
  it("the empty and loading statuses are in the page before their words come, and stay after", async () => {
    act(() => setLocale(locale));
    let done!: (v: ActivityEntry[]) => void;
    feed(() => new Promise((r) => { done = r; }));
    const empty = screen.getByTestId("activity-empty");
    expect(empty).toHaveAttribute("role", "status");
    expect(empty).toHaveTextContent(/^$/);
    expect(screen.getByTestId("activity-loading")).toHaveTextContent(t("common.loading"));
    await act(async () => done([]));
    expect(screen.getByTestId("activity-empty")).toBe(empty);
    expect(empty).toHaveTextContent(t("activity.empty"));
    expect(screen.getByTestId("activity-loading")).toHaveTextContent(/^$/);
  });

  it("Load older says Loading… in a status and the list is busy; a failed one is described by why", async () => {
    act(() => setLocale(locale));
    let fail!: (e: Error) => void;
    const activity = vi.fn().mockResolvedValueOnce(page(1000, 100)).mockReturnValueOnce(new Promise((_, no) => { fail = no; }));
    feed(activity);
    await waitFor(() => expect(screen.getAllByTestId("activity-row")).toHaveLength(100));
    const list = screen.getByTestId("activity-list");
    expect(list).not.toHaveAttribute("aria-busy");
    fireEvent.click(screen.getByTestId("activity-more"));
    expect(list).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("activity-loading")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("activity-loading")).toHaveTextContent(t("common.loading"));
    await act(async () => fail(new Error("x")));
    expect(list).not.toHaveAttribute("aria-busy");
    expect(screen.getByTestId("activity-more")).toHaveAccessibleDescription(t("activity.loadError"));
  });

  it("a conversation link says it opens that conversation", async () => {
    act(() => setLocale(locale));
    feed(async () => [entry(1)], "Planning");
    const link = await screen.findByTestId("activity-conversation");
    expect(link).toHaveAccessibleName(t("activity.openConversation", { title: "Planning" }));
    expect(link).toHaveTextContent(/^Planning$/);
  });
});

describe.each(["en", "zh-CN"] as const)("Agents overview a11y gaps (%s)", (locale) => {
  it("after a failed model change the picker, where focus comes back, is described by why", async () => {
    act(() => setLocale(locale));
    overview(async () => { throw new Error("nope"); });
    const pick = await screen.findByRole("combobox", { name: t("overview.modelFor", { name: "Ada" }) });
    await waitFor(() => expect(pick).not.toBeDisabled());
    expect(pick).not.toHaveAttribute("aria-describedby");
    fireEvent.change(pick, { target: { value: "claude/opus" } });
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    const error = await screen.findByTestId("overview-error-a1");
    await waitFor(() => expect(document.activeElement).toBe(pick));
    expect(pick).toHaveAccessibleDescription(error.textContent!);
  });

  it("the Work column says Loading… while the counts load, not just \"…\"", async () => {
    act(() => setLocale(locale));
    overview(async () => undefined, () => new Promise(() => {}));
    const work = await screen.findByTestId("overview-work-a1");
    const loading = within(work).getByTestId("overview-work-loading-a1");
    expect(loading).toHaveTextContent(t("common.loading"));
    expect(within(loading).getByText("…")).toHaveAttribute("aria-hidden", "true");
  });
});
