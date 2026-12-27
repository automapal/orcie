// #1317 [automapal-orcie-frontend]: D125 on the page, in en and zh-CN (be-3's #1372 and #1390). A member who manages an agent
// reads its tasks, open promises, waiting reminders, recent tool calls and usage on the agent's profile. Cancel on a task is the
// only action: no Add, Approve or Retry. A member who cannot post, or whose Cancel the server refused with 403 cannot_send, sees
// it all read-only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type UsageLine } from "../../src/api";
import type { ActivityEntry, PromiseView, ReminderView, TaskView } from "../../src/contract";
import { ManagedAgentProfile } from "../../src/ManagedAgentProfile";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ISO = "2026-12-18T10:00:00Z";
const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: "t1", agentId: "a1", source: "user", state: "queued", attempts: 0, dueAt: ISO, title: "Write the report", text: "weekly",
  held: false, cancelled: false, createdAt: ISO, updatedAt: ISO, ...over,
});
const promise: PromiseView = { id: "p1", agentId: "a1", text: "Send the summary", createdAt: ISO, state: "open", overdue: false };
const reminder: ReminderView = { id: "r1", agentId: "a1", note: "Check the build", dueAt: "2026-12-30T10:00:00Z", createdAt: ISO, state: "pending" };
const entry: ActivityEntry = { id: 7, agentId: "a1", conversationId: "c1", tool: "shell", summary: "ls", startedAt: ISO, endedAt: "2026-12-18T10:00:02Z", ok: true };
const line = (key: string, turns: number): UsageLine => ({
  key, name: key, turns, estTurns: 0, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: 0, pricedTokens: 1500, costUsd: 0.25,
});
const fakeApi = (over: Record<string, unknown> = {}) => ({
  profileHistory: vi.fn(async () => []), proposals: vi.fn(async () => []),
  revertProfile: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn(),
  runbooks: vi.fn(async () => []), runbook: vi.fn(), saveRunbook: vi.fn(), deleteRunbook: vi.fn(),
  agentLimits: vi.fn(async () => ({ agentId: "a1", autonomy: "off", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1_000, usedTokens: 0, usedActions: 0, resetsAt: "2026-12-19T00:00:00Z" })),
  tasks: vi.fn(async () => [task(), task({ id: "t2", title: "Held one", held: true, state: "blocked" }), task({ id: "t3", title: "Failed one", state: "failed" })]),
  taskAction: vi.fn(async () => task({ cancelled: true, state: "blocked" })),
  addTask: vi.fn(),
  promises: vi.fn(async () => [promise]),
  reminders: vi.fn(async () => [reminder]),
  cancelReminder: vi.fn(),
  activity: vi.fn(async () => [entry]),
  usage: vi.fn(async (range: string) => ({ range, people: [line("u1", 9)], agents: [line("other", 5), line("a1", 3)], pairs: [], pricesDate: "2026-12-01" })),
  ...over,
}) as unknown as Api & Record<string, ReturnType<typeof vi.fn>>;
const open = (api: Api, canSend = true) =>
  render(<ManagedAgentProfile api={api} agentId="a1" name="Dev" canSend={canSend} onSignedOut={() => undefined} onClose={() => undefined} />);

