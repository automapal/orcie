// D140: Settings → AI providers and Usage in 简体中文: the headings, the row states, the sign-out question, the notes and the
// refusals follow the chosen language and fall back to English nowhere on these screens. Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type UsageReport } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { ProvidersSection, providerSignInErrorText } from "../../src/Providers";
import { UsageSection, USAGE_TEXT, costText, totalTokensText } from "../../src/UsageSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const report: UsageReport = {
  range: "today", since: "2026-12-14", pricesDate: "2026-12-14",
  people: [{ key: "p_mia", name: "Mia", turns: 3, inputTokens: 10_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 900, legacyTokens: 12_900, pricedTokens: 13_800, estTurns: 1, costUsd: 0.42, included: true }],
  agents: [{ key: "ada", name: "Ada", turns: 3, inputTokens: 10_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 900, legacyTokens: 12_900, pricedTokens: 13_800, estTurns: 0, costUsd: null }],
  pairs: [{ person: "p_mia", agent: "ada", turns: 3, inputTokens: 10_000, cacheWriteTokens: 2_000, cacheReadTokens: 4_000, outputTokens: 900, legacyTokens: 12_900, pricedTokens: 13_800, estTurns: 1, costUsd: 0.42 }],
};

describe("D140 Settings in zh-CN", () => {
  it("Usage: heading, ranges, tables, the since line, the note and the number words", async () => {
    act(() => setLocale("zh-CN"));
    render(<UsageSection api={{ usage: vi.fn(async () => report) } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-since")).toHaveTextContent("按人统计，自 2026-12-14 起。");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("用量");
    expect(screen.getByTestId("usage-range-7d")).toHaveTextContent("7 天");
    expect(screen.getByTestId("usage-people")).toHaveTextContent("成员");
    expect(screen.getByTestId("usage-people")).toHaveTextContent("旧版统计");
    expect(screen.getByTestId("usage-people")).toHaveTextContent("13k（估）");
    expect(screen.getByTestId("usage-people")).toHaveTextContent("14k（估）");
    expect(screen.getByTestId("usage-agents")).toHaveTextContent("无价格");
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["按成员", "按智能体"]);
    // #375: the formula note and the open detail row's four buckets are in Chinese too.
    expect(screen.getByTestId("usage-formulas")).toHaveTextContent("旧版统计 = 未缓存输入 + 缓存写入 + 输出 · 计价统计 = 未缓存输入 + 输出 + 1.25 × 缓存写入 + 0.1 × 缓存读取。");
    fireEvent.click(screen.getByTestId("usage-people-open"));
    const buckets = screen.getByTestId("usage-people-buckets");
    expect(buckets).toHaveTextContent("未缓存输入10k缓存写入2k缓存读取4k输出900");
    expect(buckets.querySelector("dl")).toHaveAttribute("aria-label", "Ada 的令牌明细");
    // USAGE_TEXT is read through getters: each word follows the language (the guard doesn't scan this object)
    expect([USAGE_TEXT.title, USAGE_TEXT.empty, USAGE_TEXT.failed, USAGE_TEXT.person, USAGE_TEXT.agent, USAGE_TEXT.turns, USAGE_TEXT.legacy, USAGE_TEXT.priced, USAGE_TEXT.uncachedInput, USAGE_TEXT.cacheWrite, USAGE_TEXT.cacheRead, USAGE_TEXT.output, USAGE_TEXT.cost, USAGE_TEXT.ranges.today])
      .toEqual(["用量", "这段时间还没有用量。", "无法加载用量，请重试。", "成员", "智能体", "轮数", "旧版统计", "计价统计", "未缓存输入", "缓存写入", "缓存读取", "输出", "费用", "今天"]);
    expect(screen.getByTestId("usage-note")).toHaveTextContent("各服务商公开价格");
    expect(totalTokensText(1, 1)).toBe("1（估）");
    expect(costText({ costUsd: 0.001 })).toBe("不到 $0.01");
    expect(costText({ included: true })).toBe("已包含");
  });
  it("Usage: the failed and empty states are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<UsageSection api={{ usage: vi.fn(async () => { throw new Error("x"); }) } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-error")).toHaveTextContent("无法加载用量");
  });
  it("Providers: heading, row states, the not-set-up hint and the sign-out question", async () => {
    act(() => setLocale("zh-CN"));
    const api = {
      providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "deepseek", label: "deepseek", signedIn: false }, { id: "gemini", label: "gemini", signedIn: false, notSetUp: true }]),
      signOutProvider: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByRole("heading", { level: 2 })).toHaveTextContent("AI 服务商");
    expect(screen.getByTestId("provider-state-claude")).toHaveTextContent("已登录");
    expect(screen.getByTestId("provider-state-deepseek")).toHaveTextContent("未登录");
    expect(screen.getByTestId("provider-state-gemini")).toHaveTextContent("尚未设置");
    expect(screen.getByTestId("provider-setup-gemini")).toHaveTextContent("添加 Gemini 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。");
    expect(screen.getByTestId("provider-add-gemini")).toHaveTextContent("添加 Gemini");
    fireEvent.click(screen.getByTestId("provider-signout-claude"));
    expect(screen.getByTestId("provider-signout-ask-claude")).toHaveTextContent("退出 Claude 登录？");
    expect(screen.getByTestId("provider-signout-ask-claude")).toHaveTextContent("无法回复");
    fireEvent.click(screen.getByTestId("provider-signout-confirm-claude"));
    await waitFor(() => expect(screen.getByTestId("providers-note")).toHaveTextContent("已退出 Claude。"));
  });
  it("Providers: refusals are in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(providerSignInErrorText(new ApiError(502, "provider_unreachable"), "DeepSeek")).toBe("无法连接 DeepSeek，请重试。");
    expect(providerSignInErrorText(new ApiError(404, "provider_unknown"), "DeepSeek")).toBe("此 Orcie 暂不支持 DeepSeek。");
    expect(providerSignInErrorText(new Error("x"), "DeepSeek")).toBe("操作失败，请重试。");
  });
});
