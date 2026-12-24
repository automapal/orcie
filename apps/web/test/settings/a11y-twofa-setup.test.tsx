import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { EnrollScreen, VerifyScreen } from "../../src/TwoFactor";

// Two-factor setup a11y [automapal-orcie-frontend]: after a failed Start, Turn on or Continue, focus goes back to the field to
// fix (the button pressed turns disabled, so focus fell to <body>); Copy says in a status line whether it worked; the disabled
// Continue on the codes step is described by its hint. In en and zh-CN.
const SECRET = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" };
const LOCALES = ["en", "zh-CN"] as const;
const press = (id: string) => { const b = screen.getByTestId(id); b.focus(); fireEvent.click(b); };

describe("Two-factor setup a11y", () => {
  for (const loc of LOCALES) {
    it(`a failed Start focuses the setup code, a failed Turn on the code input (${loc})`, async () => {
      act(() => setLocale(loc));
      const enroll = vi.fn(async (): Promise<typeof SECRET> => { throw new ApiError(403, "setup_code_required"); });
      const confirm = vi.fn(async () => { throw new ApiError(400, "bad_code"); });
      const api = { publicAddress: true, twoFactorEnroll: enroll, twoFactorConfirm: confirm } as unknown as Api;
      const { unmount } = render(<EnrollScreen api={api} required onDone={() => undefined} onSignedOut={() => undefined} />);
      fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "ABCD1234" } });
      press("twofa-start");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-setup-code")));
      enroll.mockImplementationOnce(async () => SECRET);
      fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "ABCD1234" } });
      press("twofa-start");
      await screen.findByTestId("qr-code");
      fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "000000" } });
      press("twofa-confirm");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-code")));
      expect(screen.getByTestId("twofa-code")).toHaveValue("");
      unmount();
      act(() => setLocale("en"));
    });

    it(`a failed Start without a setup code focuses Start again (${loc})`, async () => {
      act(() => setLocale(loc));
      const api = { publicAddress: false, twoFactorEnroll: vi.fn(async () => { throw new ApiError(503); }) } as unknown as Api;
      const { unmount } = render(<EnrollScreen api={api} required onDone={() => undefined} onSignedOut={() => undefined} />);
      press("twofa-start");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-start")));
      unmount();
      act(() => setLocale("en"));
    });

    it(`Copy reports in a status line, and the disabled Continue is described by its hint (${loc})`, async () => {
      act(() => setLocale(loc));
      const api = { publicAddress: false, twoFactorEnroll: vi.fn(async () => SECRET), twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: ["aaaa-1111"] })) } as unknown as Api;
      const { unmount } = render(<EnrollScreen api={api} required onDone={() => undefined} onSignedOut={() => undefined} />);
      press("twofa-start");
      await screen.findByTestId("qr-code");
      fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
      press("twofa-confirm");
      await screen.findByTestId("recovery-codes");
      const done = screen.getByTestId("twofa-done");
      expect(done).toHaveAccessibleDescription(screen.getByTestId("twofa-done-why").textContent ?? "x");
      const status = screen.getByTestId("recovery-copy-status");
      expect(status).toHaveAttribute("role", "status");
      expect(status).toHaveTextContent(/^$/);
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      press("recovery-copy");
      await waitFor(() => expect(status.textContent).not.toBe(""));
      expect(writeText).toHaveBeenCalledWith("aaaa-1111");
      writeText.mockRejectedValue(new Error("no"));
      const exec = vi.fn(() => false);
      Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
      const before = status.textContent;
      press("recovery-copy");
      await waitFor(() => expect(status.textContent).not.toBe(before));
      fireEvent.click(screen.getByTestId("recovery-saved"));
      expect(done).toBeEnabled();
      expect(done).not.toHaveAttribute("aria-describedby");
      unmount();
      act(() => setLocale("en"));
    });

    it(`a failed Continue on the code screen focuses the input to retype, for a code and a recovery code (${loc})`, async () => {
      act(() => setLocale(loc));
      const api = { twoFactorVerify: vi.fn(async () => { throw new ApiError(400, "bad_code"); }) } as unknown as Api;
      const { unmount } = render(<VerifyScreen api={api} onPassed={vi.fn()} onSignedOut={() => undefined} />);
      fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "000000" } });
      press("twofa-submit");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-code")));
      press("twofa-switch");
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-recovery")));
      fireEvent.change(screen.getByTestId("twofa-recovery"), { target: { value: "abcd-efgh" } });
      press("twofa-submit");
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-recovery")));
      unmount();
      act(() => setLocale("en"));
    });
  }
});
