// #285 [automapal-orcie-fe-3]: /needs a11y. The tabs are an ARIA tab list with one tab stop and arrow keys, they control a
// tabpanel, and no tab has aria-pressed. The sidebar bell is named by its visible text plus a hidden count.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NeedsPage } from "../../src/NeedsPage";
import { normalizeRequests, type Api } from "../../src/api";

const req = { id: 7, agentId: "ada", conversationId: "dm-ada", kind: "decision", state: "open", urgency: "normal", title: "Which DB?", createdAt: "2026-12-04T10:00:00Z", options: ["Postgres", "SQLite"] };
const page = (requests = vi.fn(async () => ({ requests: normalizeRequests([req]), openCount: 1 }))) => {
  render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
  return requests;
};
const tabs = () => screen.getAllByRole("tab");
const selected = () => tabs().find((t) => t.getAttribute("aria-selected") === "true")?.dataset.tab;

describe("#285 Needs you tabs", () => {
  it("is a tab list with one tab stop, no aria-pressed, and a labelled panel", async () => {
    page();
    await screen.findByTestId("request-card");
    expect(screen.getByRole("tablist")).toHaveAccessibleName();
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
    for (const t of tabs()) expect(t).not.toHaveAttribute("aria-pressed");
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAccessibleName(tabs()[0]!.textContent!);
    for (const t of tabs()) expect(t.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel).toContainElement(screen.getByTestId("request-card"));
    // The panel is a tab stop, so Tab from a tab whose list is empty still lands inside the page.
    expect(panel.tabIndex).toBe(0);
  });

  it("arrows, Home and End move focus and select; the panel follows", async () => {
    const requests = page();
    await screen.findByTestId("request-card");
    tabs()[0]!.focus();
    fireEvent.keyDown(tabs()[0]!, { key: "ArrowRight" });
    expect(selected()).toBe("snoozed");
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1]);
    await waitFor(() => expect(requests).toHaveBeenLastCalledWith({ state: "snoozed" }));
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName(tabs()[1]!.textContent!);
    fireEvent.keyDown(tabs()[1]!, { key: "End" });
    expect(selected()).toBe("history"); expect(document.activeElement).toBe(tabs()[3]);
    fireEvent.keyDown(tabs()[3]!, { key: "ArrowRight" });
    expect(selected()).toBe("open"); expect(document.activeElement).toBe(tabs()[0]);
    fireEvent.keyDown(tabs()[0]!, { key: "ArrowLeft" });
    expect(selected()).toBe("history");
    fireEvent.keyDown(tabs()[3]!, { key: "Home" });
    expect(selected()).toBe("open"); expect(document.activeElement).toBe(tabs()[0]);
    // Other keys are left alone (Tab still leaves the list).
    fireEvent.keyDown(tabs()[0]!, { key: "a" });
    expect(selected()).toBe("open");
  });
});

describe("#285 the sidebar bell", () => {
  it("is named by its visible text, with the count said once", async () => {
    const { Sidebar } = await import("../../src/Sidebar");
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenNeeds={() => undefined} needsCount={3} />);
    const bell = screen.getByTestId("open-needs");
    expect(bell).not.toHaveAttribute("aria-label");
    expect(bell).toHaveAccessibleName("Needs you, 3 waiting");
    expect(screen.getByTestId("needs-count")).toHaveAttribute("aria-hidden", "true");
  });
  it("has no count when nothing waits", async () => {
    const { Sidebar } = await import("../../src/Sidebar");
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenNeeds={() => undefined} needsCount={0} />);
    expect(screen.getByTestId("open-needs")).toHaveAccessibleName("Needs you");
  });
});
