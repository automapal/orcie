// Owner bugs on the home server (commander): the cloud link says "Google or email" since D137; over the plain-http home-network
// address the link is refused (lan_owner_power) and must say why, up front and in every catch; and Copy works on plain http,
// where navigator.clipboard is missing. Author: automapal-frontend-dev.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudSection, CLOUD_TEXT, LINK_TEXT } from "../../src/CloudSection";
import { ApiError, type CloudStatus } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { LAN_REFUSAL_TEXT, tryAgainText } from "../../src/notEncrypted";
import { copyText } from "../../src/copyText";
import { linkErrorText } from "../../src/InviteLinks";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.unstubAllGlobals(); });
const LAN_EN = "This can't be done over the home-network address, because it isn't encrypted. Open Orcie on the computer itself or through an SSH tunnel.";
const HINT_EN = "On the computer running Orcie, open http://localhost:8088. If that doesn't load, run orcie status (on a server install: sudo orcie status) there: it shows the address.";
const notLinked: CloudStatus = { offered: true, registered: false, signInReady: false };
const api = (register: () => Promise<string>) => ({ cloudStatus: vi.fn(async () => notLinked), cloudRegister: vi.fn(register), cloudClaimName: vi.fn() });

describe("the cloud link names Google or email (D137)", () => {
  it("the lead and the button, in English and Chinese", async () => {
    expect(LINK_TEXT).toBe("Sign in to link this Orcie");
    const a = api(async () => "https://orcie.automapal.com/approve/r1");
    const { unmount } = render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect")).toHaveTextContent("Sign in to link this Orcie");
    expect(screen.getByText(/to sign in \(with Google or an email address\) and open it from any device/)).toBeInTheDocument();
    unmount();
    act(() => setLocale("zh-CN"));
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect")).toHaveTextContent("登录以链接这个 Orcie");
    expect(CLOUD_TEXT.link).toBe("登录以链接这个 Orcie");
    expect(screen.getByText(/使用 Google 或电子邮件地址/)).toBeInTheDocument();
  });
});

describe("over the home network (lan_owner_power, needs_encrypted_connection)", () => {
  it("both codes say why, in English and Chinese, from every generic catch", () => {
    for (const code of ["lan_owner_power", "needs_encrypted_connection"] as const) {
      // #671: the owner-power refusal goes on with what to do instead.
      const want = code === "lan_owner_power" ? `${LAN_EN} ${HINT_EN}` : LAN_EN;
      expect(tryAgainText(new ApiError(403, code))).toBe(want);
      expect(linkErrorText(new ApiError(403, code))).toBe(want);
    }
    expect(tryAgainText(new ApiError(500, "internal"))).toBe("That didn't work. Try again.");
    act(() => setLocale("zh-CN"));
    expect(tryAgainText(new ApiError(403, "lan_owner_power"))).toBe("无法通过家庭网络地址执行此操作，因为它没有加密。请在运行 Orcie 的电脑上直接打开，或通过 SSH 隧道打开。在运行 Orcie 的电脑上打开 http://localhost:8088。如果打不开，请在那台电脑上运行 orcie status（服务器安装：sudo orcie status），它会显示地址。");
  });
  it("a refused link says why, not 'That didn't work'", async () => {
    const a = api(async () => { throw new ApiError(403, "lan_owner_power"); });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(LAN_EN));
  });
  it("on the LAN listener the button is off before any click, with the reason", async () => {
    const a = api(async () => "https://orcie.automapal.com/approve/r1");
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    // #239 [automapal-orcie-fe]: blocked but focusable (aria-disabled); a press does nothing.
    const link = await screen.findByTestId("cloud-connect");
    expect(link).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("cloud-connect-lan")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    fireEvent.click(link);
    expect(a.cloudRegister).not.toHaveBeenCalled();
  });
});

describe("copy on plain http", () => {
  it("falls back to the copy command when navigator.clipboard is missing", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    await copyText("https://example.test/join/abc");
    expect(exec).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull(); // cleaned up
  });
  it("#167: gives focus back to the Copy button after the textarea fallback, also when it fails", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    // jsdom's select() leaves focus where it was, while browsers move it to the textarea; make select() focus like a browser
    // does, or this test would pass without the fix (the e2e a11y-home-signin-focus.spec.ts checks it in Chromium too).
    const sel = vi.spyOn(HTMLTextAreaElement.prototype, "select").mockImplementation(function (this: HTMLTextAreaElement) { this.focus(); });
    const btn = document.createElement("button"); document.body.appendChild(btn); btn.focus();
    Object.defineProperty(document, "execCommand", { value: () => true, configurable: true });
    await copyText("orcie signin");
    expect(document.activeElement).toBe(btn);
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    await expect(copyText("x")).rejects.toThrow();
    expect(document.activeElement).toBe(btn);
    expect(sel).toHaveBeenCalledTimes(2);
    sel.mockRestore(); btn.remove();
  });
  it("rejects when neither way works, so the caller shows its own fallback", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    await expect(copyText("x")).rejects.toThrow();
  });
});
