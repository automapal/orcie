// [automapal-orcie-fe-3] Lead #318: the a11y pass on TwoFactor, SignedOut and GetStarted, in English and Chinese.
// An error line names its field (aria-invalid + aria-describedby), each Copy button is told apart by its command and a copy
// is said out loud in a status line, and the next Get started step is aria-current="step".
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { GetStarted, type GetStartedState } from "../../src/GetStarted";
import { setLocale } from "../../src/i18n";
import { SignedOut } from "../../src/SignedOut";
import { EnrollScreen, VerifyScreen } from "../../src/TwoFactor";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const described = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby") ?? "");

describe.each(["en", "zh-CN"] as const)("signin pages a11y (%s)", (locale) => {
  const zh = locale === "zh-CN";
  it("a two-factor error marks the code field invalid and describes it; the mark goes with the error", async () => {
    act(() => setLocale(locale));
    const api = { twoFactorVerify: vi.fn(async () => { throw new ApiError(429, "too_many_attempts"); }) } as unknown as Api;
    render(<VerifyScreen api={api} onPassed={vi.fn()} onSignedOut={() => undefined} />);
    const code = screen.getByTestId("twofa-code");
    expect(code).not.toHaveAttribute("aria-invalid");
    expect(code).not.toHaveAttribute("aria-describedby");
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    const err = await screen.findByTestId("twofa-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(described(code)).toBe(err);
    // The recovery field is a new input: the error is cleared by the switch, so it starts clean.
    fireEvent.click(screen.getByTestId("twofa-switch"));
    expect(screen.queryByTestId("twofa-error")).toBeNull();
    expect(screen.getByTestId("twofa-recovery")).not.toHaveAttribute("aria-invalid");
    fireEvent.change(screen.getByTestId("twofa-recovery"), { target: { value: "abcd-efgh" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    const err2 = await screen.findByTestId("twofa-error");
    expect(screen.getByTestId("twofa-recovery")).toHaveAttribute("aria-invalid", "true");
    expect(described(screen.getByTestId("twofa-recovery"))).toBe(err2);
  });
  it("a refused setup code marks the setup-code field and is its description", async () => {
    act(() => setLocale(locale));
    const enroll = vi.fn().mockRejectedValue(new ApiError(403, "setup_code_required"));
    render(<EnrollScreen api={{ publicAddress: true, twoFactorEnroll: enroll } as unknown as Api} required onDone={() => undefined} onSignedOut={() => undefined} />);
    const field = screen.getByTestId("twofa-setup-code");
    expect(field).not.toHaveAttribute("aria-invalid");
    fireEvent.change(field, { target: { value: "WRONG123" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    const err = await screen.findByTestId("twofa-error");
    expect(field).toHaveAttribute("aria-invalid", "true");
    // #457 [automapal-orcie-fe-4]: the error comes first; the line saying where the code comes from follows it.
    expect(document.getElementById(field.getAttribute("aria-describedby")!.split(" ")[0]!)).toBe(err);
  });
  it("each Copy button is described by its command, and a copy (or a failed one) is said in the status line", async () => {
    act(() => setLocale(locale));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const api = { authMethods: vi.fn(async () => ({ google: false, lan: true })), loginPassword: vi.fn() } as unknown as Api;
    render(<SignedOut api={api} onSignedIn={() => undefined} />);
    const btn = await screen.findByTestId("signin-lan-copy");
    const mac = screen.getByTestId("signin-lan-copy-mac");
    expect(described(btn)).toHaveTextContent("sudo orcie lan link");
    expect(described(mac)?.tagName).toBe("CODE");
    expect(described(mac)).not.toBe(described(btn));
    const status = screen.getByTestId("signin-copy-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveClass("sr-only");
    expect(status).toHaveTextContent(/^$/);
    fireEvent.click(btn);
    await vi.waitFor(() => expect(status).toHaveTextContent(zh ? "已复制：sudo orcie lan link" : "Copied: sudo orcie lan link"));
    expect(btn).toHaveTextContent(zh ? "已复制" : "Copied");
    // Neither way works: the status line says so, nothing claims "Copied".
    writeText.mockRejectedValue(new Error("denied"));
    const exec = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    fireEvent.click(mac);
    await vi.waitFor(() => expect(status).toHaveTextContent(zh ? "无法复制" : "Couldn't copy"));
    expect(mac).not.toHaveTextContent(zh ? "已复制" : "Copied");
    expect(btn).not.toHaveTextContent(zh ? "已复制" : "Copied");
    // A second failure must change the status text (empty, then the words again), or a screen reader stays silent.
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(status.textContent ?? ""));
    watch.observe(status, { childList: true, characterData: true, subtree: true });
    fireEvent.click(mac);
    await vi.waitFor(() => expect(seen.at(-1)).toContain(zh ? "无法复制" : "Couldn't copy"));
    expect(seen).toContain("");
    watch.disconnect();
  });
  it("the highlighted next Get started step is the current one; done steps are not", () => {
    act(() => setLocale(locale));
    const state: GetStartedState = { twoFactorEnrolled: true, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
    render(<GetStarted state={state} actions={{ onHire: vi.fn() }} />);
    const current = screen.getAllByTestId("gs-step").filter((s) => s.getAttribute("aria-current") === "step");
    expect(current.map((s) => s.dataset.step)).toEqual(["hire"]);
    expect(document.querySelector('[data-step="twofa"]')).not.toHaveAttribute("aria-current");
  });
});
