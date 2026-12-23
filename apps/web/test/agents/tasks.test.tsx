import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { normalizeTasks, type Api } from "../../src/api";
import { TasksPage } from "../../src/TasksPage";
import { formatLocation, parseLocation } from "../../src/routes";

const task = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", source: "agent", state: "queued", attempts: 0, dueAt: "2026-12-04T12:00:00Z", title: `title ${id}`, text: "", held: false, cancelled: false, createdAt: "2026-12-04T10:00:00Z", updatedAt: "2026-12-04T10:00:00Z", ...over });
const agents = [{ id: "echo", name: "Echo" }];

describe("tasks data and route", () => {
  it("keeps only well-formed rows", () => {
    expect(normalizeTasks([task("t1"), task("t2", { state: "weird" }), task("../x"), task("t3", { source: "root" }), task("t4", { dueAt: "never" })]).map((t) => t.id)).toEqual(["t1"]);
  });
  it("routes /tasks", () => {
    expect(parseLocation("/tasks")).toEqual({ kind: "tasks" });
    expect(formatLocation({ kind: "tasks" })).toBe("/tasks");
  });
});

describe("tasks page", () => {
  it("shows task text as text, and a held task offers Approve and no Retry", async () => {
    const api = { tasks: vi.fn(async () => normalizeTasks([task("t1", { held: true, title: "<img src=x onerror=alert(1)>" }), task("t2", { state: "blocked" })])), taskAction: vi.fn(async () => undefined), addTask: vi.fn() };
    const { container } = render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("task-row")).toHaveLength(2));
    expect(container.querySelector("img")).toBeNull();
    const [held, blocked] = screen.getAllByTestId("task-row") as [HTMLElement, HTMLElement];
    expect(held).toHaveAttribute("data-held", "true");
    expect(held).toHaveTextContent("Waiting for your approval");
    expect(held.querySelector("[data-testid=task-approve]")).not.toBeNull();
    expect(held.querySelector("[data-testid=task-retry]")).toBeNull();
    expect(blocked.querySelector("[data-testid=task-approve]")).toBeNull();
    fireEvent.click(held.querySelector("[data-testid=task-approve]")!);
    await waitFor(() => expect(api.taskAction).toHaveBeenCalledWith("t1", "approve"));
    fireEvent.click(blocked.querySelector("[data-testid=task-retry]")!);
    await waitFor(() => expect(api.taskAction).toHaveBeenCalledWith("t2", "retry"));
  });
  it("adds a task for the chosen agent and says so when the server refuses", async () => {
    const api = { tasks: vi.fn(async () => []), taskAction: vi.fn(), addTask: vi.fn(async () => { throw new Error("x"); }) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("tasks-empty")).toBeInTheDocument());
    // Closed behind a button, as on the Passwords page.
    expect(screen.queryByTestId("task-add-form")).toBeNull();
    fireEvent.click(screen.getByTestId("task-add-open"));
    expect(screen.getByTestId("task-add")).toBeDisabled();
    fireEvent.change(screen.getByTestId("task-add-agent"), { target: { value: "echo" } });
    fireEvent.change(screen.getByTestId("task-add-title"), { target: { value: "Check the build" } });
    fireEvent.click(screen.getByTestId("task-add"));
    await waitFor(() => expect(api.addTask).toHaveBeenCalledWith({ agentId: "echo", title: "Check the build", text: "" }));
    await waitFor(() => expect(screen.getByTestId("tasks-error")).toBeInTheDocument());
    // A refused add keeps the form open with what was typed.
    expect(screen.getByTestId("task-add-title")).toHaveValue("Check the build");
  });
  it("Cancel closes the add form and clears it; a successful add closes it too", async () => {
    const api = { tasks: vi.fn(async () => []), taskAction: vi.fn(), addTask: vi.fn(async () => ({})) };
    render(<TasksPage api={api as unknown as Api} agents={agents} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("tasks-empty")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("task-add-open"));
    fireEvent.change(screen.getByTestId("task-add-title"), { target: { value: "Draft" } });
    fireEvent.click(screen.getByTestId("task-add-cancel"));
    expect(screen.queryByTestId("task-add-form")).toBeNull();
    fireEvent.click(screen.getByTestId("task-add-open"));
    expect(screen.getByTestId("task-add-title")).toHaveValue("");
    fireEvent.change(screen.getByTestId("task-add-agent"), { target: { value: "echo" } });
    fireEvent.change(screen.getByTestId("task-add-title"), { target: { value: "Ship it" } });
    fireEvent.click(screen.getByTestId("task-add"));
    await waitFor(() => expect(screen.queryByTestId("task-add-form")).toBeNull());
    expect(api.addTask).toHaveBeenCalledWith({ agentId: "echo", title: "Ship it", text: "" });
  });
});
