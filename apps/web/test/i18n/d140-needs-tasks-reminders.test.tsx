// D140: Needs you, Tasks and Reminders read in Chinese when the language is zh-CN; agent text stays as written, as text.
// Author: automapal-frontend-dev.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { NeedsPage, answerWords, needsErrorText } from "../../src/NeedsPage";
import { TasksPage, taskLabel } from "../../src/TasksPage";
import { RemindersPage, when } from "../../src/RemindersPage";
import { ApiError, normalizePromises, normalizeReminders, normalizeRequests, normalizeTasks, type Api } from "../../src/api";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const req = (over: Record<string, unknown> = {}) => ({ id: 7, agentId: "ada", conversationId: "dm-ada", kind: "decision", state: "open", urgency: "normal", title: "Which DB?", createdAt: "2026-12-04T10:00:00Z", options: ["Postgres", "SQLite"], ...over });
const task = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", source: "agent", state: "queued", attempts: 0, dueAt: "2026-12-04T12:00:00Z", title: `title ${id}`, text: "", held: false, cancelled: false, createdAt: "2026-12-04T10:00:00Z", updatedAt: "2026-12-04T10:00:00Z", ...over });
const rem = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", note: `note ${id}`, dueAt: "2026-12-04T12:00:00Z", createdAt: "2026-12-04T10:00:00Z", state: "pending", ...over });
const pro = (id: string, over: Record<string, unknown> = {}) => ({ id, agentId: "echo", text: `promise ${id}`, createdAt: "2026-12-04T10:00:00Z", state: "open", overdue: false, ...over });

describe("D140 Needs you in Chinese", () => {
  it("shows the page, a tainted approval and a decision in Chinese, with the agent's words unchanged", async () => {
    act(() => setLocale("zh-CN"));
    const requests = vi.fn(async () => ({
      requests: normalizeRequests([req({ id: 8, kind: "approval", action: "<b>deploy</b>", tainted: true, options: undefined }), req()]), openCount: 2,
    }));
    render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} onBack={() => undefined} />);
    const cards = await screen.findAllByTestId("request-card");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("待你处理");
    expect(screen.getByTestId("needs-page")).toHaveAttribute("aria-label", "待你处理");
    expect(screen.getByTestId("back")).toHaveAttribute("aria-label", "返回对话");
    expect(screen.getAllByTestId("needs-tab").map((b) => b.textContent)).toEqual(["待处理", "已稍后提醒", "供你知悉", "已完成"]);
    expect(cards[0]).toHaveTextContent("请求审批");
    expect(screen.getByTestId("request-action").textContent).toBe("<b>deploy</b>");
    expect(screen.getByTestId("request-tainted")).toHaveTextContent("这是在处理成员消息或网页时提出的");
    const [approve, deny] = cards[0]!.querySelectorAll("[data-testid=request-option]");
    expect(approve).toHaveTextContent("批准");
    expect(deny).toHaveTextContent("拒绝");
    fireEvent.click(approve!);
    expect(approve).toHaveTextContent("仍然批准");
    expect(cards[1]).toHaveTextContent("Which DB?");
    expect(cards[1]).toHaveTextContent("请你选择");
    expect(cards[1]!.querySelector("[data-testid=request-text]")).toHaveAttribute("placeholder", "或用你自己的话回答");
    expect(cards[1]!.querySelector("[data-testid=request-send]")).toHaveTextContent("发送");
    expect(cards[1]!.querySelector("[data-testid=request-dismiss]")).toHaveTextContent("忽略");
  });
  it("answers and errors read in the current language", () => {
    act(() => setLocale("zh-CN"));
    expect(answerWords(normalizeRequests([req({ state: "answered", answer: { option: 0 } })])[0]!)).toBe("你选择了第 1 项：Postgres");
    expect(answerWords({ ...normalizeRequests([req({ state: "answered", answer: { option: 1 } })])[0]!, options: undefined })).toBe("你选择了第 2 项"); // #645 [automapal-orcie-fe-3]
    expect(answerWords(normalizeRequests([req({ kind: "approval", state: "answered", answer: { option: 1 } })])[0]!)).toBe("你已拒绝");
    expect(needsErrorText(new ApiError(409, "x"))).toBe("该请求已被回答或已关闭。");
    act(() => setLocale("en"));
    expect(needsErrorText(new Error("x"))).toBe("Something went wrong. Try again.");
  });
  it("the empty page says nothing needs you, in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<NeedsPage api={{ promises: async () => [], requests: async () => ({ requests: [], openCount: 0 }) } as unknown as Api} agents={[]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
    expect(await screen.findByTestId("needs-empty")).toHaveTextContent("目前没有需要你处理的事。");
  });
});

