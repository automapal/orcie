import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { normalizePromises, normalizeReminders, type Api } from "../../src/api";
import { RemindersPage, when } from "../../src/RemindersPage";
import { formatLocation, parseLocation } from "../../src/routes";

const rem = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-04T12:00:00Z", createdAt: "2026-12-04T10:00:00Z", state: "pending", ...over });
const pro = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", text: `promise ${id}`, createdAt: "2026-12-04T10:00:00Z", state: "open", overdue: false, ...over });

describe("reminders data and routes", () => {
  it("keeps only well-formed rows; overdue only counts for open promises", () => {
    expect(normalizeReminders([rem("r1"), rem("r2", { state: "weird" }), rem("../x"), rem("r3", { dueAt: "never" })]).map((r) => r.id)).toEqual(["r1"]);
    expect(normalizePromises([pro("p1", { overdue: true }), pro("p2", { state: "done", overdue: true }), pro("p3", { agentId: 5 })]).map((p) => [p.id, p.overdue])).toEqual([["p1", true], ["p2", false]]);
  });
  it("routes /reminders and /reminders/:agentId, refusing a bad id", () => {
    expect(parseLocation("/reminders")).toEqual({ kind: "reminders", agentId: undefined });
    expect(parseLocation("/reminders/echo")).toEqual({ kind: "reminders", agentId: "echo" });
    expect(parseLocation("/reminders/..%2Fx")).toEqual({ kind: "unknown" });
    expect(formatLocation({ kind: "reminders", agentId: "echo" })).toBe("/reminders/echo");
  });
  it("says when, both ways", () => {
    const now = Date.parse("2026-12-04T10:00:00Z");
    expect(when("2026-12-04T12:00:00Z", now)).toBe("in 2 h");
    expect(when("2026-12-04T09:55:00Z", now)).toBe("5 min ago");
    expect(when("2026-12-10T10:00:00Z", now)).toBe("in 6 days");
  });
});

describe("reminders page", () => {
  it("marks overdue promises, shows text as text, and cancels a reminder after a second click", async () => {
    const api = {
      reminders: vi.fn(async () => [rem("r1", { note: "<img src=x onerror=alert(1)>" })].map((x) => normalizeReminders([x])[0]!)),
      promises: vi.fn(async () => normalizePromises([pro("p1", { overdue: true, dueAt: "2026-12-04T09:00:00Z" }), pro("p2")])),
      cancelReminder: vi.fn(async () => undefined),
    };
    const { container } = render(<RemindersPage api={api as unknown as Api} agents={[{ id: "echo", name: "Echo" }]} onPickAgent={() => undefined} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("promise-row")).toHaveLength(2));
    expect(screen.getByTestId("overdue-count")).toHaveTextContent("1 overdue");
    expect(screen.getAllByTestId("promise-row")[0]).toHaveAttribute("data-overdue", "true");
    expect(screen.getAllByTestId("promise-row")[0]).toHaveTextContent("Echo ·");
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByTestId("reminder-cancel"));
    expect(api.cancelReminder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("reminder-cancel-confirm"));
    await waitFor(() => expect(api.cancelReminder).toHaveBeenCalledWith("r1"));
  });
  it("asks for finished ones too, and for one agent", async () => {
    const api = { reminders: vi.fn(async () => []), promises: vi.fn(async () => []), cancelReminder: vi.fn() };
    render(<RemindersPage api={api as unknown as Api} agents={[]} agentId="echo" onPickAgent={() => undefined} onSignedOut={() => undefined} />);
    await waitFor(() => expect(api.promises).toHaveBeenCalledWith({ agentId: "echo", all: false }));
    expect(await screen.findByTestId("promises-empty")).toHaveTextContent("No open promises.");
    fireEvent.click(screen.getByTestId("plans-all"));
    await waitFor(() => expect(api.reminders).toHaveBeenLastCalledWith({ agentId: "echo", all: true }));
  });
});
