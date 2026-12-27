// #250 [automapal-orcie-frontend]: Tasks and Reminders by screen reader, in English and 简体中文. Each task row's buttons are
// described by its title; the add form's required fields say so and a refused Add is described by the refusal; a status line
// says what an add or action did while focus moves on; a reminder's "Cancel…" is described by the refusal after one.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeReminders, type Api } from "../../src/api";
import type { TaskView } from "../../src/contract";
import { RemindersPage } from "../../src/RemindersPage";
import { TasksPage } from "../../src/TasksPage";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const agents = [{ id: "echo", name: "Echo" }];
const task = (id: string, title: string, over: Partial<TaskView> = {}) => ({
  id, agentId: "echo", title, text: "", state: "queued", held: false, cancelled: false, attempts: 0,
  dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", updatedAt: "2026-12-24T10:00:00Z", ...over,
}) as TaskView;
const rem = (id: string) => normalizeReminders([{ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", state: "pending" }])[0]!;
function press(b: HTMLElement) { act(() => b.focus()); fireEvent.click(b); }
const row = (testid: string, i: number) => screen.getAllByTestId(testid)[i]!;

describe.each(["en", "zh-CN"] as const)("#250 Tasks and Reminders (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("each task row's buttons are described by its title", async () => {
    go();
    const list = [task("t1", "Write the report", { held: true }), task("t2", "Send the mail", { state: "failed" })];
    render(<TasksPage api={{ tasks: vi.fn(async () => list) } as unknown as Api} agents={agents} onSignedOut={noop} />);
    await waitFor(() => expect(screen.getAllByTestId("task-row")).toHaveLength(2));
    const first = within(row("task-row", 0));
    expect(first.getByTestId("task-approve")).toHaveAccessibleName(t("tasks.approve"));
    expect(first.getByTestId("task-approve")).toHaveAccessibleDescription("Write the report");
    expect(first.getByTestId("task-cancel")).toHaveAccessibleDescription("Write the report");
    expect(within(row("task-row", 1)).getByTestId("task-retry")).toHaveAccessibleDescription("Send the mail");
  });

  it("a finished action is announced while focus moves on", async () => {
    go();
    let list = [task("t1", "Write the report")];
    const api = { tasks: vi.fn(async () => list), taskAction: vi.fn(async () => { list = [task("t1", "Write the report", { cancelled: true })]; }) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={noop} />);
    const status = screen.getByTestId("tasks-status");
    expect(status).toHaveAttribute("role", "status");
    const cancel = await screen.findByTestId("task-cancel");
    press(cancel);
    await waitFor(() => expect(status).toHaveTextContent(t("tasks.did.cancel", { title: "Write the report" })));
    await waitFor(() => expect(screen.getByTestId("task-retry")).toHaveFocus());
  });

  it("the add form marks its required fields; a refusal describes Add; an add is announced", async () => {
    go();
    let refuse = true;
    const api = { tasks: vi.fn(async () => []), addTask: vi.fn(async () => { if (refuse) throw new ApiError(400, "bad"); }) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={noop} />);
    await screen.findByTestId("tasks-empty");
    press(screen.getByTestId("task-add-open"));
    expect(screen.getByTestId("task-add-agent")).toBeRequired();
    expect(screen.getByTestId("task-add-title")).toBeRequired();
    expect(screen.getByTestId("task-add-text")).not.toBeRequired();
    fireEvent.change(screen.getByTestId("task-add-agent"), { target: { value: "echo" } });
    fireEvent.change(screen.getByTestId("task-add-title"), { target: { value: "  Plan the week " } });
    const add = screen.getByTestId("task-add");
    press(add);
    await waitFor(() => expect(screen.getByTestId("tasks-error")).toHaveTextContent(t("tasks.err.refused")));
    expect(add).toHaveFocus();
    expect(add).toHaveAccessibleDescription(t("tasks.err.refused"));
    refuse = false;
    press(add);
    await waitFor(() => expect(screen.getByTestId("tasks-status")).toHaveTextContent(t("tasks.added", { title: "Plan the week" })));
    expect(screen.queryByTestId("task-add-form")).toBeNull(); // focus going back to "Add a task" needs layout: e2e covers it
  });

  it("after a refused cancel, that reminder's Cancel… is described by its note and the refusal", async () => {
    go();
    const api = { reminders: vi.fn(async () => [rem("r1"), rem("r2")]), promises: vi.fn(async () => []), cancelReminder: vi.fn(async () => { throw new ApiError(404, "gone"); }) };
    render(<RemindersPage api={api as unknown as Api} agents={agents} onPickAgent={noop} onSignedOut={noop} />);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(within(row("reminder-row", 0)).getByTestId("reminder-cancel"));
    press(await screen.findByTestId("reminder-cancel-confirm"));
    await waitFor(() => expect(screen.getByTestId("plans-error")).toHaveTextContent(t("reminders.err.gone")));
    const again = within(row("reminder-row", 0)).getByTestId("reminder-cancel");
    await waitFor(() => expect(again).toHaveFocus());
    expect(again).toHaveAccessibleDescription(`note r1 ${t("reminders.err.gone")}`);
    expect(within(row("reminder-row", 1)).getByTestId("reminder-cancel")).toHaveAccessibleDescription("note r2");
  });
});
