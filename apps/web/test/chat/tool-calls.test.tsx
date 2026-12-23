import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolCalls, groupByReply } from "../../src/ToolCalls";
import { normalizeActivity } from "../../src/api";

const e = (id: number, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", conversationId: "dm-echo", tool: "Bash", summary: "ls -la", startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:00:02Z", ok: true, replySeq: 7, ...over });

describe("tool calls under a reply (L3)", () => {
  it("groups by replySeq, oldest first, and leaves out calls with no reply", () => {
    const g = groupByReply(normalizeActivity([e(3), e(1), e(2, { replySeq: 9 }), e(4, { replySeq: undefined }), e(5, { replySeq: -1 })]));
    expect(g.get(7)!.map((c) => c.id)).toEqual([1, 3]);
    expect(g.get(9)!.map((c) => c.id)).toEqual([2]);
    expect([...g.keys()].sort()).toEqual([7, 9]);
  });
  it("shows a count, failures, and each call as text", () => {
    render(<ToolCalls calls={normalizeActivity([e(1), e(2, { ok: false, tool: "Read", summary: "<b>x</b>" })])} />);
    expect(screen.getByTestId("tool-calls")).toHaveTextContent("2 tool calls · 1 failed or stopped");
    fireEvent.click(screen.getByText(/2 tool calls/));
    const rows = screen.getAllByTestId("tool-call");
    expect(rows[0]).toHaveTextContent("Bash");
    expect(rows[0]).toHaveTextContent("worked · 2.0 s");
    expect(rows[1]).toHaveAttribute("data-state", "failed");
    expect(rows[1]).toHaveTextContent("<b>x</b>");
    expect(rows[1]!.querySelector("b b")).toBeNull();
  });
  it("renders nothing for no calls", () => {
    const { container } = render(<ToolCalls calls={[]} />);
    expect(container.innerHTML).toBe("");
  });
});
