// D140 (#189): the browser panel and the browser help notice in 简体中文. English stays word for word. The agent's name, the
// page's title and host, and the agent's help reason (untrusted text) are never translated. The guard in d140-i18n.test.tsx
// (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserPanel, whyWords, type BrowserPanelProps } from "../../src/browser/BrowserPanel";
import { BrowserHelpNotice } from "../../src/browser/HelpNotice";
import type { LiveDeps } from "../../src/browser/live";
import { ApiError } from "../../src/api";
import type { BrowserView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const T0 = "2026-12-05T10:00:00.000Z";
const view = (o: Partial<BrowserView> = {}): BrowserView => ({ agentId: "a_1", running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "example.com", title: "Sign in", ...o });
const LIVE: LiveDeps = { loadRfb: () => new Promise(() => undefined), openSocket: () => { throw new Error("unused"); } };
function setup(first: BrowserView, o: Partial<BrowserPanelProps> = {}) {
  const api = {
    browserView: vi.fn(async () => first),
    browserTake: vi.fn(async () => view({ holder: "owner" })),
    browserRelease: vi.fn(async () => view()),
    browserRestart: vi.fn(async () => view()),
    browserType: vi.fn(async () => { throw new ApiError(409, "not_holding"); }),
    browserDownloads: vi.fn(async () => ({ files: [] as { name: string; size: number; savedAt: string }[], maxMb: 100 })),
    browserClearDownloads: vi.fn(async () => undefined),
    setBrowserDownloadCap: vi.fn(async (n: number) => n),
  };
  render(<BrowserPanel api={api} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined} quietMs={60_000} liveDeps={LIVE} {...o} />);
  return api;
}

describe("D140 browser panel in zh-CN", () => {
  it("the head, the help line and the agent's controls are in Chinese; name, title and host stay as sent", async () => {
    act(() => setLocale("zh-CN"));
    setup(view({ helpPending: true, helpReason: "Please sign in to example.com" }));
    await waitFor(() => expect(screen.getByTestId("browser-holder")).toHaveTextContent("Ada 需要你的帮助"));
    expect(screen.getByTestId("browser-panel")).toHaveAttribute("aria-label", "Ada 的浏览器");
    expect(screen.getByTestId("browser-page")).toHaveTextContent("Sign in · example.com");
    expect(screen.getByTestId("browser-mode")).toHaveTextContent("正在连接");
    expect(screen.getByTestId("browser-help")).toHaveTextContent("Ada 请求你的帮助。Please sign in to example.com");
    expect(screen.getByTestId("browser-take")).toHaveTextContent("接管控制");
    expect(screen.getByTestId("browser-restart-ask")).toHaveTextContent("重启浏览器");
    expect(screen.getByTestId("browser-close")).toHaveAttribute("aria-label", "关闭浏览器画面");
    expect(screen.getByTestId("browser-close")).toHaveAttribute("title", "关闭（Ada 的浏览器会保留）");
    expect(screen.getByTestId("browser-move")).toHaveAttribute("title", "拖动以移动");
    fireEvent.click(screen.getByTestId("browser-restart-ask"));
    expect(screen.getByText("要重启吗？打开的页面会关闭；登录状态会保留。")).toBeInTheDocument();
    expect(screen.getByTestId("browser-restart-now")).toHaveTextContent("重启");
  });

  it("the owner's controls and a refusal are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup(view({ holder: "owner" }));
    await waitFor(() => expect(screen.getByTestId("browser-holder")).toHaveTextContent("你正在控制"));
    expect(screen.getByTestId("browser-type-text")).toHaveAttribute("placeholder", "输入到当前焦点所在的输入框");
    expect(screen.getByTestId("browser-type-send")).toHaveTextContent("输入");
    expect(screen.getByTestId("browser-release-note-label")).toHaveTextContent("给 Ada 的备注（可选）");
    expect(screen.getByTestId("browser-release")).toHaveTextContent("交还控制");
    fireEvent.change(screen.getByTestId("browser-type-text"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("browser-type-send"));
    expect(await screen.findByTestId("browser-error")).toHaveTextContent("请先接管控制。");
  });

  it("the help reason is hidden in Chinese when the agent had read a web page", async () => {
    act(() => setLocale("zh-CN"));
    setup(view({ helpPending: true }));
    expect(await screen.findByTestId("browser-help-hidden")).toHaveTextContent("它没有给出原因：它已经读过网页");
  });

  it("a live view that can't load falls back with its reason in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup(view(), { liveDeps: { loadRfb: async () => { throw new Error("no novnc"); }, openSocket: () => { throw new Error("unused"); } } });
    expect(await screen.findByTestId("browser-live-off")).toHaveTextContent("实时画面不可用（实时画面无法加载）。每 ");
  });

  it("every live-view fallback code has its own Chinese words", () => {
    act(() => setLocale("zh-CN"));
    expect(whyWords("noAnswer")).toBe("10 秒内没有响应");
    expect(whyWords("dropped")).toBe("实时画面已断开");
    const codes = ["load", "connect", "start", "noAnswer", "noPicture", "refused", "closed", "dropped"] as const;
    const words = codes.map(whyWords);
    expect(new Set(words).size).toBe(codes.length);
    for (const w of words) expect(w).toMatch(/[一-鿿]/);
  });

  it("the help notice is in Chinese; the agent's reason stays as sent", () => {
    act(() => setLocale("zh-CN"));
    render(<BrowserHelpNotice asks={[{ id: "a_1", name: "Ada", reason: "CAPTCHA" }, { id: "a_2", name: "Bo" }]} onOpen={() => undefined} />);
    expect(screen.getByTestId("browser-help-ask-a_1")).toHaveTextContent("Ada 需要你在它的浏览器中帮忙。CAPTCHA");
    expect(screen.getByTestId("browser-help-open-a_1")).toHaveTextContent("打开 Ada 的浏览器");
    expect(screen.getByTestId("browser-help-open-a_1")).toHaveAttribute("aria-label", "打开 Ada 的浏览器去帮忙");
    expect(screen.getByTestId("browser-help-ask-hidden")).toHaveTextContent("它没有给出原因");
  });

  it("English is unchanged, word for word", async () => {
    setup(view({ helpPending: true }));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada needs your help"));
    expect(screen.getByTestId("browser-help").textContent).toBe("Ada asks for your help.It gave no reason: it had already read a web page, so the reason could have come from that page.");
    expect(screen.getByTestId("browser-close")).toHaveAttribute("title", "Close (Ada keeps its browser)");
    expect(screen.getByTestId("browser-take").textContent).toBe("Take control");
    expect(whyWords("noAnswer")).toBe("no answer in 10 seconds");
    expect(whyWords("noPicture")).toBe("no picture 8 seconds after connecting");
    render(<BrowserHelpNotice asks={[{ id: "a_2", name: "Bo" }]} onOpen={() => undefined} />);
    expect(screen.getByTestId("browser-help-open-a_2")).toHaveAttribute("aria-label", "Open Bo's browser to help");
    expect(screen.getByTestId("browser-help-ask-a_2")).toHaveTextContent("Bo needs your help in its browser.");
  });
});
