import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { AuditPage } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";

// Audit log a11y (lead #346) [automapal-orcie-fe-4]: axe flagged aria-pressed on the view tabs (not allowed on role=tab), the
// tabs had no arrow keys or tabpanel, and Load older was disabled while loading, which drops keyboard focus to the page.

const entry = (id: number, kind = "agent.restarted"): AuditEntry => ({ id, at: "2026-12-04T10:00:00Z", kind, detail: "" });
const page = (api: Partial<Api>) => render(<AuditPage api={api as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined}
  agentName={() => undefined} conversationTitle={() => undefined} toolCalls={<p data-testid="calls-view">calls</p>} />);

describe("audit page tabs", () => {
  it("are ARIA tabs: no aria-pressed, one in the Tab order, a labelled tabpanel, and arrows / Home / End select", async () => {
    page({ audit: vi.fn(async () => [entry(1)]) });
    const changes = screen.getByRole("tab", { name: "Changes" });
    const calls = screen.getByTestId("audit-tab-calls");
    for (const t of [changes, calls]) expect(t).not.toHaveAttribute("aria-pressed");
    expect(changes).toHaveAttribute("aria-selected", "true");
    expect([changes.tabIndex, calls.tabIndex]).toEqual([0, -1]);
    const panel = screen.getByRole("tabpanel");
    expect(changes).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", changes.id);

    changes.focus();
    fireEvent.keyDown(changes, { key: "ArrowRight" });
    expect(calls).toHaveFocus();
    expect(calls).toHaveAttribute("aria-selected", "true");
    expect([changes.tabIndex, calls.tabIndex]).toEqual([-1, 0]);
    expect(screen.getByTestId("calls-view")).toBeInTheDocument();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", calls.id);
    fireEvent.keyDown(calls, { key: "ArrowRight" }); // wraps
    expect(changes).toHaveFocus();
    fireEvent.keyDown(changes, { key: "ArrowLeft" });
    expect(calls).toHaveFocus();
    fireEvent.keyDown(calls, { key: "Home" });
    expect(changes).toHaveFocus();
    fireEvent.keyDown(changes, { key: "End" });
    expect(calls).toHaveFocus();
  });
  it("has no tablist or tabpanel when there is no tool-call view", async () => {
    render(<AuditPage api={{ audit: vi.fn(async () => []) } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });
});

describe("audit page Load older", () => {
  it("keeps focus on the button while it loads, then moves it to the first new row when the button goes away", async () => {
    let release: (v: AuditEntry[]) => void = () => undefined;
    const audit = vi.fn((q: { before?: number }) => (q.before ? new Promise<AuditEntry[]>((r) => { release = r; }) : Promise.resolve(Array.from({ length: 100 }, (_, i) => entry(300 - i)))));
    page({ audit });
    const more = await screen.findByTestId("audit-more");
    more.focus();
    fireEvent.click(more);
    await waitFor(() => expect(more).toHaveAttribute("aria-disabled", "true"));
    expect(more).not.toBeDisabled();
    expect(more).toHaveFocus();
    fireEvent.click(more); // a second press while busy does not load twice
    expect(audit).toHaveBeenCalledTimes(2);
    await act(async () => { release([entry(150), entry(149)]); });
    await waitFor(() => expect(screen.queryByTestId("audit-more")).toBeNull());
    const rows = screen.getAllByTestId("audit-row");
    expect(rows).toHaveLength(102);
    expect(rows[100]).toHaveFocus();
  });
  it("leaves focus on the button when there are still older entries", async () => {
    const audit = vi.fn(async (q: { before?: number }) => Array.from({ length: 100 }, (_, i) => entry((q.before ?? 1000) - 1 - i)));
    page({ audit });
    const more = await screen.findByTestId("audit-more");
    more.focus();
    fireEvent.click(more);
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(200));
    expect(screen.getByTestId("audit-more")).toHaveFocus();
    expect(screen.getByTestId("audit-more")).not.toHaveAttribute("aria-disabled");
  });
});
