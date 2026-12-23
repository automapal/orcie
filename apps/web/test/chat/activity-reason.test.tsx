import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { failedWords, outcomeWords, stateWords } from "../../src/ActivityFeed";
import { ActivityRow } from "../../src/ActivityRow";
import { ToolCalls } from "../../src/ToolCalls";
import { normalizeActivity } from "../../src/api";
import { applyEvent, initialState } from "../../src/stream-state";
import { callDetailText } from "../../src/toolText";

const row = (over: Record<string, unknown> = {}) => ({ id: 1, agentId: "hr", conversationId: "dm-hr", tool: "ToolSearch", summary: "", startedAt: "2026-12-05T14:46:20Z", endedAt: "2026-12-05T14:46:21Z", replySeq: 3, ...over });

describe("why a tool call failed (#76 end codes)", () => {
  it("turns only the known codes into the page's own words", () => {
    expect(failedWords("refused")).toBe("refused: not allowed for this agent");
    expect(failedWords("error")).toBe("failed: the tool reported an error");
    for (const other of [undefined, "", "Refused", "not_allowed", "<b>x</b>", 1, null]) expect(failedWords(other)).toBe("failed or stopped");
    expect(stateWords("ok", "refused")).toBe("worked");
    expect(stateWords("failed", "refused")).toBe("refused: not allowed for this agent");
  });

  it("keeps a code from the server only on a failed call and only when it is known", () => {
    const rows = normalizeActivity([row({ ok: false, reason: "refused" }), row({ id: 2, ok: false, reason: "The tool said: rm -rf" }), row({ id: 3, ok: true, reason: "refused" }), row({ id: 4, endedAt: undefined, ok: false, reason: "error" })]);
    expect(rows.map((r) => (r as { reason?: string }).reason)).toEqual(["refused", undefined, undefined, undefined]);
  });

  it("the tool-call line under a reply says the call was refused", () => {
    render(<ToolCalls calls={normalizeActivity([row({ ok: false, reason: "refused" }), row({ id: 2, tool: "Read", ok: false, reason: "error" }), row({ id: 3, tool: "Bash", ok: false })])} />);
    const states = screen.getAllByTestId("tool-call").map((li) => li.querySelector(".post-call-state")?.textContent);
    expect(states[0]).toMatch(/^refused: not allowed for this agent/);
    expect(states[1]).toMatch(/^failed: the tool reported an error/);
    expect(states[2]).toMatch(/^failed or stopped/);
  });

  it("the live row takes the code from the update, so no reload is needed", () => {
    let s = initialState();
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", item: { id: "c1", tool: "ToolSearch", summary: "", startedAt: "2026-12-05T14:46:20Z" } } as never);
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", update: { id: "c1", ok: false, reason: "refused", endedAt: "2026-12-05T14:46:21Z" } } as never);
    const calls = s.activity["dm-hr"]!["hr"]!;
    expect(calls[0]).toMatchObject({ done: true, ok: false, reason: "refused" });
    render(<ActivityRow working={[{ agentId: "hr", name: "HR", calls }]} />);
    expect(screen.getByTestId("activity-call").textContent).toContain("refused: not allowed for this agent");
  });

  it("drops an unknown code in the live update", () => {
    let s = initialState();
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", item: { id: "c1", tool: "Bash", summary: "", startedAt: "2026-12-05T14:46:20Z" } } as never);
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", update: { id: "c1", ok: false, reason: "anything the tool printed", endedAt: "2026-12-05T14:46:21Z" } } as never);
    expect(s.activity["dm-hr"]!["hr"]![0]!.reason).toBeUndefined();
  });

  it("D150: a failed call's own exit code or signal replaces the generic words, like dsh's exit pill", () => {
    expect(outcomeWords("failed", "error", 2)).toBe("exit code 2");
    expect(outcomeWords("failed", "error", undefined, "SIGKILL")).toBe("signal SIGKILL");
    expect(outcomeWords("ok", undefined, 2, "SIGKILL")).toBe("worked");
    expect(outcomeWords("failed", "refused", 1)).toBe("exit code 1");
    expect(outcomeWords("failed", undefined)).toBe("failed or stopped");
  });

  it("D150: the feed and the live row carry the exit code; only failed, well-formed values are kept", () => {
    const rows = normalizeActivity([
      row({ ok: false, reason: "error", exitCode: 2 }),
      row({ id: 2, ok: false, reason: "error", signal: "SIGKILL" }),
      row({ id: 3, ok: true, exitCode: 1, signal: "SIGKILL" }),
      row({ id: 4, ok: false, exitCode: 0, signal: "not a signal!" }),
      row({ id: 5, ok: false, exitCode: 1.5 }),
    ]);
    expect(rows.map((r) => [r.exitCode, r.signal])).toEqual([[2, undefined], [undefined, "SIGKILL"], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
    render(<ToolCalls calls={rows.slice(0, 2)} />);
    const states = screen.getAllByTestId("tool-call").map((li) => li.querySelector(".post-call-state")?.textContent);
    expect(states[0]).toMatch(/^exit code 2 · 1\.0 s/);
    expect(states[1]).toMatch(/^signal SIGKILL · 1\.0 s/);
  });

  it("D150: the live update's exit code shows without a reload", () => {
    let s = initialState();
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", item: { id: "c1", tool: "bash", summary: 'Bash "check"', startedAt: "2026-12-05T14:46:20Z" } } as never);
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", update: { id: "c1", ok: false, reason: "error", exitCode: 2, endedAt: "2026-12-05T14:46:21Z" } } as never);
    const calls = s.activity["dm-hr"]!["hr"]!;
    expect(calls[0]).toMatchObject({ done: true, ok: false, reason: "error", exitCode: 2 });
    render(<ActivityRow working={[{ agentId: "hr", name: "HR", calls }]} />);
    expect(screen.getByTestId("activity-call").textContent).toContain("exit code 2");
  });

  it("D150: a failed call's own error first line takes the summary's place, unless refused or an exit code is shown", () => {
    expect(callDetailText({ tool: "Read", summary: 'Read "a.ts"', errorSummary: "no such file" }, true)).toBe("no such file");
    expect(callDetailText({ tool: "Read", summary: 'Read "a.ts"', errorSummary: "no such file" }, false)).toBe("a.ts");
    expect(callDetailText({ tool: "Read", summary: 'Read "a.ts"', errorSummary: "no", reason: "refused" }, true)).toBe("a.ts");
    expect(callDetailText({ tool: "Bash", summary: 'Bash "List files"', errorSummary: "boom", exitCode: 2 }, true)).toBe("List files");
    const rows = normalizeActivity([
      row({ id: 1, tool: "Read", summary: 'Read "a.ts"', ok: false, reason: "error", errorSummary: "  no such file  " }),
      row({ id: 2, tool: "Read", summary: 'Read "a.ts"', ok: true, errorSummary: "ignored" }),
    ]);
    expect(rows.map((r) => r.errorSummary)).toEqual(["no such file", undefined]);
    render(<ToolCalls calls={rows} />);
    const [failed, ok] = screen.getAllByTestId("tool-call");
    expect(failed).toHaveTextContent("no such file");
    expect(failed).not.toHaveTextContent("a.ts");
    expect(ok).toHaveTextContent("a.ts");
    expect(ok).not.toHaveTextContent("ignored");
  });

  it("D150: the live update's error first line shows on the live row without a reload", () => {
    let s = initialState();
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", item: { id: "c1", tool: "Read", summary: 'Read "a.ts"', startedAt: "2026-12-05T14:46:20Z" } } as never);
    s = applyEvent(s, { type: "activity", conversationId: "dm-hr", agentId: "hr", update: { id: "c1", ok: false, reason: "error", errorSummary: "no such file", endedAt: "2026-12-05T14:46:21Z" } } as never);
    const calls = s.activity["dm-hr"]!["hr"]!;
    expect(calls[0]).toMatchObject({ done: true, ok: false, reason: "error", errorSummary: "no such file" });
    render(<ActivityRow working={[{ agentId: "hr", name: "HR", calls }]} />);
    const rowEl = screen.getByTestId("activity-call");
    expect(rowEl).toHaveTextContent("no such file");
    expect(rowEl).not.toHaveTextContent("a.ts");
  });
});
