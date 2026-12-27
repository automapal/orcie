// D140 (#189): the ChatGPT, Claude-token and Gemini sign-in cards on Settings → AI providers in 简体中文, English unchanged.
// Author: automapal-orcie-fe-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { CLAUDE_TOKEN_HINT } from "../../src/contract";
import { ClaudeTokenSignIn, GeminiSignIn, ProvidersSection, providerSignInErrorText } from "../../src/Providers";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const HAN = /[一-鿿]/;
const START = { id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345", expiresAt: Date.now() + 15 * 60_000 };
const openaiApi = () => ({
  providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false }]),
  startProviderSignIn: vi.fn(async () => START),
  providerSignInStatus: vi.fn(async () => "waiting"),
  cancelProviderSignIn: vi.fn(async () => undefined),
}) as unknown as Api;
const noop = () => undefined;

describe("D140 provider sign-in cards in zh-CN", () => {
  it("ChatGPT: the button, the privacy line and the whole code flow", async () => {
    act(() => setLocale("zh-CN"));
    render(<ProvidersSection api={openaiApi()} onSignedOut={noop} />);
    expect(await screen.findByTestId("provider-signin-openai")).toHaveTextContent("用 ChatGPT 登录");
    expect(screen.getByTestId("provider-openai")).toHaveTextContent("使用你的 ChatGPT 套餐");
    fireEvent.click(screen.getByTestId("provider-signin-openai"));
    const flow = await screen.findByTestId("provider-signin-flow-openai");
    expect(flow).toHaveTextContent("用这个一次性验证码登录 OpenAI");
    expect(screen.getByTestId("provider-signin-code-openai")).toHaveTextContent("验证码已隐藏"); // #218: sr-only text, not a name on a <code> [automapal-orcie-fe]
    expect(screen.getByTestId("provider-signin-show-openai")).toHaveTextContent("显示验证码");
    expect(screen.getByTestId("provider-signin-go-openai")).toHaveTextContent("复制验证码并打开 OpenAI");
    expect(flow).toHaveTextContent("这张卡片会自动显示已登录");
    expect(screen.getByTestId("provider-signin-link-openai")).toHaveTextContent("auth.openai.com/codex/device"); // the link stays inside the sentence
    expect(screen.getByTestId("provider-signin-copy-openai")).toHaveTextContent("复制验证码");
    expect(screen.getByTestId("provider-signin-waiting-openai")).toHaveTextContent("正在等待 OpenAI");
    expect(screen.getByTestId("provider-signin-cancel-openai")).toHaveTextContent("取消");
    for (const en of ["one-time code", "Show code", "Copy code", "Waiting for OpenAI", "Come back here", "On another device"]) expect(flow).not.toHaveTextContent(en);
  });
  it("Claude: the closed card, the open card and a pasted non-token", async () => {
    act(() => setLocale("zh-CN"));
    const api = { saveClaudeToken: vi.fn() } as unknown as Api;
    const { unmount } = render(<ClaudeTokenSignIn api={api} onSignedIn={noop} onSignedOut={noop} />);
    expect(screen.getByTestId("claude-signin-open")).toHaveTextContent("登录 Claude");
    expect(screen.getByTestId("provider-hint-claude")).toHaveTextContent("或者，在运行 Orcie 的电脑上运行 orcie provider signin claude（服务器安装：sudo orcie provider signin claude）。");
    fireEvent.click(screen.getByTestId("claude-signin-open"));
    const card = screen.getByTestId("claude-signin-card");
    expect(screen.getByLabelText("Claude 登录令牌")).toBeInTheDocument();
    expect(screen.getByTestId("claude-token-save")).toHaveTextContent("登录");
    expect(screen.getByTestId("claude-token-cancel")).toHaveTextContent("取消");
    expect(card).toHaveTextContent("这个令牌使用你的 Claude 套餐");
    fireEvent.change(screen.getByTestId("claude-token"), { target: { value: "not-a-token" } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    expect(await screen.findByTestId("claude-signin-error")).toHaveTextContent("这不是 Claude 登录令牌");
    expect(api.saveClaudeToken).not.toHaveBeenCalled();
    unmount();
  });
  it("Gemini: the start card, the code card and its refusals", async () => {
    act(() => setLocale("zh-CN"));
    const api = { geminiSignInStart: vi.fn(async () => "https://accounts.google.com/o/oauth2/auth?x=1"), geminiSignInFinish: vi.fn(async () => { throw new ApiError(400, "bad_code"); }), geminiSignInCancel: vi.fn() } as unknown as Api;
    render(<GeminiSignIn api={api} onSignedIn={noop} onSignedOut={noop} />);
    expect(screen.getByTestId("gemini-signin-start")).toHaveTextContent("用 Google 登录");
    expect(screen.getByTestId("provider-hint-gemini")).toHaveTextContent("orcie provider signin gemini");
    expect(screen.getByTestId("provider-hint-gemini")).toHaveTextContent("或者");
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    const card = await screen.findByTestId("gemini-signin-card");
    expect(screen.getByTestId("gemini-signin-open")).toHaveTextContent("打开 Google 登录页");
    expect(card).toHaveTextContent("并用你使用 Gemini 的 Google 账号登录");
    expect(screen.getByLabelText("Google 提供的验证码")).toBeInTheDocument();
    expect(card).toHaveTextContent("十分钟后过期");
    fireEvent.change(screen.getByTestId("gemini-code"), { target: { value: "4/abc" } });
    fireEvent.click(screen.getByTestId("gemini-code-save"));
    expect(await screen.findByTestId("gemini-signin-error")).toHaveTextContent("这个验证码无效");
  });
  it("every sign-in refusal is Chinese, and distinct", () => {
    act(() => setLocale("zh-CN"));
    const codes = ["token_invalid", "bad_request", "device_code_unavailable", "provider_unreachable", "sign_in_not_here", "provider_unknown"];
    const texts = [...codes.map((c) => providerSignInErrorText(new ApiError(400, c), "Claude")), providerSignInErrorText(new Error("x"), "Claude")];
    expect(new Set(texts).size).toBe(texts.length);
    for (const x of texts) expect(x).toMatch(HAN);
    for (const k of ["chatgpt.expired", "chatgpt.denied", "chatgpt.ended", "chatgpt.elsewhere", "gemini.err.noFlow", "gemini.err.badCode", "gemini.err.exchangeFailed", "gemini.err.noProject"] as const)
      expect(t(`settings.providers.${k}`, { name: "OpenAI" })).toMatch(HAN);
  });
  it("English is word for word what it was, and the token refusal still matches the contract's hint", () => {
    expect(providerSignInErrorText(new ApiError(400, "token_invalid"), "Claude")).toBe(`That isn't a Claude sign-in token. ${CLAUDE_TOKEN_HINT.replace(/`/g, "")}`);
    expect(providerSignInErrorText(new ApiError(400, "bad_request"), "Claude")).toBe("That token is too long. Copy it again, then paste.");
    expect(t("settings.providers.chatgpt.denied", { name: "OpenAI" })).toBe("OpenAI didn't allow the sign-in. Start again if you want to retry.");
  });
});