describe("D140 Tasks in Chinese", () => {
  it("shows the filters, states and buttons in Chinese, task text as written", async () => {
    act(() => setLocale("zh-CN"));
    const api = { tasks: vi.fn(async () => normalizeTasks([task("t1", { held: true, title: "Ship <i>it</i>" }), task("t2", { state: "blocked", attempts: 2, result: "out of disk" })])), taskAction: vi.fn(), addTask: vi.fn() };
    render(<TasksPage api={api as unknown as Api} agents={[{ id: "echo", name: "Echo" }]} onSignedOut={() => undefined} />);
    const rows = await waitFor(() => { const r = screen.getAllByTestId("task-row"); expect(r).toHaveLength(2); return r; });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("任务");
    expect(rows[0]).toHaveTextContent("Ship <i>it</i>");
    expect(rows[0]).toHaveTextContent("等待你的审批");
    expect(rows[0]!.querySelector("[data-testid=task-approve]")).toHaveTextContent("批准");
    expect(rows[1]).toHaveTextContent("受阻");
    expect(rows[1]).toHaveTextContent("第 2 次尝试");
    expect(screen.getByTestId("task-result")).toHaveTextContent("结果：out of disk");
    expect(rows[1]!.querySelector("[data-testid=task-retry]")).toHaveTextContent("重试");
    expect(screen.getByTestId("tasks-agent")).toHaveTextContent("所有智能体");
    fireEvent.click(screen.getByTestId("task-add-open"));
    expect(screen.getByTestId("task-add-form")).toHaveTextContent("添加任务");
    expect(screen.getByTestId("task-add-cancel")).toHaveTextContent("取消");
    expect(taskLabel(normalizeTasks([task("t3", { cancelled: true })])[0]!)).toBe("已取消");
  });
});

describe("D140 Reminders and promises in Chinese", () => {
  it("shows the page, counts and states in Chinese, notes as written", async () => {
    act(() => setLocale("zh-CN"));
    const api = {
      reminders: vi.fn(async () => normalizeReminders([rem("r1", { note: "call <Bob>" })])),
      promises: vi.fn(async () => normalizePromises([pro("p1", { overdue: true, dueAt: "2026-12-04T09:00:00Z" }), pro("p2")])),
      cancelReminder: vi.fn(),
    };
    render(<RemindersPage api={api as unknown as Api} agents={[{ id: "echo", name: "Echo" }]} onPickAgent={() => undefined} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("promise-row")).toHaveLength(2));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("提醒和承诺");
    expect(screen.getByTestId("overdue-count")).toHaveTextContent("1 个逾期");
    expect(screen.getAllByTestId("promise-row")[0]).toHaveTextContent("原定截止");
    expect(screen.getAllByTestId("promise-row")[1]).toHaveTextContent("无截止日期");
    expect(screen.getByTestId("reminder-row")).toHaveTextContent("call <Bob>");
    fireEvent.click(screen.getByTestId("reminder-cancel"));
    expect(screen.getByTestId("reminder-cancel-confirm")).toHaveTextContent("取消它");
    expect(screen.getByTestId("reminder-cancel-keep")).toHaveTextContent("保留");
  });
  it("says when in Chinese", () => {
    act(() => setLocale("zh-CN"));
    const now = Date.parse("2026-12-04T10:00:00Z");
    expect(when("2026-12-04T12:00:00Z", now)).toBe("2 小时后");
    expect(when("2026-12-04T09:55:00Z", now)).toBe("5 分钟前");
    expect(when("2026-12-04T10:00:10Z", now)).toBe("不到一分钟后");
  });
});
