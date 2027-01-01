// #1631 gap 6 [automapal-orcie-fe-3]: the external agent's live card names its state (working, waiting, stalled, offline,
// blocked, done), stays while the agent is blocked or offline and says why, and folds to "done" when the agent answers, with a
// disclosure that shows the published steps and their publicNote as plain text. In English and zh-CN.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalCards, cardState, lapsedOffCards, newestOffEvent, visibleCards, type CardAgent } from "../../src/ExternalCard";
import { applyEvent, dropOffCards, initialState, type ExternalCardView, type StreamState } from "../../src/stream-state";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.useRealTimers(); act(() => setLocale("en")); });

const claimId = "3f9c1a2b" + "0".repeat(24);
const T = Date.parse("2026-12-30T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
let id = 0;
const typing = (agentId: string, extra: Record<string, unknown>) => ({ type: "typing", id: ++id, conversationId: "c1", agentId, ...extra }) as never;
const message = (senderId: string, extra: Record<string, unknown> = {}) =>
  ({ type: "message", id: ++id, message: { id: `m${id}`, seq: id, conversationId: "c1", senderId, senderName: senderId, senderRole: "agent", text: "ok", createdAt: iso(T + 90_000), ...extra } }) as never;
const steps = [
  { step: "read the issue", status: "done", ms: 1200 },
  { step: "push", status: "failed", ms: 300, publicNote: "<b>used [token:github]</b>" },
] as const;

describe("card state (stream-state)", () => {
  it("the agent's message folds its card to done with the steps; other senders' off and done cards go, a live one stays", () => {
    let s = applyEvent(initialState(), typing("a1", { on: true, claimId, claimAt: iso(T), step: "push" }));
    s = applyEvent(s, typing("a2", { on: true, claimId, claimAt: iso(T) }));
    s = applyEvent(s, typing("a3", { on: true, claimId, claimAt: iso(T) }));
    s = applyEvent(s, typing("a3", { on: false }));
    expect(s.externalCards?.c1?.a3).toEqual({ claimId, claimAt: iso(T), off: true, offEvent: s.lastEventId });
    s = applyEvent(s, message("a1", { steps }));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId, claimAt: iso(T), done: { steps, at: iso(T + 90_000) } });
    expect(s.externalCards?.c1?.a2?.done).toBeUndefined();
    expect(s.externalCards?.c1?.a3).toBeUndefined();
    // Typing off after the reply keeps it done; the next message drops it; a new claim replaces it.
    s = applyEvent(s, typing("a1", { on: false }));
    expect(s.externalCards?.c1?.a1?.done?.steps).toHaveLength(2);
    s = applyEvent(s, typing("a1", { on: true, claimId: "ab".repeat(16), claimAt: iso(T + 100_000) }));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId: "ab".repeat(16), claimAt: iso(T + 100_000) });
    s = applyEvent(s, message("a1"));
    s = applyEvent(s, message("u1"));
    expect(s.externalCards?.c1?.a1).toBeUndefined();
  });

  it("a message from an agent with no card adds none", () => {
    const s = applyEvent(applyEvent(initialState(), typing("a1", { on: true, claimId })), message("a9"));
    expect(s.externalCards?.c1?.a9).toBeUndefined();
  });
});