describe.each(["en", "zh-CN"] as const)("#1317 a manager reads a managed agent's work (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("shows this agent's tasks, promises, reminders, tool calls and usage, asking only for this agent", async () => {
    setup();
    const api = fakeApi();
    open(api);
    const tasks = await screen.findByTestId("managed-tasks");
    await within(tasks).findAllByTestId("task-row");
    expect(within(tasks).getByText(t("side.tasks"))).toBeInTheDocument();
    expect(within(tasks).getByText(t("managed.work.tasks.lead", { name: "Dev" }))).toBeInTheDocument();
    expect(await screen.findByTestId("promise-row")).toHaveTextContent("Send the summary");
    expect(screen.getByTestId("reminder-row")).toHaveTextContent("Check the build");
    const call = await screen.findByTestId("activity-row");
    expect(call).toHaveAttribute("data-tool", "shell");
    expect(call).toHaveTextContent(t("activity.state.ok"));
    expect(screen.getByText(t("managed.work.activity.title"))).toBeInTheDocument();
    expect(await screen.findByTestId("managed-usage-turns")).toHaveTextContent("3"); // a1's line, not "other"'s 5
    expect(screen.getByTestId("managed-usage-tokens")).toHaveTextContent("1.5k");
    expect(screen.getByTestId("managed-usage-cost")).toHaveTextContent("$0.25");
    expect(api.tasks).toHaveBeenCalledWith({ agentId: "a1" });
    expect(api.promises).toHaveBeenCalledWith({ agentId: "a1" });
    expect(api.reminders).toHaveBeenCalledWith({ agentId: "a1" });
    expect(api.activity).toHaveBeenCalledWith(expect.objectContaining({ agentId: "a1" }));
  });

  it("offers Cancel only (no Add, Approve or Retry) and Cancel posts and says so", async () => {
    setup();
    const api = fakeApi();
    open(api);
    const tasks = await screen.findByTestId("managed-tasks");
    await within(tasks).findAllByTestId("task-row");
    expect(screen.queryByTestId("task-approve")).toBeNull();
    expect(screen.queryByTestId("task-retry")).toBeNull();
    expect(screen.queryByTestId("task-add-open")).toBeNull();
    expect(screen.queryByTestId("reminder-cancel")).toBeNull();
    const cancels = within(tasks).getAllByTestId("task-cancel");
    expect(cancels).toHaveLength(2); // the queued and the blocked one; the failed one has nothing to cancel
    fireEvent.click(cancels[0]!);
    await waitFor(() => expect(api.taskAction).toHaveBeenCalledWith("t1", "cancel"));
    await waitFor(() => expect(screen.getByTestId("managed-tasks-status")).toHaveTextContent(t("tasks.did.cancel", { title: "Write the report" })));
    expect(api.tasks).toHaveBeenCalledTimes(2);
  });

  it("a Cancel refused with 403 cannot_send turns the tasks read-only and says why", async () => {
    setup();
    const api = fakeApi({ taskAction: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) });
    open(api);
    const cancel = (await screen.findAllByTestId("task-cancel"))[0]!;
    act(() => cancel.focus()); // a press focuses the button in a browser
    fireEvent.click(cancel);
    const note = await screen.findByTestId("managed-tasks-readonly");
    expect(note).toHaveTextContent(t("managed.work.tasks.readOnly", { name: "Dev" }));
    await waitFor(() => expect(note).toHaveFocus());
    expect(screen.queryByTestId("task-cancel")).toBeNull();
    expect(screen.queryByTestId("managed-tasks-error")).toBeNull();
    expect(screen.getAllByTestId("task-row")).toHaveLength(3); // still readable
  });

  it("a member who cannot post sees no Cancel from the start", async () => {
    setup();
    open(fakeApi(), false);
    await screen.findAllByTestId("task-row");
    expect(screen.getByTestId("managed-tasks-readonly")).toHaveTextContent(t("managed.work.tasks.readOnly", { name: "Dev" }));
    expect(screen.queryByTestId("task-cancel")).toBeNull();
  });

  it("empty lists and no usage for this agent say so; another range asks again", async () => {
    setup();
    const api = fakeApi({
      tasks: vi.fn(async () => []), promises: vi.fn(async () => []), reminders: vi.fn(async () => []), activity: vi.fn(async () => []),
      usage: vi.fn(async (range: string) => ({ range, people: [], agents: [line("other", 5)], pairs: [], pricesDate: "2026-12-01" })),
    });
    open(api);
    expect(await screen.findByTestId("managed-tasks-empty")).toHaveTextContent(t("tasks.empty"));
    expect(await screen.findByTestId("managed-promises-empty")).toBeInTheDocument();
    expect(screen.getByTestId("managed-reminders-empty")).toBeInTheDocument();
    expect(await screen.findByTestId("managed-activity-empty")).toHaveTextContent(t("activity.empty"));
    expect(await screen.findByTestId("managed-usage-empty")).toHaveTextContent(t("managed.work.usage.none", { name: "Dev" }));
    fireEvent.change(screen.getByTestId("managed-usage-range"), { target: { value: "7d" } });
    await waitFor(() => expect(api.usage).toHaveBeenLastCalledWith("7d"));
  });

  it("a failed load says so in each section instead of showing nothing", async () => {
    setup();
    const boom = async () => { throw new ApiError(500, "x"); };
    open(fakeApi({ tasks: vi.fn(boom), promises: vi.fn(boom), activity: vi.fn(boom), usage: vi.fn(boom) }));
    expect(await screen.findByTestId("managed-tasks-load-error")).toHaveTextContent(t("tasks.err.load"));
    expect(await screen.findByTestId("managed-plans-error")).toBeInTheDocument();
    expect(await screen.findByTestId("managed-activity-error")).toHaveTextContent(t("activity.loadError"));
    expect(await screen.findByTestId("managed-usage-error")).toBeInTheDocument();
  });
});
