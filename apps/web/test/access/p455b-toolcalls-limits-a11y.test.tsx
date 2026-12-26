// #455 [automapal-orcie-fe-4] ToolCalls and LimitsDialog a11y, in English and 简体中文: the list of a reply's tool calls is named
// by its summary; each daily limit is named by its label only, and its range describes it (after the invalid line, when shown);
// each usage bar says how much of how much, not only a percent; the dialog is busy while Pause or Save runs.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeLimits } from "../../src/api";
import { AGENT_LIMIT_BOUNDS as B, type ActivityEntry } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { LimitsDialog } from "../../src/LimitsDialog";
import { ToolCalls } from "../../src/ToolCalls";

const call = (id: number, tool: string): ActivityEntry => ({
  id, agentId: "echo", conversationId: "dm-echo", tool, summary: `${tool} summary`, startedAt: "2026-12-24T10:00:00.000Z",
  endedAt: "2026-12-24T10:00:01.000Z", ok: true, replySeq: 4, hasDetail: false,
} as ActivityEntry);
const view = (over: Record<string, unknown> = {}) => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 1234, usedActions: 7, resetsAt: "2026-12-05T00:00:00.000Z", ...over })!;
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
const description = (el: HTMLElement) => ids(el).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const num = (n: number) => n.toLocaleString("en-US");
const dialog = (over: Partial<Parameters<typeof LimitsDialog>[0]> = {}) =>
  render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} {...over} />);

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); localStorage.clear(); });

describe.each(["en", "zh-CN"] as const)("#455 tool calls and limits a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("the list of tool calls is named by its summary", () => {
    render(<ToolCalls calls={[call(1, "recall"), call(2, "remember")]} />);
    const list = screen.getByRole("list", { hidden: true });
    const summary = screen.getByTestId("tool-calls").querySelector("summary")!;
    expect(summary.textContent).toContain(t("toolCalls.count", { count: 2 }));
    expect(list).toHaveAccessibleName(summary.textContent!);
    expect(list.getAttribute("aria-labelledby")).toBeTruthy();
  });

  it("each limit is named by its label only, and its range describes it", async () => {
    dialog();
    const tokens = await screen.findByTestId("limits-tokens"), actions = screen.getByTestId("limits-actions");
    expect(tokens).toHaveAccessibleName(t("limits.tokens"));
    expect(actions).toHaveAccessibleName(t("limits.actions"));
    expect(description(tokens)).toBe(t("limits.range", { min: num(B.tokensMin), max: num(B.tokensMax) }));
    expect(description(actions)).toBe(t("limits.range", { min: num(B.actionsMin), max: num(B.actionsMax) }));
    expect(ids(tokens)).not.toEqual(ids(actions));
    fireEvent.change(actions, { target: { value: "x" } });
    expect(actions).toHaveAccessibleName(t("limits.actions"));
    expect(document.getElementById(ids(actions)[0]!)).toBe(screen.getByTestId("limits-invalid"));
    expect(ids(actions)).toHaveLength(2);
  });

  it("each usage bar says how much of how much", async () => {
    dialog();
    const bar = await screen.findByTestId("limits-tokens-bar");
    expect(bar).toHaveAttribute("aria-valuetext", t("limits.tokensToday", { used: num(1234), max: num(5_000_000) }));
    expect(screen.getByTestId("limits-actions-bar")).toHaveAttribute("aria-valuetext", t("limits.actionsToday", { used: num(7), max: num(1000) }));
  });

  it("the dialog is busy while Pause runs, and not once it is done", async () => {
    let done!: (v: ReturnType<typeof view>) => void;
    dialog({ onPause: () => new Promise((r) => { done = r; }) });
    const pause = await screen.findByTestId("limits-pause");
    const box = screen.getByRole("dialog");
    expect(box).not.toHaveAttribute("aria-busy");
    await act(async () => { fireEvent.click(pause); });
    expect(box).toHaveAttribute("aria-busy", "true");
    await act(async () => { done(view({ paused: true })); });
    expect(box).not.toHaveAttribute("aria-busy");
  });
});
