import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityRow } from "../src/ActivityRow";
import { callDetail } from "../src/toolText";

describe("tool call details (the owner: tool calls showed no details, and 'Read Read')", () => {
  it("returns only what the call worked on, never the tool name twice", () => {
    expect(callDetail("Read", "Read")).toBe("");
    expect(callDetail("Read", 'Read "…/src/app.ts"')).toBe("…/src/app.ts");
    expect(callDetail("recall", 'recall "budget"')).toBe("budget");
    expect(callDetail("WebFetch", "Reading example.com")).toBe("Reading example.com");
    expect(callDetail("Bash", "")).toBe("");
    expect(callDetail("Bash", undefined)).toBe("");
  });
  it("the live bar lists each call with its detail", () => {
    render(<ActivityRow working={[{ agentId: "a", name: "ada", calls: [
      { id: "1", tool: "Read", summary: 'Read "src/app.ts"', startedAt: "", done: true, ok: true },
      { id: "2", tool: "Bash", summary: "Bash", startedAt: "", done: true, ok: true },
      { id: "3", tool: "Bash", summary: 'Bash "Run the tests"', startedAt: "", done: false },
    ] }]} />);
    const row = screen.getByTestId("activity-row");
    expect(row).toHaveTextContent("is running Bash Run the tests");
    const calls = screen.getAllByTestId("activity-call").map((li) => li.textContent);
    expect(calls).toEqual(["Read src/app.ts · done", "Bash · done", "Bash Run the tests · running"]);
    expect(row.textContent).not.toContain("Read Read");
  });
});
