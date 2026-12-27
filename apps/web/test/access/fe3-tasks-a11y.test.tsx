// Tasks + Reminders a11y [automapal-orcie-fe-3]: the Tasks title takes focus when the page opens, and on Reminders the
// "Cancel…" question never drops focus to the page: asking moves it to "Cancel it", Keep or Escape puts it back on "Cancel…",
// a cancelled reminder leaves it on the title, and a refused cancel puts it back on the row's "Cancel…".
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, normalizeReminders, type Api } from "../../src/api";
import { RemindersPage } from "../../src/RemindersPage";
import { TasksPage } from "../../src/TasksPage";

const rem = (id: string) => normalizeReminders([{ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", state: "pending" }])[0]!;
const agents = [{ id: "echo", name: "Echo" }];

function reminders(cancelReminder: () => Promise<void>) {
  let list = [rem("r1"), rem("r2")];
  const api = { reminders: vi.fn(async () => list), promises: vi.fn(async () => []), cancelReminder: vi.fn(async (id: string) => { await cancelReminder(); list = list.filter((r) => r.id !== id); }) };
  render(<RemindersPage api={api as unknown as Api} agents={agents} onPickAgent={() => undefined} onSignedOut={() => undefined} />);
  return api;
}
const row = (i: number) => screen.getAllByTestId("reminder-row")[i]!;
/** A browser focuses a button when it is clicked; jsdom does not. */
function press(i: number, testid: string) { const b = within(row(i)).getByTestId(testid); b.focus(); fireEvent.click(b); }

describe("tasks page focus", () => {
  it("the title takes focus when the page opens", async () => {
    const api = { tasks: vi.fn(async () => []) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("tasks-heading")).toHaveFocus();
    await waitFor(() => expect(screen.getByTestId("tasks-empty")).toBeInTheDocument());
  });
});

describe("reminders cancel question", () => {
  it("asking moves focus to Cancel it; Keep and Escape put it back on Cancel…", async () => {
    reminders(async () => undefined);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(1, "reminder-cancel");
    expect(within(row(1)).getByTestId("reminder-cancel-confirm")).toHaveFocus();
    press(1, "reminder-cancel-keep");
    expect(within(row(1)).getByTestId("reminder-cancel")).toHaveFocus();
    press(1, "reminder-cancel");
    fireEvent.keyDown(within(row(1)).getByTestId("reminder-cancel-confirm"), { key: "Escape" });
    expect(within(row(1)).queryByTestId("reminder-cancel-confirm")).toBeNull();
    expect(within(row(1)).getByTestId("reminder-cancel")).toHaveFocus();
  });

  it("a cancelled reminder leaves focus on the title", async () => {
    const api = reminders(async () => undefined);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(0, "reminder-cancel");
    await act(async () => { press(0, "reminder-cancel-confirm"); });
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(1));
    expect(api.cancelReminder).toHaveBeenCalledWith("r1");
    await waitFor(() => expect(screen.getByTestId("reminders-title")).toHaveFocus());
  });

  it("a refused cancel puts focus back on the row's Cancel…", async () => {
    reminders(async () => { throw new ApiError(404, "not_found"); });
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(1, "reminder-cancel");
    await act(async () => { press(1, "reminder-cancel-confirm"); });
    await waitFor(() => expect(screen.getByTestId("plans-error")).toBeInTheDocument());
    expect(within(row(1)).getByTestId("reminder-cancel")).toHaveFocus();
  });
});