describe("visibleCards", () => {
  const now = T + 10 * 60_000;
  const card: ExternalCardView = { claimId, claimAt: iso(T) };
  const off: ExternalCardView = { ...card, off: true };
  const ext = (extra: Partial<CardAgent> = {}): CardAgent => ({ id: "a1", kind: "external", ...extra });

  it("shows a live card, with no hold while the agent is seen", () => {
    expect(visibleCards({ a1: card }, [ext({ lastSeenAt: iso(now - 5_000) })], false, ["a1"], now)).toEqual({ cards: { a1: card }, holds: {} });
  });
  it("blocked: Pause all, paused, or over a limit, with or without the typing line", () => {
    expect(visibleCards({ a1: off }, [ext()], true, [], now).holds).toEqual({ a1: { kind: "blocked", why: "pause" } });
    expect(visibleCards({ a1: off }, [ext({ paused: true })], false, [], now).holds).toEqual({ a1: { kind: "blocked", why: "paused" } });
    expect(visibleCards({ a1: card }, [ext({ overLimit: "tokens" })], false, ["a1"], now).holds).toEqual({ a1: { kind: "blocked", why: "tokens" } });
    expect(visibleCards({ a1: off }, [ext({ overLimit: "actions" })], false, [], now).cards).toEqual({ a1: off });
  });
  it("offline: the line is gone and nothing heard for a minute; a live line or a fresh sighting is not offline", () => {
    expect(visibleCards({ a1: card }, [ext({ lastSeenAt: iso(now - 61_000) })], false, [], now).holds).toEqual({ a1: { kind: "offline" } });
    // An off card is never offline: the off came from the agent's own call, so it lapsed rather than went away (#8498).
    expect(visibleCards({ a1: off }, [ext({ lastSeenAt: iso(now - 61_000) })], false, [], now)).toEqual({ cards: {}, holds: {} });
    expect(visibleCards({ a1: card }, [ext()], false, [], now).holds).toEqual({ a1: { kind: "offline" } }); // the line timed out, never seen
    expect(visibleCards({ a1: card }, [ext()], false, ["a1"], now).holds).toEqual({});
    // A release or NO_REPLY: the line went off, but the agent is still connected. Nothing shows.
    expect(visibleCards({ a1: off }, [ext({ lastSeenAt: iso(now - 2_000) })], false, [], now)).toEqual({ cards: {}, holds: {} });
    // The card's own step time counts as a sighting too (the agent list can lag).
    expect(visibleCards({ a1: { ...off, stepAt: iso(now - 3_000) } }, [ext({ lastSeenAt: iso(T) })], false, [], now).cards).toEqual({});
    // Not an external agent: never offline.
    expect(visibleCards({ a1: off }, [{ id: "a1" }], false, [], now).cards).toEqual({});
  });
  it("a done card shows, held or not", () => {
    const done: ExternalCardView = { ...card, done: { steps: [], at: iso(T + 1000) } };
    expect(visibleCards({ a1: done }, [ext({ paused: true })], false, [], now)).toEqual({ cards: { a1: done }, holds: {} });
  });
  it("state order: done > blocked > offline > stalled > waiting > working", () => {
    const all: ExternalCardView = { ...card, stalled: true, waiting: { queued: 1 } };
    expect(cardState({ ...all, done: { steps: [], at: iso(T) } }, { kind: "offline" })).toBe("done");
    expect(cardState(all, { kind: "blocked", why: "paused" })).toBe("blocked");
    expect(cardState(all, { kind: "offline" })).toBe("offline");
    expect(cardState(all, undefined)).toBe("stalled");
    expect(cardState({ ...card, waiting: { queued: 0 } }, undefined)).toBe("waiting");
    expect(cardState(card, undefined)).toBe("working");
  });
});

describe("an off card lapses (#8498)", () => {
  const ext = (extra: Partial<CardAgent> = {}): CardAgent => ({ id: "a1", kind: "external", ...extra });
  const now = T + 10 * 60_000;
  // What App does on each change of the cards, the agents or Pause all: drop the off cards whose agent is not blocked.
  const lapse = (s: StreamState, agents: readonly CardAgent[], pauseAll: boolean, readFrom = s.lastEventId) => dropOffCards(s, lapsedOffCards(s.externalCards, agents, pauseAll, readFrom));
  const released = () => applyEvent(applyEvent(initialState(), typing("a1", { on: true, claimId })), typing("a1", { on: false }));

  it("NO_REPLY or a release, then Pause all later: the card does not come back as blocked", () => {
    let s = lapse(released(), [ext({ lastSeenAt: iso(now - 2_000) })], false);
    expect(s.externalCards?.c1?.a1).toBeUndefined();
    s = lapse(s, [ext()], true);
    expect(visibleCards(s.externalCards?.c1 ?? {}, [ext()], true, [], now)).toEqual({ cards: {}, holds: {} });
  });
  it("a release, then a disconnect later: the card does not come back as offline", () => {
    const s = lapse(released(), [ext({ lastSeenAt: iso(now - 2_000) })], false);
    expect(visibleCards(s.externalCards?.c1 ?? {}, [ext({ lastSeenAt: iso(now - 5 * 60_000) })], false, [], now + 5 * 60_000)).toEqual({ cards: {}, holds: {} });
  });
  it("blocked at the off: the card stays and shows blocked, then lapses once the block lifts", () => {
    let s = lapse(released(), [ext({ paused: true })], false);
    expect(visibleCards(s.externalCards?.c1 ?? {}, [ext({ paused: true })], false, [], now).holds).toEqual({ a1: { kind: "blocked", why: "paused" } });
    s = lapse(s, [ext()], false);
    expect(s.externalCards?.c1?.a1).toBeUndefined();
    s = lapse(s, [ext()], true);
    expect(visibleCards(s.externalCards?.c1 ?? {}, [ext()], true, [], now).cards).toEqual({});
  });
  it("a stale list (read before the off) does not drop the card; a fresh one that says paused shows it blocked (#8502)", () => {
    const on = applyEvent(initialState(), typing("a1", { on: true, claimId }));
    const off = applyEvent(on, typing("a1", { on: false }));
    expect(newestOffEvent(off.externalCards)).toBe(off.lastEventId);
    const stale = lapse(off, [ext()], false, on.lastEventId); // read before the off: the pause is not in it yet
    expect(stale).toBe(off);
    const fresh = lapse(stale, [ext({ paused: true })], false, off.lastEventId);
    expect(visibleCards(fresh.externalCards?.c1 ?? {}, [ext({ paused: true })], false, [], now).holds).toEqual({ a1: { kind: "blocked", why: "paused" } });
    expect(lapse(fresh, [ext()], false, off.lastEventId).externalCards?.c1?.a1).toBeUndefined();
  });
  it("a live or done card never lapses, and nothing to drop keeps the same state", () => {
    const live = applyEvent(initialState(), typing("a1", { on: true, claimId }));
    expect(lapse(live, [ext()], false)).toBe(live);
    const done = applyEvent(live, message("a1"));
    expect(lapse(done, [ext()], false)).toBe(done);
  });
});

