// Tasks + Reminders a11y [automapal-orcie-fe]: a busy button stays focusable (aria-disabled, #858) so focus never falls to the
// page while a request runs or after it is refused, a second press does nothing, and Escape is handled once (defaultPrevented).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, normalizeReminders, type Api } from "../../src/api";
import { RemindersPage } from "../../src/RemindersPage";
import { TasksPage } from "../../src/TasksPage";

const agents = [{ id: "echo", name: "Echo" }];
const rem = (id: string) => normalizeReminders([{ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", state: "pending" }])[0]!;
function later() { let done!: (v?: unknown) => void; let fail!: (e: unknown) => void; const p = new Promise((res, rej) => { done = res; fail = rej; }); return { p, done, fail }; }
function press(b: HTMLElement) { b.focus(); fireEvent.click(b); }

async function openAdd() {
  press(screen.getByTestId("task-add-open"));
  fireEvent.change(screen.getByTestId("task-add-agent"), { target: { value: "echo" } });
  fireEvent.change(screen.getByTestId("task-add-title"), { target: { value: "a task" } });
}

describe("tasks add while busy", () => {
  it("a refused Add keeps focus on Add, and a second press while it runs sends nothing", async () => {
    const w = later();
    const api = { tasks: vi.fn(async () => []), addTask: vi.fn(() => w.p) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("tasks-empty")).toBeInTheDocument());
    await openAdd();
    const add = screen.getByTestId("task-add");
    press(add);
    await waitFor(() => expect(add).toHaveAttribute("aria-disabled", "true"));
    expect(add).not.toBeDisabled();
    expect(add).toHaveFocus();
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: "Escape" });
    fireEvent.click(screen.getByTestId("task-add-cancel"));
    expect(screen.getByTestId("task-add-form")).toBeInTheDocument();
    expect(api.addTask).toHaveBeenCalledTimes(1);
    await act(async () => { w.fail(new ApiError(400, "refused")); });
    expect(await screen.findByTestId("tasks-error")).toBeInTheDocument();
    expect(screen.getByTestId("task-add")).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByTestId("task-add")).toHaveFocus();
  });

  it("Escape closes the form once and marks the key handled", async () => {
    const api = { tasks: vi.fn(async () => []) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("tasks-empty")).toBeInTheDocument());
    await openAdd();
    const handled = !fireEvent.keyDown(screen.getByTestId("task-add-title"), { key: "Escape" });
    expect(handled).toBe(true);
    expect(screen.queryByTestId("task-add-form")).toBeNull(); // focus back on "Add a task": the e2e (jsdom has no layout)
  });

  it("a row action while another runs is ignored and its button keeps focus", async () => {
    const w = later();
    const task = { id: "t1", agentId: "echo", source: "user", state: "blocked", attempts: 1, dueAt: "2026-12-30T12:00:00Z", createdAt: "2026-12-24T10:00:00Z", updatedAt: "2026-12-24T10:00:00Z", title: "t", text: "", held: false, cancelled: false };
    const api = { tasks: vi.fn(async () => [task]), taskAction: vi.fn(() => w.p) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    const retry = await screen.findByTestId("task-retry");
    press(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(retry).toHaveFocus();
    fireEvent.click(screen.getByTestId("task-cancel"));
    expect(api.taskAction).toHaveBeenCalledTimes(1);
    await act(async () => { w.fail(new ApiError(400, "refused")); });
    await waitFor(() => expect(screen.getByTestId("task-retry")).toHaveFocus());
  });
});

describe("reminders cancel while busy", () => {
  function setup(cancel: () => Promise<unknown>) {
    let list = [rem("r1"), rem("r2")];
    const api = { reminders: vi.fn(async () => list), promises: vi.fn(async () => []), cancelReminder: vi.fn(async (id: string) => { await cancel(); list = list.filter((r) => r.id !== id); }) };
    render(<RemindersPage api={api as unknown as Api} agents={agents} onPickAgent={() => undefined} onSignedOut={() => undefined} />);
    return api;
  }
  const row = (i: number) => screen.getAllByTestId("reminder-row")[i]!;

  it("Cancel it keeps focus while it runs; a second press, Keep and Escape do nothing; then the title", async () => {
    const w = later();
    const api = setup(() => w.p);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(within(row(0)).getByTestId("reminder-cancel"));
    const confirm = within(row(0)).getByTestId("reminder-cancel-confirm");
    press(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute("aria-disabled", "true"));
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    fireEvent.keyDown(confirm, { key: "Escape" });
    fireEvent.click(within(row(0)).getByTestId("reminder-cancel-keep"));
    expect(api.cancelReminder).toHaveBeenCalledTimes(1);
    expect(within(row(0)).getByTestId("reminder-cancel-confirm")).toBeInTheDocument();
    await act(async () => { w.done(); });
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("reminders-title")).toHaveFocus());
  });

  it("a refused cancel puts focus back on the row's Cancel…", async () => {
    const w = later();
    setup(() => w.p);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(within(row(1)).getByTestId("reminder-cancel"));
    press(within(row(1)).getByTestId("reminder-cancel-confirm"));
    await act(async () => { w.fail(new ApiError(404, "not_found")); });
    expect(await screen.findByTestId("plans-error")).toBeInTheDocument();
    await waitFor(() => expect(within(row(1)).getByTestId("reminder-cancel")).toHaveFocus());
  });

  it("Escape on the question is handled once", async () => {
    setup(async () => undefined);
    await waitFor(() => expect(screen.getAllByTestId("reminder-row")).toHaveLength(2));
    press(within(row(0)).getByTestId("reminder-cancel"));
    const handled = !fireEvent.keyDown(within(row(0)).getByTestId("reminder-cancel-confirm"), { key: "Escape" });
    expect(handled).toBe(true);
    expect(within(row(0)).getByTestId("reminder-cancel")).toHaveFocus();
  });
});
