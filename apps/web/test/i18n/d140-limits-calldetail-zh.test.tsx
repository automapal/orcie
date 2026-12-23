// D140 (#189): the Pause and daily limits dialog and a tool call's Input and output in 简体中文. English stays word for word.
// The agent's name, the tool's name and the call's input and output (untrusted text) are never translated. The guard in
// d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { LimitsDialog, limitsErrorText } from "../../src/LimitsDialog";
import { CallDetail, DetailLoader } from "../../src/CallDetail";
import { ApiError, normalizeLimits, type ActivityDetail } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const view = (over: Record<string, unknown> = {}) => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 1234, usedActions: 7, resetsAt: "2026-12-05T00:00:00.000Z", ...over })!;
const detail = (over: Partial<ActivityDetail> = {}): ActivityDetail => ({
  input: '{"query":"grinder"}', inputBytes: 19, inputTruncated: false, output: "one\ntwo", outputBytes: 7, outputTruncated: false, withheld: false, ...over,
});
const withLoader = (ui: ReactElement, d: ActivityDetail | undefined) => render(<DetailLoader.Provider value={async () => d}>{ui}</DetailLoader.Provider>);

describe("D140 limits dialog in zh-CN", () => {
  it("the title, state, usage, fields and buttons are in Chinese; the name stays as sent", async () => {
    act(() => setLocale("zh-CN"));
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={async () => view({ paused: true })} onClose={() => undefined} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("暂停和每日限额：Ada");
    expect(await screen.findByTestId("limits-state")).toHaveTextContent("Ada 正常工作中。限额在");
    expect(screen.getByTestId("limits-dialog")).toHaveTextContent("今日令牌：1,234 / 5,000,000");
    expect(screen.getByTestId("limits-dialog")).toHaveTextContent("今日操作：7 / 1,000");
    expect(screen.getByTestId("limits-tokens-bar")).toHaveAttribute("aria-label", "今日已用令牌");
    expect(screen.getByTestId("limits-tokens")).toHaveAttribute("placeholder", "默认 5,000,000");
    expect(screen.getByTestId("limits-dialog")).toHaveTextContent("每日操作限额（工具调用）");
    expect(screen.getByTestId("limits-save")).toHaveTextContent("保存限额");
    expect(screen.getByTestId("limits-close")).toHaveTextContent("关闭");
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "x" } });
    expect(screen.getByTestId("limits-invalid")).toHaveTextContent("请填写所示范围内的整数，或留空。");
    fireEvent.click(screen.getByTestId("limits-pause"));
    expect(await screen.findByTestId("limits-saved")).toHaveTextContent("Ada 已暂停。");
    expect(screen.getByTestId("limits-state")).toHaveTextContent("Ada 已暂停。在你恢复它之前");
    expect(screen.getByTestId("limits-pause")).toHaveTextContent("恢复这个智能体");
  });

  it("over a limit, a failed load and the refusals are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<LimitsDialog name="Ada" load={async () => view({ overLimit: "actions" })} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    expect(await screen.findByTestId("limits-state")).toHaveTextContent("Ada 已达到每日操作限额");
    unmount();
    render(<LimitsDialog name="Ada" load={async () => { throw new Error("x"); }} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    expect(await screen.findByTestId("limits-load-error")).toHaveTextContent("无法读取限额。");
    const texts = [new ApiError(400, "bad_limits"), new ApiError(404), new Error("x")].map(limitsErrorText);
    expect(new Set(texts).size).toBe(3);
    for (const x of texts) expect(x).toMatch(/[一-鿿]/);
  });
});

describe("D140 tool call detail in zh-CN", () => {
  it("the toggle, the trust line and the blocks are in Chinese; the tool name and the text stay as sent", async () => {
    act(() => setLocale("zh-CN"));
    const out = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    withLoader(<CallDetail id={1} tool="WebSearch" hasDetail tainted />, detail({ output: out, outputBytes: 40_000, outputTruncated: true }));
    expect(screen.getByTestId("call-detail-toggle")).toHaveTextContent("输入和输出");
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-detail-trust")).toHaveTextContent("来自不可信的网页内容");
    expect(screen.getByTestId("call-detail-toggle")).toHaveTextContent("隐藏输入和输出");
    expect(screen.getByText("WebSearch")).toBeInTheDocument();
    expect(screen.getByTestId("call-input")).toHaveTextContent('输入复制{ "query": "grinder" }');
    expect(screen.getByTestId("call-output-more")).toHaveTextContent("显示全部 12 行");
    expect(screen.getByTestId("call-output-cut")).toHaveTextContent("已截断到 16 KB；完整输出为 39 KB。");
  });

  it("withheld, not shown and nothing kept are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = withLoader(<CallDetail id={1} tool="vault" hasDetail tainted={false} />, detail({ withheld: true, output: null, outputBytes: 300, input: null, inputBytes: 0 }));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-output")).toHaveTextContent("输出 已隐藏：密码库的输出从不保存（300 字节）。");
    expect(screen.getByTestId("call-input")).toHaveTextContent("输入 没有记录");
    expect(screen.getByTestId("call-detail-trust")).toHaveTextContent("工具的输出，以纯文本显示。");
    unmount();
    withLoader(<CallDetail id={2} tool="Bash" hasDetail tainted={false} />, undefined);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect(await screen.findByTestId("call-detail-none")).toHaveTextContent("这次调用没有保留任何内容");
  });

  it("English is unchanged, word for word", async () => {
    withLoader(<CallDetail id={1} tool="vault" hasDetail tainted={false} />, detail({ withheld: true, output: null, outputBytes: 300, input: "x", inputBytes: 20_000, inputTruncated: true }));
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    expect((await screen.findByTestId("call-output")).textContent).toBe("Output Withheld: vault output is never kept (300 bytes).");
    expect(screen.getByTestId("call-input-cut").textContent).toBe("Cut at 16 KB; the full input was 20 KB.");
    render(<LimitsDialog name="Ada" load={async () => view({ overLimit: "tokens" })} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    expect(await screen.findByTestId("limits-state")).toHaveTextContent(/^Ada reached its daily token limit and is stopped until .+, or until you raise the limit\.$/);
    expect(screen.getByTestId("limits-dialog")).toHaveTextContent("Tokens today: 1,234 of 5,000,000");
    expect(limitsErrorText(new ApiError(400, "bad_limits"))).toBe("Limits must be whole numbers inside the range shown, or blank for the default.");
  });
});
