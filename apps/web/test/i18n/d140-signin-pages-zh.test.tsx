// #189 (D140): the signed-out and sign-in pages still in English on main (waiting, no access, load failed, the invite page
// and its password form, the reset page, the loading and too-busy screens) in zh-CN, English unchanged. The guard in
// d140-i18n.test.tsx (CONVERTED) fails if a word goes back to hard-coded English. Author: automapal-orcie-frontend.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { deniedText, JoinPage, LoadFailedScreen, NoAccessScreen, WaitingScreen } from "../../src/SignedOut";
import { ResetPage } from "../../src/Password";
import { TooBusy } from "../../src/Root";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const noop = () => undefined;
const zh = () => act(() => setLocale("zh-CN"));

describe("waiting, no access and load failed", () => {
  it("English is unchanged", () => {
    expect(deniedText("o.example")).toBe("The owner of o.example did not approve this sign-in.");
    expect(deniedText("o.example", 60)).toBe("The owner of o.example did not approve this sign-in. You can ask again in a minute.");
    expect(deniedText("o.example", 3600)).toBe("The owner of o.example did not approve this sign-in. You can ask again in 1 hour.");
    expect(deniedText("o.example", 7200)).toBe("The owner of o.example did not approve this sign-in. You can ask again in 2 hours.");
    expect(deniedText("o.example", 3 * 86_400)).toBe("The owner of o.example did not approve this sign-in. You can ask again in 3 days.");
    render(<WaitingScreen onSignOut={noop} recheckMs={0} host="o.example" />);
    expect(screen.getByRole("heading")).toHaveTextContent("Waiting to be let in");
    expect(screen.getByTestId("waiting-lead")).toHaveTextContent("Waiting for the owner of o.example to let you in. You're signed in, and you'll see conversations as soon as they approve you.");
    expect(screen.getByTestId("waiting-signout")).toHaveTextContent("Sign out");
  });
  it("read in Chinese, with the address kept as typed", () => {
    zh();
    const { unmount } = render(<WaitingScreen onSignOut={noop} recheckMs={0} host="o.example" state={{ status: "denied", retryAfter: 7200 }} />);
    expect(screen.getByRole("heading")).toHaveTextContent("你的请求未获批准");
    expect(screen.getByTestId("waiting-denied")).toHaveTextContent("o.example 的所有者没有批准这次登录。你可以在 2 小时后再次申请。");
    expect(screen.getByTestId("waiting-signout")).toHaveTextContent("退出登录");
    unmount();
    const r = render(<NoAccessScreen onSignOut={noop} code="pending" host="o.example" />);
    expect(screen.getByRole("heading")).toHaveTextContent("无法访问");
    expect(screen.getByTestId("no-access-lead")).toHaveTextContent("这个账户正在等待 o.example 的所有者让它进入。");
    r.unmount();
    render(<LoadFailedScreen onRetry={noop} onSignOut={noop} />);
    expect(screen.getByRole("heading")).toHaveTextContent("无法加载 Orcie");
    expect(screen.getByTestId("load-retry")).toHaveTextContent("重试");
  });
  it("the too-busy screens in Chinese", () => {
    zh();
    render(<TooBusy kind="limit" retryMs={0} />);
    expect(screen.getByRole("heading")).toHaveTextContent("请求过多");
    expect(screen.getByTestId("reload-page")).toHaveTextContent("重新加载");
  });
});

describe("the invite page and its password form", () => {
  const api = (kind: "link" | "email") => ({
    joinInfo: vi.fn(async () => ({ orcieName: "Lin's team", kind })),
    joinWithPassword: vi.fn(async () => { throw new ApiError(409, "email_taken"); }),
  });
  it("English is unchanged", async () => {
    render(<JoinPage api={api("link") as never} token="tok" onSignedIn={noop} />);
    expect(await screen.findByTestId("join-title")).toHaveTextContent("You're invited to Lin's team");
    expect(screen.getByTestId("join-google")).toHaveTextContent("Sign in with Google");
    expect(screen.getByTestId("join-password-submit")).toHaveTextContent("Join");
  });
  it("reads in Chinese, the name kept in its own span, and the form's errors too", async () => {
    zh();
    render(<JoinPage api={api("email") as never} token="tok" onSignedIn={noop} />);
    const title = await screen.findByTestId("join-title");
    expect(title).toHaveTextContent("你受邀加入 Lin's team");
    expect(title.querySelector(".join-name")).toHaveTextContent("Lin's team");
    expect(screen.getByTestId("join-google")).toHaveTextContent("使用 Google 登录");
    expect(screen.getByTestId("join-note")).toHaveTextContent(/^有些邀请需要所有者先让你进入/);
    expect(screen.getByTestId("join-password-form")).toHaveTextContent("或者使用电子邮件和密码");
    expect(screen.getByTestId("join-password-email-note")).toHaveTextContent("请使用接收此邀请的电子邮件地址。");
    expect(screen.getByLabelText("电子邮件")).toBe(screen.getByTestId("join-password-email"));
    expect(screen.getByTestId("join-password-submit")).toHaveTextContent("加入");
    fireEvent.change(screen.getByTestId("join-password-email"), { target: { value: "a@example.com" } });
    fireEvent.change(screen.getByTestId("join-password-password"), { target: { value: "x".repeat(20) } });
    fireEvent.click(screen.getByTestId("join-password-submit"));
    expect(await screen.findByTestId("join-password-error")).toHaveTextContent(/[一-鿿]/);
  });
  it("a link that doesn't work, in Chinese", async () => {
    zh();
    render(<JoinPage api={{ joinInfo: vi.fn(async () => undefined), joinWithPassword: vi.fn() } as never} token="tok" />);
    expect(await screen.findByTestId("join-unknown")).toHaveTextContent("它可能已被用完、已过期或已被撤销。请向发送者索取新的链接。");
    expect(screen.getByRole("heading")).toHaveTextContent("这个邀请链接无效");
  });
});

describe("the reset page", () => {
  it("reads in Chinese, and English is unchanged", async () => {
    const api = { resetUsable: vi.fn(async () => true), resetPassword: vi.fn() };
    const { unmount } = render(<ResetPage api={api} token="tok" />);
    expect(await screen.findByRole("heading")).toHaveTextContent("Choose a new password");
    expect(screen.getByTestId("reset-submit")).toHaveTextContent("Save password");
    unmount();
    zh();
    render(<ResetPage api={api} token="tok" />);
    expect(await screen.findByRole("heading")).toHaveTextContent("设置新密码");
    expect(screen.getByLabelText("新密码")).toBe(screen.getByTestId("reset-password"));
    expect(screen.getByTestId("reset-form")).toHaveTextContent(/至少 \d+ 个字符。此链接只能使用一次。/);
    expect(screen.getByTestId("reset-submit")).toHaveTextContent("保存密码");
  });
});
