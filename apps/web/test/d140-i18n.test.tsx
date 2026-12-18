// D140 (owner, the China demo): the t() core, the catalogs, the language picker, and the guard against new hard-coded words in
// converted components. Author: automapal-frontend-dev.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogs, getLocale, guessLocale, LOCALES, setLocale, t, type TKey } from "../src/i18n";
import { CONVERTED } from "../src/i18n/converted";
import { SignedOut } from "../src/SignedOut";
import { ApiError, type Api } from "../src/api";
import { PASSWORD_TEXT, passwordErrorText } from "../src/Password";
import { GetStarted } from "../src/GetStarted";
import { MessageBox } from "../src/MessageBox";
import { TypingIndicator } from "../src/TypingIndicator";
import { PendingItem } from "../src/MessagePane";
import { composerPlaceholder } from "../src/App";
import type { Pending } from "../src/outbox";
import { MessageItem } from "../src/MessageItem";
import { headingFor } from "../src/timeline";
import { noticeActionLabel } from "../src/noticeActions";
import type { ConversationView, MessageView, PauseState } from "../src/contract";
import { ChatHeader } from "../src/ChatHeader";
import { AgentMenu, type AgentMenuActions } from "../src/AgentMenu";
import { Sidebar } from "../src/Sidebar";
import { SECTION_TEXT } from "../src/SettingsPage";
import { cloudLine, signedInLine } from "../src/account";
import { PauseBanner, PauseButton } from "../src/PauseControls";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const texts = (e: unknown): string[] => (typeof e === "string" ? [e] : Object.values(e as Record<string, string>));

describe("D140 t()", () => {
  it("fills placeholders as plain text, picks plurals, and falls back to English, then to the key", () => {
    expect(t("common.agents", { count: 1 }, "en")).toBe("1 agent");
    expect(t("common.agents", { count: 3 }, "en")).toBe("3 agents");
    expect(t("common.agents", { count: 3 }, "zh-CN")).toBe("3 个智能体");
    expect(t("common.agents", { count: "<b>x</b>" as unknown as number }, "en")).toBe("<b>x</b> agents"); // text, never markup
    const zh = catalogs["zh-CN"] as Record<string, unknown>;
    const saved = zh["common.copy"]; delete zh["common.copy"];
    try { expect(t("common.copy", undefined, "zh-CN")).toBe("Copy"); } finally { zh["common.copy"] = saved; }
    expect(t("no.such.key" as TKey)).toBe("no.such.key");
  });
  it("guesses zh-CN for any Chinese browser language and en otherwise", () => {
    expect(guessLocale(["zh-CN"])).toBe("zh-CN");
    expect(guessLocale(["zh-Hans-CN", "en"])).toBe("zh-CN");
    expect(guessLocale(["zh"])).toBe("zh-CN");
    expect(guessLocale(["fr-FR", "en-GB"])).toBe("en");
    expect(guessLocale([])).toBe("en");
  });
  it("setLocale keeps the choice in this browser and sets the page's lang", () => {
    act(() => setLocale("zh-CN"));
    expect(getLocale()).toBe("zh-CN");
    expect(localStorage.getItem("orcie.locale")).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    act(() => setLocale("xx" as never));
    expect(getLocale()).toBe("zh-CN");
  });
});

describe("D140 catalogs", () => {
  it("every locale's keys are en.json's, with the same placeholders", () => {
    const en = catalogs.en as Record<string, unknown>;
    for (const l of LOCALES) {
      for (const [k, v] of Object.entries(catalogs[l] as Record<string, unknown>)) {
        expect(Object.prototype.hasOwnProperty.call(en, k), `${l}: ${k} is not in en.json`).toBe(true);
        const want = holes(texts(en[k])[0]!);
        for (const s of texts(v)) expect(holes(s), `${l}: ${k} placeholders`).toEqual(want);
        for (const s of texts(v)) expect(/[<>]/.test(s), `${l}: ${k} has markup`).toBe(false);
      }
    }
  });
  it("zh-CN covers every key the converted screens use (no English on a Chinese sign-in page)", () => {
    const missing = Object.keys(catalogs.en).filter((k) => !Object.prototype.hasOwnProperty.call(catalogs["zh-CN"], k));
    expect(missing).toEqual([]);
  });
});

