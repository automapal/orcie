import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActivityFeed, callState, duration } from "../../src/ActivityFeed";
import { AuditPage, auditWords } from "../../src/AuditPage";
import { normalizeActivity, type Api } from "../../src/api";

const e = (over: Record<string, unknown> = {}) => ({ id: 1, agentId: "echo", conversationId: "dm-echo", tool: "Bash", summary: "ls", startedAt: "2026-12-04T10:00:00Z", ...over });

describe("tool-call feed (U11)", () => {
  it("states: ok, failed or stopped, running only while the agent works there, else interrupted", () => {
    expect(callState({ ...e(), endedAt: "2026-12-04T10:00:01Z", ok: true }, false)).toBe("ok");
    expect(callState({ ...e(), endedAt: "2026-12-04T10:00:01Z", ok: false }, true)).toBe("failed");
    expect(callState(e(), true)).toBe("running");
    expect(callState(e(), false)).toBe("interrupted");
  });
  it("durations", () => {
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:00:00.400Z")).toBe("0.4 s");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:00:42Z")).toBe("42 s");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:05:00Z")).toBe("5 min");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:00:00.020Z")).toBe("under 0.1 s");
    expect(duration("2026-12-04T10:00:00Z", undefined)).toBe("");
  });
  it("drops bad rows and keeps ok only with an end", () => {
    const rows = normalizeActivity([e(), e({ id: 0 }), e({ id: 2, agentId: "../x" }), e({ id: 3, startedAt: "soon" }), e({ id: 4, ok: true }), e({ id: 5, endedAt: "2026-12-04T10:00:01Z", ok: "yes" }), "junk"]);
    expect(rows.map((r) => r.id)).toEqual([1, 4, 5]);
    expect(rows[1]!.ok).toBeUndefined();
    expect(rows[2]!.ok).toBe(false);
  });
  it("shows rows with words, filters by agent, and shows markup as text", async () => {
    const activity = vi.fn(async () => normalizeActivity([e({ summary: "<img src=x onerror=alert(1)>", endedAt: "2026-12-04T10:00:01Z", ok: false })]));
    render(<ActivityFeed api={{ activity } as unknown as Api} agents={[{ id: "echo", name: "echo" }]} conversationTitle={() => "echo DM"} isWorking={() => false} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("activity-row");
    expect(row).toHaveAttribute("data-state", "failed");
    expect(screen.getByTestId("activity-state")).toHaveTextContent("failed or stopped · 1.0 s");
    expect(row).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(row.querySelector("img")).toBeNull();
    fireEvent.change(screen.getByTestId("activity-agent"), { target: { value: "echo" } });
    await waitFor(() => expect(activity).toHaveBeenLastCalledWith({ limit: 100, agentId: "echo" }));
  });
  it("the audit page has a Tool calls tab when given the feed, and new audit words", () => {
    render(<AuditPage api={{ audit: async () => [] } as unknown as Api} agentName={() => undefined} conversationTitle={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} toolCalls={<p data-testid="feed-here">feed</p>} />);
    expect(screen.queryByTestId("feed-here")).toBeNull();
    fireEvent.click(screen.getByTestId("audit-tab-calls"));
    expect(screen.getByTestId("feed-here")).toBeInTheDocument();
    expect(auditWords("pause.on")).toBe("All agents paused");
  });
});
