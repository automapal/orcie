// #189 (D140): the two-step sign-in screens (verify and set-up) in zh-CN, English unchanged. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { createRef } from "react";
import { SecretInput } from "../../src/SecretInput";
import { EnrollScreen, tooManySetupCodes, twoFactorErrorText, VerifyScreen } from "../../src/TwoFactor";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const noop = () => undefined;

describe("the two-factor check screen", () => {
  it("reads in English, then in Chinese with the command kept as code", () => {
    const api = { twoFactorVerify: vi.fn() } as unknown as Api;
    const { unmount } = render(<VerifyScreen api={api} onPassed={noop} onSignedOut={noop} />);
    expect(screen.getByRole("heading")).toHaveTextContent("Two-factor check");
    expect(screen.getByLabelText("6-digit code")).toBeInTheDocument();
    unmount();
    act(() => setLocale("zh-CN"));
    render(<VerifyScreen api={api} onPassed={noop} onSignedOut={noop} />);
    expect(screen.getByRole("heading")).toHaveTextContent("双重验证");
    expect(screen.getByText("输入身份验证器应用中的 6 位验证码。")).toBeInTheDocument();
    expect(screen.getByLabelText("6 位验证码")).toBeInTheDocument();
    expect(screen.getByTestId("twofa-submit")).toHaveTextContent("继续");
    expect(screen.getByText("orcie 2fa-reset").tagName).toBe("CODE");
    expect(screen.getByText(/手机和恢复码都丢了/)).toHaveTextContent("手机和恢复码都丢了？请在运行 Orcie 的电脑上运行 orcie 2fa-reset（服务器安装：sudo orcie 2fa-reset）。");
    fireEvent.click(screen.getByTestId("twofa-switch"));
    expect(screen.getByLabelText("恢复码")).toBeInTheDocument();
    expect(screen.getByTestId("twofa-switch")).toHaveTextContent("使用应用中的验证码");
  });
  it("a wrong code says why in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const api = { twoFactorVerify: vi.fn(async () => { throw new ApiError(400, "bad_code"); }) } as unknown as Api;
    render(<VerifyScreen api={api} onPassed={noop} onSignedOut={noop} />);
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    expect(await screen.findByTestId("twofa-error")).toHaveTextContent("这个验证码无效。请检查验证码和手机上的时间，然后再试一次。");
  });
});

describe("error words follow the language", () => {
  it("every code has its own Chinese text, distinct from the fallback", () => {
    act(() => setLocale("zh-CN"));
    const codes = ["setup_code_required", "2fa_setup_required", "too_many_attempts", "bad_code", "2fa_key_unavailable", "not_enrolled", "already_enrolled"];
    const texts = codes.map((c) => twoFactorErrorText(new ApiError(c === "too_many_attempts" ? 429 : 409, c)));
    expect(new Set(texts).size).toBe(codes.length);
    for (const x of texts) expect(x).toMatch(/[一-鿿]/);
    expect(texts).not.toContain(twoFactorErrorText(new Error("x")));
    expect(twoFactorErrorText(new Error("x"))).toBe("出了点问题，请再试一次。");
    expect(tooManySetupCodes(120)).toBe("输错设置码的次数过多。请在 2 分钟后再试，或者在运行 Orcie 的电脑上获取新的设置码。");
  });
  it("English keeps its plural", () => {
    expect(tooManySetupCodes(60)).toBe("Too many wrong setup codes. Try again in 1 minute, or get a new code on the computer running Orcie.");
    expect(tooManySetupCodes()).toBe("Too many wrong setup codes. Try again in 10 minutes, or get a new code on the computer running Orcie.");
    expect(twoFactorErrorText(new ApiError(429, "too_many_attempts"))).toBe("Too many attempts. Try again later.");
  });
});

describe("setting up two-factor", () => {
  it("start, scan and recovery-code steps in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    const api = {
      publicAddress: true,
      twoFactorEnroll: vi.fn(async () => ({ secret: "ABCDEFGHABCDEFGH", otpauthUri: "otpauth://totp/Orcie?secret=ABCDEFGHABCDEFGH" })),
      twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: ["aaaa-bbbb", "cccc-dddd"] })),
    } as unknown as Api;
    render(<EnrollScreen api={api} required onDone={noop} onSignedOut={noop} />);
    expect(screen.getByRole("heading")).toHaveTextContent("设置双重验证");
    expect(screen.getByRole("list", { name: "步骤" })).toHaveTextContent("安装身份验证器应用扫描二维码保存恢复码");
    expect(screen.getByText(/^这个 Orcie 要求登录时多一步验证/)).toBeInTheDocument();
    expect(screen.getByText("orcie 2fa setup-code").tagName).toBe("CODE");
    fireEvent.change(screen.getByLabelText("设置码"), { target: { value: "ABC123" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    expect(await screen.findByText("在身份验证器应用中添加一个账户，然后扫描这个二维码。")).toBeInTheDocument();
    expect(screen.getByText("无法扫描？请改为输入这个密钥")).toBeInTheDocument();
    expect(screen.getByTestId("twofa-confirm")).toHaveTextContent("开启双重验证");
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-confirm"));
    await waitFor(() => expect(screen.getByTestId("recovery-codes")).toBeInTheDocument());
    expect(screen.getByText("请保存你的恢复码。").tagName).toBe("STRONG");
    expect(screen.getByTestId("recovery-copy")).toHaveTextContent("复制");
    expect(screen.getByTestId("recovery-download")).toHaveTextContent("下载");
    expect(screen.getByTestId("twofa-done-why")).toHaveTextContent("保存好恢复码后勾选此框，即可继续。");
    expect(screen.getByLabelText("我已把这些恢复码保存在安全的地方")).toBeInTheDocument();
  });
});

describe("the masked secret field's screen-reader hint", () => {
  it("describes the field in English and Chinese", () => {
    const field = () => <SecretInput inputRef={createRef<HTMLInputElement>()} onFilled={noop} label="Token" testId="tok" />;
    const { unmount } = render(field());
    expect(screen.getByTestId("tok")).toHaveAccessibleDescription("Hidden while you type. A screen reader may still read it out.");
    unmount();
    act(() => setLocale("zh-CN"));
    render(field());
    expect(screen.getByTestId("tok")).toHaveAccessibleDescription("输入时会隐藏。屏幕阅读器可能仍会读出来。");
  });
});
