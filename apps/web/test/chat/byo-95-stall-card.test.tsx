// byo-agents §9.5 stall guard [automapal-orcie-fe-3]: the status card shows "no progress for N min" while the server marks the
// claim `stalled` (N = whole minutes since the event's progressAt, at least 1); a step (a line without `stalled`) or the reply
// clears it.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalCards, stalledMinutes } from "../../src/ExternalCard";
import { applyEvent, cardOf, initialState } from "../../src/stream-state";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.useRealTimers(); act(() => setLocale("en")); });

const claimId = "3f9c1a2b" + "0".repeat(24);
const T = Date.parse("2026-12-30T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const typing = (extra: Record<string, unknown>) => ({ type: "typing", conversationId: "c1", agentId: "a1", ...extra }) as never;

describe("§9.5 stalled card state", () => {
  it("keeps progressAt and stalled from the typing event, and drops bad values", () => {
    expect(cardOf({ claimId, claimAt: iso(T), progressAt: iso(T), stalled: true })).toEqual({ claimId, claimAt: iso(T), progressAt: iso(T), stalled: true });
    expect(cardOf({ claimId, progressAt: "soon", stalled: "yes" })).toEqual({ claimId });
  });

  it("a step (the next line, without stalled) clears it, and so does the reply", () => {
    let s = applyEvent(initialState(), typing({ on: true, claimId, claimAt: iso(T), progressAt: iso(T), stalled: true }));
    expect(s.externalCards?.c1?.a1?.stalled).toBe(true);
    s = applyEvent(s, typing({ on: true, claimId, claimAt: iso(T), step: "reading", stepAt: iso(T + 6 * 60_000), progressAt: iso(T + 6 * 60_000) }));
    expect(s.externalCards?.c1?.a1?.stalled).toBeUndefined();
    s = applyEvent(s, typing({ on: true, claimId, claimAt: iso(T), progressAt: iso(T), stalled: true }));
    s = applyEvent(s, { type: "message", message: { id: "m1", conversationId: "c1", senderId: "a1", senderName: "Far", senderRole: "agent", text: "done", createdAt: iso(T + 7 * 60_000) } } as never);
    expect(s.externalCards?.c1?.a1).toEqual({ claimId, claimAt: iso(T), done: { steps: [], at: iso(T + 7 * 60_000) } }); // #1631 gap 6: folds to done
  });
});

describe("§9.5 stalled card", () => {
  it("counts whole minutes since progressAt (else the claim), at least 1", () => {
    expect(stalledMinutes({ claimId, progressAt: iso(T), claimAt: iso(T - 3600_000) }, T + 6 * 60_000 + 59_000)).toBe(6);
    expect(stalledMinutes({ claimId, claimAt: iso(T) }, T + 12 * 60_000)).toBe(12);
    expect(stalledMinutes({ claimId, progressAt: iso(T) }, T)).toBe(1); // a browser clock behind the server's
    expect(stalledMinutes({ claimId }, T)).toBe(1);
  });

  for (const zh of [false, true]) it(`shows "no progress for N min" only while stalled, and ticks${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    vi.useFakeTimers({ now: T + 6 * 60_000 + 30_000 });
    const card = { claimId, claimAt: iso(T), progressAt: iso(T) };
    const { rerender } = render(<ExternalCards names={{ a1: "Far" }} cards={{ a1: card }} />);
    expect(screen.queryByTestId("room-external-card-stalled")).toBeNull();
    rerender(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { ...card, stalled: true } }} />);
    expect(screen.getByTestId("room-external-card-stalled")).toHaveTextContent(zh ? "已 6 分钟没有进展" : "no progress for 6 min");
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByTestId("room-external-card-stalled")).toHaveTextContent(zh ? "已 7 分钟没有进展" : "no progress for 7 min");
    expect(screen.getByTestId("room-external-card")).not.toHaveAttribute("aria-live");
    rerender(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { ...card, step: "reading" } }} />);
    expect(screen.queryByTestId("room-external-card-stalled")).toBeNull();
  });
});
