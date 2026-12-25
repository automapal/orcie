// D140 (#189): the quick switcher, a chat's relaxed bar, the new-device notices, the live activity row and a code block's
// Copy in 简体中文. English stays word for word. Names, room titles, tool names, summaries and message text are never
// translated. The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { QuickSwitcher } from "../../src/QuickSwitcher";
import { RELAXED_CHAT_TEXT, RelaxedChatBar, relaxedLine } from "../../src/RelaxedChat";
import { NOTICE_TEXT, SecurityNotices } from "../../src/SecurityNotices";
import { ActivityRow } from "../../src/ActivityRow";
import { MessageText } from "../../src/MessageText";
import { setLocale } from "../../src/i18n";

afterEach(() => { vi.useRealTimers(); act(() => setLocale("en")); localStorage.clear(); });
const items = [
  { key: "r1", kind: "room" as const, label: "launch", run: () => undefined },
  { key: "a1", kind: "agent" as const, label: "Ada", sub: "Writer", run: () => undefined },
];
const T0 = "2026-12-05T10:00:00.000Z";
// A fixed "now" for the running clock, so a slow machine can't push the elapsed time past the expected minute/seconds.
const NOW = Date.parse("2026-12-05T10:02:00.000Z");
const working = [{ agentId: "ada", name: "Ada", calls: [
  { id: "c1", tool: "Bash", summary: "ls", startedAt: T0, endedAt: "2026-12-05T10:00:02.000Z", done: true, ok: false, reason: "refused" as const },
  { id: "c2", tool: "WebSearch", summary: "grinder", startedAt: T0, done: false, seenAt: NOW - 65_000 },
] }];
const noticeApi = () => ({
  notices: vi.fn(async () => [{ id: 1, action: "room_granted", room: "launch", roomId: "r1", person: "Bo", device: "Firefox on Linux", deviceId: "sess_abcdefghijklmnop", createdAt: T0 }]),
  dismissNotice: vi.fn(async () => { throw new ApiError(500); }),
  sessions: vi.fn(async () => [{ id: "sess_currentcurrentcu", current: true }]),
  revokeSession: vi.fn(async () => undefined),
  browserClearDownloads: vi.fn(async () => undefined),
}) as unknown as Pick<Api, "notices" | "dismissNotice" | "sessions" | "revokeSession" | "browserClearDownloads">;

describe("D140 small screens in zh-CN", () => {
  it("the quick switcher: label, placeholder, kinds, empty line and help; names stay as sent", () => {
    act(() => setLocale("zh-CN"));
    render(<QuickSwitcher items={items} onClose={() => undefined} />);
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-label", "跳转到");
    expect(screen.getByTestId("quick-switch-input")).toHaveAttribute("placeholder", "跳转到房间、智能体、成员或页面");
    expect(screen.getAllByTestId("quick-switch-option").map((o) => o.textContent)).toEqual(["#launch，房间", "AAda，Writer，智能体"]); // visually hidden "，" between parts (#232) [automapal-orcie-fe-4]
    expect(screen.getByRole("dialog")).toHaveTextContent("↑↓ 移动 · Enter 打开 · Esc 关闭");
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "zzz" } });
    expect(screen.getByRole("dialog")).toHaveTextContent("没有与“zzz”匹配的结果。");
  });

  it("the relaxed bar, its choices and a refusal are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<RelaxedChatBar relaxed={{ mode: "off", effective: false }} canChange onSet={async () => { throw new ApiError(403, "first_owner_only"); }} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("chat-relaxed-state")).toHaveTextContent("这里始终受防护，无论这个 Orcie 的宽松模式如何。 更改");
    fireEvent.click(screen.getByTestId("chat-relaxed-change"));
    expect(screen.getByTestId("chat-relaxed-pick")).toHaveTextContent("这个对话的宽松模式");
    expect(screen.getByTestId("chat-relaxed-pick")).toHaveTextContent("跟随这个 Orcie 的设置");
    fireEvent.click(screen.getByTestId("chat-relaxed-on"));
    fireEvent.click(screen.getByTestId("chat-relaxed-save"));
    expect(screen.getByTestId("chat-relaxed-confirm-yes")).toHaveTextContent("放宽这个对话");
    fireEvent.click(screen.getByTestId("chat-relaxed-confirm-yes"));
    expect(await screen.findByTestId("chat-relaxed-error")).toHaveTextContent("只有这个 Orcie 的第一位所有者可以更改。");
    expect(relaxedLine({ mode: "on", effective: true })).toBe("这里已放宽：这个对话中的智能体以更少的防护工作。");
  });

  it("the new-device notices: heading and buttons are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<SecurityNotices api={noticeApi()} changes={0} rooms={[{ id: "r1" }]} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("新设备");
    expect(screen.getByTestId("notices")).toHaveAccessibleName("新设备"); // #212: named by its heading
    expect(await screen.findByTestId("notice-sign-out")).toHaveTextContent("让那台设备退出登录");
    expect(screen.getByTestId("notice-room")).toHaveTextContent("打开房间");
    fireEvent.click(screen.getByTestId("notice-dismiss"));
    expect(await screen.findByTestId("notice-error")).toHaveTextContent("请再试一次");
  });

  it("the activity row: running, the clock, the count and each call's end are in Chinese; tool names stay", () => {
    vi.useFakeTimers({ now: NOW });
    act(() => setLocale("zh-CN"));
    render(<ActivityRow working={working} tickMs={60_000} />);
    expect(screen.getByTestId("activity-row")).toHaveTextContent("Ada WebSearch");
    expect(screen.getByTestId("activity-elapsed")).toHaveTextContent("深入探索 1分05秒…");
    expect(screen.getByTestId("activity-turn")).toHaveTextContent(/^2 次工具调用 · 1 次失败/);
    expect(screen.getByTestId("activity-turn")).toHaveAttribute("title", "显示每次工具调用");
    expect(screen.getAllByTestId("activity-call")[0]).toHaveTextContent("Bash ls · 被拒绝：这个智能体不允许使用 · 2.0 秒");
  });

  it("a code block's Copy is in Chinese; the code stays as written", () => {
    act(() => setLocale("zh-CN"));
    render(<MessageText text={"```\necho hi\n```"} />);
    expect(screen.getByTestId("code-copy")).toHaveTextContent("复制");
    expect(screen.getByTestId("code-copy")).toHaveAttribute("aria-label", "复制代码");
    expect(screen.getByText("echo hi")).toBeInTheDocument();
  });

  it("English is unchanged, word for word", async () => {
    render(<ActivityRow working={[{ agentId: "bo", name: "Bo", calls: [working[0]!.calls[0]!] }]} />);
    expect(screen.getByTestId("activity-row")).toHaveTextContent("Bo is thinking…");
    expect(screen.getByTestId("activity-turn")).toHaveTextContent(/^1 tool call · 1 failed · /);
    render(<QuickSwitcher items={items} onClose={() => undefined} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("↑↓ to move · Enter to open · Esc to close");
    expect(RELAXED_CHAT_TEXT.modes.default).toBe("Follow this Orcie's setting");
    expect(RELAXED_CHAT_TEXT.needs2fa).toBe("Making a chat relaxed needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.");
    expect(NOTICE_TEXT.thisDevice).toBe("That's the device you're using now.");
    expect(NOTICE_TEXT.failed).toBe("That didn't work. Try again.");
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
  });
});
