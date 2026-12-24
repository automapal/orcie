// Needs page a11y [automapal-orcie-frontend]: each card's repeated buttons are described by who asked and what (a tainted Approve
// also by its warning), the answer field is named as it reads, the panel is busy while it loads, and a slow read of a tab left
// behind never fills the tab now selected.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NeedsPage } from "../../src/NeedsPage";
import { normalizeRequests, type Api } from "../../src/api";

const ISO = "2026-12-04T10:00:00Z";
const base = { agentId: "ada", conversationId: "dm-ada", state: "open", urgency: "normal", createdAt: ISO };
const decision = { ...base, id: 7, kind: "decision", title: "Which DB?", options: ["Postgres", "SQLite"] };
const approval = { ...base, id: 8, kind: "approval", title: "Push to main", action: "git push", options: ["Approve", "Deny"], tainted: true };
const page = (requests: Api["requests"]) =>
  render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
const description = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const card = (id: number) => document.querySelector<HTMLElement>(`[data-testid="request-card"][data-id="${id}"]`)!;
const inCard = (id: number, testid: string) => [...card(id).querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)];

describe("needs page a11y", () => {
  it("describes each card's buttons by who asked and what", async () => {
    page(vi.fn(async () => ({ requests: normalizeRequests([decision, approval]), openCount: 2 })) as unknown as Api["requests"]);
    await screen.findAllByTestId("request-card");
    for (const t of ["request-conversation", "request-dismiss", "request-snooze"]) {
      expect(description(inCard(7, t)[0]!)).toBe("Ada Which DB?");
      expect(description(inCard(8, t)[0]!)).toBe("Ada Push to main");
    }
    expect(inCard(7, "request-option").map(description)).toEqual(["Ada Which DB?", "Ada Which DB?"]);
    const [approve, deny] = inCard(8, "request-option");
    expect(description(approve!)).toBe(`Ada Push to main ${screen.getByTestId("request-approve-warning").textContent}`);
    expect(description(deny!)).toBe("Ada Push to main");
    const text = inCard(7, "request-text")[0]!;
    expect(text).toHaveAccessibleName("Or answer in your own words");
    expect(description(text)).toBe("Ada Which DB?");
    fireEvent.click(inCard(7, "request-snooze")[0]!);
    for (const b of inCard(7, "request-snooze-for")) expect(description(b)).toBe("Ada Which DB?");
  });

  it("a slow read of a tab left behind never fills the selected tab", async () => {
    const waits: Record<string, (v: { requests: ReturnType<typeof normalizeRequests>; openCount: number }) => void> = {};
    const requests = vi.fn(({ state }: { state: string }) => new Promise((r) => { waits[state] = r; }));
    page(requests as unknown as Api["requests"]);
    expect(screen.getByTestId("needs-panel")).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getAllByTestId("needs-tab").find((t) => t.dataset.tab === "history")!);
    await waitFor(() => expect(requests).toHaveBeenLastCalledWith({ state: "history" }));
    await act(async () => { waits["history"]!({ requests: normalizeRequests([{ ...decision, id: 9, state: "answered", title: "Old one", answer: { option: 0 } }]), openCount: 1 }); });
    await act(async () => { waits["open"]!({ requests: normalizeRequests([decision]), openCount: 1 }); }); // the first read comes in last
    expect(screen.getAllByTestId("request-title").map((e) => e.textContent)).toEqual(["Old one"]);
    expect(screen.getByTestId("needs-panel")).not.toHaveAttribute("aria-busy");
  });

  it("lead review #1025: focus still moves after Dismiss when the change event's newer read wins", async () => {
    type R = { requests: ReturnType<typeof normalizeRequests>; openCount: number };
    const waits: ((v: R) => void)[] = [];
    const requests = vi.fn()
      .mockResolvedValueOnce({ requests: normalizeRequests([decision, approval]), openCount: 2 })
      .mockImplementation(() => new Promise<R>((r) => { waits.push(r); }));
    const api = { promises: async () => [], requests, dismissRequest: vi.fn(async () => undefined) } as unknown as Api;
    const props = { api, agents: [{ id: "ada", name: "Ada" }], onOpenConversation: () => undefined, onSignedOut: () => undefined, onCount: () => undefined };
    const { rerender } = render(<NeedsPage {...props} changes={0} />);
    await screen.findAllByTestId("request-card");
    const dismiss = inCard(7, "request-dismiss")[0]!;
    dismiss.focus();
    fireEvent.click(dismiss);
    await waitFor(() => expect(waits).toHaveLength(1)); // the read after the answer
    rerender(<NeedsPage {...props} changes={1} />); // the answer's change event
    await waitFor(() => expect(waits).toHaveLength(2));
    const left = { requests: normalizeRequests([approval]), openCount: 1 };
    await act(async () => { waits[1]!(left); });
    await act(async () => { waits[0]!(left); });
    await waitFor(() => expect(card(8).contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  });
});