describe("the card", () => {
  const names = { a1: "Far", a2: "Near", a3: "Away", a4: "Slow", a5: "Queue" };
  const cards: Record<string, ExternalCardView> = {
    a1: { claimId, claimAt: iso(T), done: { steps, at: iso(T + 125_000) } },
    a2: { claimId, claimAt: iso(T), step: "push" },
    a3: { claimId, claimAt: iso(T) },
    a4: { claimId, claimAt: iso(T), progressAt: iso(T), stalled: true },
    a5: { claimId, claimAt: iso(T), waiting: { queued: 2 } },
  };
  const cardOfAgent = (agent: string) => screen.getAllByTestId("room-external-card").find((li) => li.dataset.agent === agent)!;
  const cases = [
    { locale: "en", state: ["done", "blocked", "offline", "stalled", "waiting"], doneIn: "in 2 min", show: "Show steps (2)", hide: "Hide steps (2)",
      blocked: "paused by the owner", offline: "its program is not connected", step: "push · failed · 0.3 s", announce: "Away: offline. Near: blocked" },
    { locale: "zh-CN", state: ["已完成", "已阻止", "离线", "停滞", "等待中"], doneIn: "用时 2 分钟", show: "显示步骤（2）", hide: "隐藏步骤（2）",
      blocked: "已被所有者暂停", offline: "它的程序没有连接", step: "push · 失败 · 0.3 s", announce: "Away：离线. Near：已阻止" },
  ] as const;
  for (const c of cases) {
    it(`names each state, says why it is held, and folds the done steps (${c.locale})`, () => {
      vi.useFakeTimers(); vi.setSystemTime(T + 10 * 60_000);
      act(() => setLocale(c.locale));
      render(<ExternalCards cards={cards} names={names} holds={{ a2: { kind: "blocked", why: "paused" }, a3: { kind: "offline" } }} />);
      const state = (a: string) => within(cardOfAgent(a)).getByTestId("room-external-card-state").textContent;
      expect(["a1", "a2", "a3", "a4", "a5"].map(state)).toEqual(c.state);
      expect(cardOfAgent("a2").dataset.state).toBe("blocked");
      expect(within(cardOfAgent("a2")).getByTestId("room-external-card-blocked").textContent).toBe(c.blocked);
      expect(within(cardOfAgent("a2")).getByTestId("room-external-card-step").textContent).toBe("push");
      expect(within(cardOfAgent("a3")).getByTestId("room-external-card-offline").textContent).toBe(c.offline);
      expect(screen.queryAllByTestId("room-external-card-blocked")).toHaveLength(1);
      expect(screen.getByTestId("room-external-card-announce").textContent).toBe(c.announce);
      expect(screen.getByTestId("room-external-card-announce").getAttribute("role")).toBe("status");
      // Done: the time it took, and a closed disclosure.
      const done = within(cardOfAgent("a1"));
      expect(done.getByTestId("room-external-card-total").textContent).toBe(c.doneIn);
      const fold = done.getByTestId("room-external-card-fold");
      const list = done.getByTestId("room-external-card-steps");
      expect(fold.tagName).toBe("BUTTON");
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(fold.getAttribute("aria-controls")).toBe(list.id);
      expect(fold.textContent).toBe(c.show);
      expect(list.hidden).toBe(true);
      fireEvent.click(fold);
      expect(fold.getAttribute("aria-expanded")).toBe("true");
      expect(fold.textContent).toBe(c.hide);
      expect(list.hidden).toBe(false);
      const rows = within(list).getAllByRole("listitem");
      expect(rows.map((r) => r.dataset.status)).toEqual(["done", "failed"]);
      expect(rows[1]!.textContent).toContain(c.step);
      // The note is the agent's text: shown as text, never as markup.
      const note = within(list).getByTestId("room-external-card-note");
      expect(note.textContent).toBe("<b>used [token:github]</b>");
      expect(note.querySelector("b")).toBeNull();
    });
  }

  it("a done card with no steps has no fold, and done cards stop the clock", () => {
    vi.useFakeTimers(); vi.setSystemTime(T);
    render(<ExternalCards cards={{ a1: { claimId, claimAt: iso(T), done: { steps: [], at: iso(T + 5_000) } } }} names={names} />);
    expect(screen.queryByTestId("room-external-card-fold")).toBeNull();
    expect(screen.getByTestId("room-external-card-total").textContent).toBe("in 5 s");
    expect(vi.getTimerCount()).toBe(0);
    expect(screen.getByTestId("room-external-card-announce").textContent).toBe("");
  });
});
