import { describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ActivityRow } from "../../src/ActivityRow";
import { ToolCalls } from "../../src/ToolCalls";
import { clock, span, turnSpan } from "../../src/elapsed";
import { initialState, applyEvent as reduce } from "../../src/stream-state";
import type { ActivityEntry } from "../../src/contract";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("elapsed words", () => {
  it("clock: seconds, then minutes with padded seconds, then hours with padded minutes", () => {
    expect(clock(0)).toBe("0s");
    expect(clock(8_900)).toBe("8s");
    expect(clock(65_000)).toBe("1m 05s");
    expect(clock(3_720_000)).toBe("1h 02m");
    expect(clock(-1)).toBe("");
    expect(clock(NaN)).toBe("");
  });
  it("span drops the seconds past ten minutes", () => {
    expect(span(200_000)).toBe("3m 20s");
    expect(span(12 * 60_000 + 30_000)).toBe("12m");
    expect(span(3_720_000)).toBe("1h 02m");
  });
  it("turnSpan runs from the first start to the last end, or to now while a call runs", () => {
    const t0 = "2026-12-06T10:00:00.000Z";
    expect(turnSpan([{ startedAt: t0, endedAt: "2026-12-06T10:00:30.000Z" }, { startedAt: "2026-12-06T10:00:40.000Z", endedAt: "2026-12-06T10:12:05.000Z" }], 0)).toBe("12m");
    expect(turnSpan([{ startedAt: t0 }], Date.parse(t0) + 65_000)).toBe("1m 05s");
    expect(turnSpan([{ startedAt: "bad" }], 0)).toBe("");
  });
});

describe("ActivityRow timers", () => {
  it("the running call shows a ticking 'running for', and the turn summary counts calls, failures and time", async () => {
    render(<ActivityRow tickMs={50} working={[{ agentId: "ada", name: "ada", calls: [
      { id: "c1", tool: "read_room", summary: "general", startedAt: ago(70_000), endedAt: ago(69_000), done: true, ok: true },
      { id: "c2", tool: "web_fetch", summary: "x", startedAt: ago(68_000), endedAt: ago(67_000), done: true, ok: false },
      { id: "c3", tool: "web_search", summary: "grinder", startedAt: ago(5_000), done: false },
    ] }]} />);
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^Deep diving for [56]s…$/);
    expect(screen.getByTestId("activity-turn")).toHaveTextContent(/^3 tool calls · 1 failed · 1m 1\ds$/);
    await act(() => sleep(1300));
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^Deep diving for [67]s…$/);
    const items = screen.getAllByTestId("activity-call");
    expect(items[0]).toHaveTextContent("read_room general · done · 1.0 s");
    expect(items[2]).toHaveTextContent(/Web search grinder · Deep diving for [67]s…/);
  });
  it("no elapsed line while the agent is only thinking; no crash on a start time it can't read", () => {
    const { rerender } = render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [] }]} />);
    expect(screen.queryByTestId("activity-elapsed")).toBeNull();
    rerender(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [{ id: "c", tool: "t", summary: "", startedAt: "", done: false }] }]} />);
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^running$/);
    expect(screen.getByTestId("activity-turn")).toHaveTextContent(/^1 tool call$/);
  });
  it("the live clock counts from when the page saw the call, so a server clock hours ahead doesn't freeze it", async () => {
    render(<ActivityRow tickMs={50} working={[{ agentId: "ada", name: "ada", calls: [{ id: "c", tool: "t", summary: "", startedAt: ago(-3 * 3_600_000), seenAt: Date.now() - 2_000, done: false }] }]} />);
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^Deep diving for 2s…$/);
    expect(screen.getByTestId("activity-turn")).toHaveTextContent(/^1 tool call · 2s$/);
    await act(() => sleep(1100));
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^Deep diving for 3s…$/);
  });
  it("a server clock slightly ahead reads as 0s, never negative", () => {
    render(<ActivityRow working={[{ agentId: "ada", name: "ada", calls: [{ id: "c", tool: "t", summary: "", startedAt: ago(-3000), done: false }] }]} />);
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent(/^Deep diving for 0s…$/);
  });
  it("the stream keeps the end time from the update", () => {
    let s = initialState();
    s = reduce(s, { id: 1, type: "activity", conversationId: "r", agentId: "ada", item: { id: "c", tool: "t", summary: "s", startedAt: "2026-12-06T10:00:00.000Z" } } as never);
    s = reduce(s, { id: 2, type: "activity", conversationId: "r", agentId: "ada", update: { id: "c", ok: true, endedAt: "2026-12-06T10:00:02.000Z" } } as never);
    expect(s.activity.r?.ada?.[0]).toMatchObject({ done: true, endedAt: "2026-12-06T10:00:02.000Z" });
    expect(Math.abs((s.activity.r?.ada?.[0]?.seenAt ?? 0) - Date.now())).toBeLessThan(5_000);
  });
});

describe("ToolCalls turn summary", () => {
  const entry = (id: number, startedAt: string, endedAt: string | undefined, ok?: boolean): ActivityEntry =>
    ({ id, agentId: "ada", conversationId: "r", tool: "t", summary: "", startedAt, ...(endedAt ? { endedAt } : {}), ...(ok !== undefined ? { ok } : {}), replySeq: 1 } as ActivityEntry);
  it("says how many calls, how many failed and how long the turn took", () => {
    render(<ToolCalls calls={[
      entry(1, "2026-12-06T10:00:00.000Z", "2026-12-06T10:00:01.000Z", true),
      entry(2, "2026-12-06T10:00:02.000Z", "2026-12-06T10:12:20.000Z", false),
    ]} />);
    expect(screen.getByTestId("tool-calls").querySelector("summary")).toHaveTextContent("2 tool calls · 1 failed or stopped · 12m");
  });
  it("leaves the time out when no call has an end", () => {
    render(<ToolCalls calls={[entry(1, "2026-12-06T10:00:00.000Z", undefined)]} />);
    expect(screen.getByTestId("tool-calls").querySelector("summary")).toHaveTextContent(/^1 tool call$/);
  });
});
