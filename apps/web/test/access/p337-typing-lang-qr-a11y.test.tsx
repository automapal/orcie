// #337 [automapal-orcie-fe-2]: the typing line is said in a polite status that is always there, and not said again for the same
// agents (in another order, or back after a pause); the language picker has a name and says "Language" in each language under
// its own lang; a QR code has a text alternative (a title, and the same code as text for its description). English and 简体中文.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypingIndicator, TYPING_SAY_AGAIN_MS } from "../../src/TypingIndicator";
import { LanguagePicker } from "../../src/i18n/LanguagePicker";
import { QrCode } from "../../src/QrCode";
import { EnrollScreen } from "../../src/TwoFactor";
import { setLocale } from "../../src/i18n";
import type { Api } from "../../src/api";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); act(() => setLocale("en")); });

const names = { ann: "Ann", bob: "Bob" };

describe("#337 typing status", () => {
  for (const zh of [false, true]) it(`is always mounted, polite, and says a line once${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    vi.useFakeTimers({ now: Date.parse("2026-12-25T10:00:00Z") });
    const { rerender } = render(<TypingIndicator agentIds={[]} names={names} />);
    const status = screen.getByTestId("typing-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(status).toHaveTextContent("");
    expect(screen.queryByTestId("typing")).toBeNull();

    const one = zh ? "Ann 正在输入…" : "Ann is typing…";
    const two = zh ? "Ann 和 Bob 正在输入…" : "Ann and Bob are typing…";
    rerender(<TypingIndicator agentIds={["ann"]} names={names} />);
    expect(screen.getByTestId("typing-status")).toBe(status);
    expect(status).toHaveTextContent(one);
    rerender(<TypingIndicator agentIds={["ann", "bob"]} names={names} />);
    expect(status).toHaveTextContent(two);

    // The same agents in the other order are the same line: the region's text node is not replaced.
    const node = status.firstChild;
    rerender(<TypingIndicator agentIds={["bob", "ann"]} names={names} />);
    expect(screen.getByTestId("typing")).toHaveTextContent(two);
    expect(status.firstChild).toBe(node);

    // A pause, then the same agents again soon: shown, not said again.
    rerender(<TypingIndicator agentIds={[]} names={names} />);
    expect(status).toHaveTextContent("");
    act(() => { vi.advanceTimersByTime(5_000); });
    rerender(<TypingIndicator agentIds={["bob", "ann"]} names={names} />);
    expect(screen.getByTestId("typing")).toHaveTextContent(two);
    expect(status).toHaveTextContent("");

    // Long after they stopped, it is news again.
    rerender(<TypingIndicator agentIds={[]} names={names} />);
    act(() => { vi.advanceTimersByTime(TYPING_SAY_AGAIN_MS + 1); });
    rerender(<TypingIndicator agentIds={["ann", "bob"]} names={names} />);
    expect(status).toHaveTextContent(two);
  });
});

describe("#337 language picker", () => {
  for (const zh of [false, true]) it(`is named, and says Language in each language under its own lang${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    render(<LanguagePicker />);
    const select = screen.getByRole("combobox", { name: zh ? "语言 · Language" : "Language · 语言" });
    expect(select).toHaveAttribute("name", "language");
    const other = screen.getByText(zh ? "Language" : "语言", { selector: "span" });
    expect(other).toHaveAttribute("lang", zh ? "en" : "zh-CN");
    expect(document.documentElement).toHaveAttribute("lang", zh ? "zh-CN" : "en");
    for (const o of Array.from((select as HTMLSelectElement).options)) expect(o).toHaveAttribute("lang", o.value);
  });
});

describe("#337 QR code", () => {
  it("has a title and is described by the code as text", () => {
    render(<><QrCode text="ABCD-1234" label="Pairing code as a QR code" describedBy="the-code" /><code id="the-code">ABCD-1234</code></>);
    const img = screen.getByRole("img", { name: "Pairing code as a QR code" });
    expect(img.querySelector("title")).toHaveTextContent("Pairing code as a QR code");
    expect(img).toHaveAccessibleDescription("ABCD-1234");
  });

  for (const zh of [false, true]) it(`on two-factor set-up, the secret as text describes it${zh ? " (zh-CN)" : ""}`, async () => {
    if (zh) act(() => setLocale("zh-CN"));
    const api = { publicAddress: false, twoFactorEnroll: vi.fn(async () => ({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie?secret=JBSWY3DPEHPK3PXP" })) } as unknown as Api;
    render(<EnrollScreen api={api} required={false} onDone={() => undefined} onSignedOut={() => undefined} />);
    const start = screen.getByTestId("twofa-start");
    start.focus();
    fireEvent.click(start);
    const img = await screen.findByRole("img", { name: zh ? "身份验证器应用的二维码" : "QR code for your authenticator app" });
    expect(img.querySelector("title")).toHaveTextContent(zh ? "身份验证器应用的二维码" : "QR code for your authenticator app");
    expect(img).toHaveAccessibleDescription("JBSW Y3DP EHPK 3PXP");
  });
});
