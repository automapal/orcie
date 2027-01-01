// byo-agents §9.7 [automapal-orcie-fe-3]: the external agent's status card. Its times count from the server's claimAt and
// stepAt (a reload shows the same times), "task" and the claim id's first 8 characters, "waiting for the session" and
// "queued (N waiting)"; the state keeps one card per agent and conversation and (#1631 gap 6, in external-card-1631) keeps it off or done when the agent stops or posts.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalCards, cardTime } from "../../src/ExternalCard";
import { applyEvent, cardOf, initialState } from "../../src/stream-state";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.useRealTimers(); act(() => setLocale("en")); });

const claimId = "3f9c1a2b" + "0".repeat(24);
const T = Date.parse("2026-12-30T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("§9.7 card state", () => {
  const typing = (extra: Record<string, unknown>) => ({ type: "typing", conversationId: "c1", agentId: "a1", ...extra }) as never;

  it("keeps the server's fields, replaces them on the next line with a claim, and marks them off on off (#1631 gap 6)", () => {
    let s = applyEvent(initialState(), typing({ on: true, claimId, claimAt: iso(T), step: "reading", stepAt: iso(T + 60_000) }));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId, claimAt: iso(T), step: "reading", stepAt: iso(T + 60_000) });
    s = applyEvent(s, typing({ on: true, claimId, claimAt: iso(T), step: "reading", stepAt: iso(T + 60_000), waiting: "session", queued: 2 }));
    expect(s.externalCards?.c1?.a1?.waiting).toEqual({ queued: 2 });
    // A plain line (no claim id) keeps the card; the next line with one clears "waiting".
    s = applyEvent(s, typing({ on: true }));
    expect(s.externalCards?.c1?.a1?.waiting).toEqual({ queued: 2 });
    s = applyEvent(s, typing({ on: true, claimId, claimAt: iso(T) }));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId, claimAt: iso(T) });
    s = applyEvent(s, typing({ on: false }));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId, claimAt: iso(T), off: true });
  });

  it("drops bad values: no card without a hex claim id, no bad times, queued at least 0", () => {
    expect(cardOf({ claimId: "<b>x</b>" })).toBeUndefined();
    expect(cardOf({})).toBeUndefined();
    expect(cardOf({ claimId, claimAt: "yesterday", stepAt: 5, step: "", waiting: "session", queued: -1 })).toEqual({ claimId, waiting: { queued: 0 } });
  });
});

describe("§9.7 card", () => {
  it("counts up from the server's times", () => {
    expect(cardTime(iso(T), T + 12_400)).toBe("12 s");
    expect(cardTime(iso(T), T + 3 * 60_000 + 59_000)).toBe("3 min");
    expect(cardTime(iso(T), T + (3 * 60 + 5) * 60_000)).toBe("3 h 5 min");
    expect(cardTime(iso(T + 5000), T)).toBe("0 s"); // a server clock ahead of this one
    expect(cardTime(undefined, T)).toBe("");
  });

  for (const zh of [false, true]) it(`shows task, total, step and its time, and ticks${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    vi.useFakeTimers({ now: T + 2 * 3600_000 + 10 * 60_000 });
    render(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { claimId, claimAt: iso(T), step: "Reading the files", stepAt: iso(T + 2 * 3600_000 + 9 * 60_000) } }} />);
    const card = screen.getByTestId("room-external-card");
    expect(card).toHaveAttribute("data-claim", claimId);
    expect(card).not.toHaveAttribute("aria-live");
    expect(screen.getByTestId("room-external-cards").tagName).toBe("UL");
    expect(screen.getByTestId("room-external-card-task")).toHaveTextContent(zh ? "任务 3f9c1a2b" : "task 3f9c1a2b");
    expect(screen.getByTestId("room-external-card-total")).toHaveTextContent(zh ? "共 2 小时 10 分钟" : "2 h 10 min in total");
    expect(screen.getByTestId("room-external-card-step")).toHaveTextContent("Reading the files");
    expect(screen.getByTestId("room-external-card-step-time")).toHaveTextContent(zh ? "已 1 分钟" : "for 1 min");
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByTestId("room-external-card-step-time")).toHaveTextContent(zh ? "已 2 分钟" : "for 2 min");
    expect(screen.queryByTestId("room-external-card-waiting")).toBeNull();
  });

  for (const zh of [false, true]) it(`says waiting for the session and the queue${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    const { rerender } = render(<ExternalCards names={{}} cards={{ a1: { claimId, waiting: { queued: 0 } } }} />);
    expect(screen.getByTestId("room-external-card-waiting")).toHaveTextContent(zh ? "正在等待会话" : "waiting for the session");
    expect(screen.queryByTestId("room-external-card-queued")).toBeNull();
    expect(screen.queryByTestId("room-external-card-total")).toBeNull();
    rerender(<ExternalCards names={{}} cards={{ a1: { claimId, waiting: { queued: 3 } } }} />);
    expect(screen.getByTestId("room-external-card-queued")).toHaveTextContent(zh ? "排队中（3 条等待）" : "queued (3 waiting)");
    rerender(<ExternalCards names={{}} cards={{}} />);
    expect(screen.queryByTestId("room-external-cards")).toBeNull();
  });
});
