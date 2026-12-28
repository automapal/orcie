// D140 (#189): the Audit log and its Tool calls tab in 简体中文. English stays word for word. Agent names, room titles, tool
// names, unknown kinds and the server's detail text are never translated. The guard in d140-i18n.test.tsx (CONVERTED) fails on
// new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { normalizeActivity, type Api } from "../../src/api";
import { ActivityFeed, duration, stateWords } from "../../src/ActivityFeed";
import { AuditPage, auditWords, detailWords } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const entry = (id: number, kind: string, over: Partial<AuditEntry> = {}): AuditEntry => ({ id, at: "2026-12-04T10:00:00Z", kind, detail: "", ...over });
const entries = [entry(3, "agent.laid_off", { agentId: "w1" }), entry(2, "agent.profile_changed", { detail: "fields: role, org.team" }), entry(1, "vault.granted", { detail: "github.com" })];
const page = (toolCalls?: ReactElement) => render(<AuditPage api={{ audit: async () => entries } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined}
  agentName={(id) => (id === "w1" ? "Writer" : undefined)} conversationTitle={() => undefined} toolCalls={toolCalls} />);
const call = (over: Record<string, unknown> = {}) => ({ id: 1, agentId: "echo", conversationId: "dm-echo", tool: "Bash", summary: "ls", startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:00:01.500Z", ok: false, reason: "refused", ...over });
const feed = () => <ActivityFeed api={{ activity: async () => normalizeActivity([call()]) } as unknown as Api} agents={[{ id: "echo", name: "echo" }]}
  conversationTitle={() => undefined} isWorking={() => false} onOpenConversation={() => undefined} onSignedOut={() => undefined} />;

describe("D140 Audit log in zh-CN", () => {
  it("the page, tabs, filters and rows are in Chinese; names, unknown kinds and server detail stay as sent", async () => {
    act(() => setLocale("zh-CN"));
    page(<p>feed</p>);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("审计日志");
    expect(screen.getByTestId("audit-page")).toHaveAttribute("aria-label", "审计日志");
    expect(screen.getByRole("tablist")).toHaveAttribute("aria-label", "审计日志视图");
    expect(screen.getByTestId("audit-tab-changes")).toHaveTextContent("更改");
    expect(screen.getByTestId("audit-tab-calls")).toHaveTextContent("工具调用");
    expect(screen.getByRole("combobox", { name: "显示" })).toBe(screen.getByTestId("audit-filter")); // #480 [automapal-orcie-fe-2]: the Show label names the drop-down
    expect([...screen.getByTestId("audit-filter").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["全部", "智能体", "HR 与聘用", "房间", "被拒绝的工具", "成员", "登录会话", "两步验证", "Google 登录", "浏览器", "模型调用", "密码", "代码托管", "任务", "请求", "文件", "外部智能体", "云端"]); // #1007 [automapal-orcie-be-2]
    const rows = await screen.findAllByTestId("audit-row");
    expect(rows[0]).toHaveTextContent("智能体已解雇 · Writer");
    expect(within(rows[1]!).getByText("已更改：职位、团队")).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent("vault.granted");
    expect(rows[2]).toHaveTextContent("github.com");
  });

  it("an empty log says so in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<AuditPage api={{ audit: async () => [] } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);
    expect(await screen.findByTestId("audit-empty")).toHaveTextContent("这里还没有任何记录。");
  });

  it("the Tool calls tab: intro, agent picker, state, reason and time taken are in Chinese; the tool name is not", async () => {
    act(() => setLocale("zh-CN"));
    render(feed());
    const row = await screen.findByTestId("activity-row");
    expect(within(row).getByText("Bash")).toBeInTheDocument();
    expect(screen.getByTestId("activity-state")).toHaveTextContent("被拒绝：这个智能体不允许使用 · 1.5 秒");
    expect(screen.getByTestId("activity-feed")).toHaveTextContent("调用记录保留 30 天。");
    expect(within(screen.getByTestId("activity-agent")).getByRole("option", { name: "所有智能体" })).toBeInTheDocument();
    expect(stateWords("interrupted", undefined)).toBe("已中断");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:05:00Z")).toBe("5 分钟");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:00:00.050Z")).toBe("不到 0.1 秒");
  });

  it("English is unchanged, word for word", async () => {
    page(feed());
    expect(screen.getByTestId("audit-tab-changes")).toHaveTextContent("Changes");
    expect([...screen.getByTestId("audit-filter").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Everything", "Agents", "HR and hiring", "Rooms", "Refused tools", "People", "Sessions", "Two-factor", "Google sign-in", "Browser", "Model calls", "Passwords", "Code host", "Tasks", "Requests", "Files", "External agents", "Cloud"]); // #1007 [automapal-orcie-be-2]
    expect(await screen.findAllByTestId("audit-row")).toHaveLength(3);
    expect(auditWords("agent.laid_off")).toBe("Agent laid off");
    expect(auditWords("constructor")).toBe("constructor");
    expect(detailWords("agent.profile_changed", "fields: role, org.team, web=true, toString")).toBe("Changed: role, team, web access on, another setting"); // #402 [automapal-orcie-fe-3]
    expect(detailWords("agent.profile_changed", "fields: none")).toBe("Nothing changed");
    fireEvent.click(screen.getByTestId("audit-tab-calls"));
    expect(await screen.findByTestId("activity-state")).toHaveTextContent("refused: not allowed for this agent · 1.5 s");
    expect(screen.getByTestId("activity-feed")).toHaveTextContent("Every tool call an agent made, newest first: the tool, a short summary, how long it took and how it ended. Tool output is never kept. Calls are kept for 30 days.");
    expect(duration("2026-12-04T10:00:00Z", "2026-12-04T10:00:30Z")).toBe("30 s");
  });
});