describe("D140 guard: no hard-coded words in converted components", () => {
  const ATTRS = new Set(["aria-label", "title", "placeholder", "alt", "label"]);
  // Names that are the same in every language: the product, the company, HR (the agent's name), and keyboard keys.
  const BRAND = new Set(["Orcie", "Automapal", "HR", "Ctrl", "K", "Shift", "Enter"]);
  const wordy = (s: string) => /\p{L}/u.test(s) && !BRAND.has(s.trim());
  const words = (file: string, fns: readonly string[]): string[] => {
    const src = ts.createSourceFile(file, readFileSync(join(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (n: ts.Node, inside: boolean) => {
      const named = ts.isFunctionDeclaration(n) && n.name && fns.includes(n.name.text);
      const on = inside || !!named;
      if (on && ts.isJsxText(n) && wordy(n.text)) found.push(n.text.trim());
      if (on && ts.isJsxAttribute(n) && ATTRS.has(n.name.getText(src)) && n.initializer && ts.isStringLiteral(n.initializer) && wordy(n.initializer.text)) found.push(`${n.name.getText(src)}="${n.initializer.text}"`);
      if (on && ts.isJsxExpression(n) && n.expression && (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression)) && wordy(n.expression.text)) found.push(n.expression.text);
      n.forEachChild((c) => visit(c, on));
    };
    visit(src, false);
    return found;
  };
  for (const [file, fns] of Object.entries(CONVERTED)) it(`${file}: ${fns.join(", ")}`, () => { expect(words(file, fns)).toEqual([]); });
  it("catches a hard-coded word (the guard itself)", () => {
    // An unconverted component in the same file still has its English words: the guard sees them.
    expect(words("src/Password.tsx", ["ChangePassword"]).length).toBeGreaterThan(0);
  });
});

describe("D140 sign-in page", () => {
  const api = { authMethods: vi.fn(async () => ({ google: true })) } as unknown as Api;
  it("the picker switches the page to Chinese and back, and the choice is kept", async () => {
    render(<SignedOut api={api} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(t("signin.title.first", undefined, "en"));
    fireEvent.change(screen.getByTestId("language-picker"), { target: { value: "zh-CN" } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("登录 Orcie");
    expect(await screen.findByTestId("google-signin")).toHaveTextContent("使用 Google 登录");
    expect(screen.getByTestId("signin-copy")).toHaveTextContent("复制");
    expect(localStorage.getItem("orcie.locale")).toBe("zh-CN");
    fireEvent.change(screen.getByTestId("language-picker"), { target: { value: "en" } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in to Orcie");
  });
});

describe("D140 the password sign-in box", () => {
  it("is in Chinese with the page, and so are its errors (read in the current language)", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), signInWithPassword: vi.fn(async () => { throw new ApiError(401, "bad_credentials"); }) } as unknown as Api;
    render(<SignedOut api={api} onSignedIn={() => undefined} />);
    expect(PASSWORD_TEXT["bad_credentials"]).toBe("That email and password don't match.");
    fireEvent.change(screen.getByTestId("language-picker"), { target: { value: "zh-CN" } });
    expect(screen.getByTestId("password-signin")).toHaveTextContent("使用电子邮件和密码加入的？");
    expect(screen.getByTestId("password-signin-submit")).toHaveTextContent("登录");
    fireEvent.change(screen.getByTestId("password-signin-email"), { target: { value: "a@example.com" } });
    fireEvent.change(screen.getByTestId("password-signin-password"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("password-signin-submit"));
    expect(await screen.findByTestId("password-signin-error")).toHaveTextContent("电子邮件和密码不匹配。");
    expect(PASSWORD_TEXT["password_too_short"]).toMatch(/^至少使用 \d+ 个字符。$/);
    expect(passwordErrorText(new Error("x"))).toBe("操作未成功，请重试。");
  });
});


describe("D140 the person's saved language (backend-dev-2's 26521c9c)", () => {
  it("adoptServerLocale uses the server's choice only when this browser has none, and never stores it", async () => {
    const { adoptServerLocale } = await import("../src/i18n");
    act(() => adoptServerLocale("zh-CN"));
    expect(getLocale()).toBe("zh-CN");
    expect(localStorage.getItem("orcie.locale")).toBeNull();
    act(() => setLocale("en"));
    act(() => adoptServerLocale("zh-CN"));
    expect(getLocale()).toBe("en"); // a choice made here wins
    act(() => adoptServerLocale("fr"));
    expect(getLocale()).toBe("en");
  });
  it("saveLocale sends PATCH /api/me { locale } and refuses anything else", async () => {
    const { Api } = await import("../src/api");
    const calls: { method: string; url: string; body: string }[] = [];
    const api = new Api({ fetch: (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? "GET", url: String(url), body: String(init.body ?? "") });
      return new Response(JSON.stringify(url.toString().endsWith("/api/session") ? { personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "t" } : { locale: "zh-CN" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch });
    await api.session();
    await api.saveLocale("zh-CN");
    expect(calls.at(-1)).toEqual({ method: "PATCH", url: "/api/me", body: JSON.stringify({ locale: "zh-CN" }) });
    await expect(api.saveLocale("fr" as never)).rejects.toThrow();
  });
});

describe("D140 first-run setup and chat in Chinese", () => {
  const state = { twoFactorEnrolled: false, providerSignedIn: false, workers: 1, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0,
    firstChat: { agentName: "Ada", stage: "sent" as const } };
  it("Get started: heading, progress, steps with the agent's name, and tips with their keys and link", () => {
    act(() => setLocale("zh-CN"));
    render(<GetStarted state={state} actions={{ onOpenProviders: () => undefined, onOpenOrg: () => undefined, onNewRoom: () => undefined }} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("欢迎使用 Orcie");
    expect(screen.getByTestId("gs-progress").textContent).toBe("已完成 2/7 步。你的智能体在这台电脑上运行，并保有自己的记忆。");
    expect(screen.getByTestId("gs-provider").textContent).toBe("选择服务商");
    expect(screen.getByText("给 Ada 发第一条消息")).toBeTruthy();
    expect(screen.getByText("Ada 正在处理。回复会出现在你的聊天里，这一步也会在这里打勾。")).toBeTruthy();
    expect(screen.getByTestId("gs-org").textContent).toBe("组织结构图");
    expect(screen.getByRole("list", { name: "提示" }).querySelectorAll("kbd")).toHaveLength(2);
    act(() => setLocale("en"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Welcome to Orcie");
  });
  it("the composer, the typing line and a message that wasn't sent", () => {
    act(() => setLocale("zh-CN"));
    render(<><MessageBox onSend={() => undefined} mentionables={[{ id: "a", name: "Ada" }]} /><TypingIndicator agentIds={["a", "b"]} names={{ a: "Ada", b: "Bo" }} />
      <ol><PendingItem p={{ clientId: "c", clientMessageId: "m", conversationId: "x", text: "hi", state: "failed", error: "archived" } as unknown as Pending} onRetry={() => undefined} onDiscard={() => undefined} /></ol></>);
    expect(screen.getByTestId("composer-input").getAttribute("placeholder")).toBe("发消息");
    expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("发送");
    expect(screen.getByTestId("composer-at").getAttribute("title")).toBe("提及智能体");
    expect(screen.getByTestId("typing").textContent).toBe("Ada 和 Bo 正在输入…");
    expect(screen.getByTestId("pending-reason").textContent).toBe("未发送。此房间已归档。");
    expect(screen.getByTestId("pending-retry").textContent).toBe("重试");
    expect(composerPlaceholder("room", "general", false)).toBe("发消息到 #general");
  });
});

describe("D140 message rows, day headings and notices in Chinese", () => {
  const msg = (over: Partial<MessageView>): MessageView => ({ seq: 1, conversationId: "r1", senderId: "p", senderName: "Lin", senderRole: "member", text: "hello",
    createdAt: new Date().toISOString(), attachments: [], ...over } as MessageView);
  it("a member's post: role word, reply count, actions; today's heading; a notice and its button", () => {
    act(() => setLocale("zh-CN"));
    render(<ol><MessageItem message={msg({ replyCount: 3 })} showHeader isOwner focused={false} onOpenThread={() => undefined} />
      <MessageItem message={msg({ seq: 2, senderRole: "system", text: "", noticeCode: "budget-stop", noticeAgentId: "a1" } as Partial<MessageView>)} showHeader isOwner={false} focused={false} /></ol>);
    expect(screen.getByTestId("post-role").textContent).toBe("协作者");
    expect(screen.getAllByTestId("open-thread")[0]!.textContent).toBe("3 条回复");
    expect(screen.getByTestId("copy-text").textContent).toBe("复制文字");
    expect(screen.getByRole("group").getAttribute("aria-label")).toBe("消息操作");
    expect(screen.getByText("有个智能体因预算用完而停止。")).toBeTruthy();
    expect(headingFor(new Date())).toBe("今天");
    expect(noticeActionLabel({ kind: "dm", agentId: "a1" }, "budget-stop", "Ada")).toBe("打开 Ada 的限额（在它的私聊菜单里）");
    act(() => setLocale("en"));
    expect(screen.getByTestId("post-role").textContent).toBe("Contributor");
    expect(headingFor(new Date())).toBe("Today");
  });
});

describe("D140 chat header in Chinese", () => {
  it("a DM header: status, tags, Profile; a room's member line and who answers", () => {
    act(() => setLocale("zh-CN"));
    const dm = { id: "d", kind: "dm", title: "Ada" } as unknown as ConversationView;
    const { unmount } = render(<ChatHeader conversation={dm} agent={{ name: "Ada", status: "idle", model: "claude-opus-5-5", web: true }} working={false} onEditProfile={() => undefined} onBack={() => undefined} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("空闲");
    expect(screen.getByTestId("web-tag").textContent).toBe("网络");
    expect(screen.getByTestId("edit-profile").getAttribute("aria-label")).toBe("资料");
    expect(screen.getByTestId("back").getAttribute("aria-label")).toBe("返回对话");
    unmount();
    const room = { id: "r", kind: "room", title: "general" } as unknown as ConversationView;
    render(<ChatHeader conversation={room} working={false} isOwner roster={{ people: [{ name: "Lin", you: true }], agents: [{ name: "Ada", answersYou: true }, { name: "Bo", answersYou: false }] }} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Ada 会回复你");
    expect(screen.getByTestId("member-stack").getAttribute("aria-label")).toBe("这个房间里有 3 位");
    expect(screen.getAllByTestId("roster-agent")[1]).toHaveTextContent("智能体，不回复你");
  });
});

describe("D140 agent menu in Chinese", () => {
  it("Restart and Manage in the DM header, the menu, and the lay-off dialog", () => {
    act(() => setLocale("zh-CN"));
    const actions = { onProfile: () => undefined, onAutonomy: async () => undefined, onRestart: async () => undefined, onLayoff: async () => ({}) } as unknown as AgentMenuActions;
    render(<AgentMenu agent={{ id: "a1", name: "Ada", role: "worker" }} actions={actions} onLaidOff={() => undefined} showRestart />);
    expect(screen.getByTestId("header-restart").textContent).toBe("重启");
    expect(screen.getByTestId("agent-menu").getAttribute("aria-label")).toBe("管理 Ada");
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.getByTestId("menu-profile").textContent).toBe("资料");
    expect(screen.getByTestId("autonomy-off").textContent).toContain("关闭：只在被要求时行动");
    fireEvent.click(screen.getByTestId("menu-layoff"));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("解雇 Ada？");
    expect(screen.getByTestId("layoff-cancel").textContent).toBe("取消");
    expect(screen.getByTestId("layoff-dialog").querySelector("label:not(.check) b")?.textContent).toBe("Ada");
  });
});

describe("D140 sidebar in Chinese", () => {
  it("pages, sections, empty lines, the footer and the account menu", () => {
    act(() => setLocale("zh-CN"));
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenHome={() => undefined} onNewRoom={() => undefined} onNewAgent={() => undefined}
      onOpenNeeds={() => undefined} needsCount={2} agents={[{ id: "a", name: "Ada", status: "working", dmId: "d", model: "m", role: "worker" }, { id: "b", name: "Bo", status: "idle", dmId: "e", model: "m", role: "worker" }]}
      agentsLoaded onSignOut={() => undefined} />);
    expect(screen.getByTestId("open-home").textContent).toBe("首页");
    expect(screen.getByTestId("open-needs").getAttribute("aria-label")).toBe("待你处理，2 项在等");
    expect(screen.getByTestId("toggle-section-rooms").textContent).toContain("房间");
    expect(screen.getByTestId("section-rooms-empty").textContent).toBe("还没有房间。房间是和多个智能体的群聊。");
    expect(screen.getByTestId("hire-top").textContent).toBe("招聘");
    expect(screen.getByTestId("sidebar-footer").textContent).toContain("2 个智能体 · 1 个工作中");
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.getByTestId("more-sign-out").textContent).toBe("退出登录");
  });
});

describe("D140 pause controls in Chinese", () => {
  it("Pause all, the paused tag and the banner", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<PauseButton paused={false} onPause={async () => undefined} />);
    expect(screen.getByTestId("pause-all").textContent).toBe("全部暂停");
    unmount();
    render(<><PauseButton paused onPause={async () => undefined} /><PauseBanner state={{ paused: true } as PauseState} onResume={async () => undefined} /></>);
    expect(screen.getByTestId("paused-tag").textContent).toBe("已暂停");
    expect(screen.getByTestId("pause-banner")).toHaveTextContent("所有智能体都已暂停。");
    expect(screen.getByTestId("resume-all").textContent).toBe("恢复");
  });
});

describe("D140 Settings shell in Chinese", () => {
  it("section names and hints, and the account lines, follow the language", () => {
    act(() => setLocale("zh-CN"));
    expect(SECTION_TEXT.account.label).toBe("账户和登录");
    expect(SECTION_TEXT.system.hint).toBe("健康检查、Docker 虚拟机、版本和更新");
    expect(signedInLine({ email: "a@example.com", role: "owner" } as never)).toBe("你已登录：a@example.com（所有者）");
    expect(cloudLine({ linked: false } as never)).toBe("还没有连接到 Automapal 云。");
    act(() => setLocale("en"));
    expect(SECTION_TEXT.account.label).toBe("Account & sign-in");
  });
});
