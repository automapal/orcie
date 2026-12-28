// Lead #240 [automapal-orcie-frontend]: a11y of InlineConfirm and ProviderAccounts: Escape respects and sets
// defaultPrevented, busy turns Cancel/Add off, focus goes back after a refusal or Escape, and fields and the sign-out
// question are named and described once. Every case fails on main.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { ProviderAccount } from "../../src/contract";
import { InlineConfirm } from "../../src/InlineConfirm";
import { ProvidersSection } from "../../src/Providers";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
const A = "a".repeat(32);
const B = "b".repeat(32);
const acct = (id: string, label: string): ProviderAccount => ({ id, providerId: "claude", label, signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });

function setup() {
  let accounts = [acct(A, "Default"), acct(B, "Work")];
  let release: () => void = () => undefined;
  const api = {
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }]),
    providerAccounts: vi.fn(async () => accounts),
    renameProviderAccount: vi.fn(async () => { throw new ApiError(409, "label_taken"); }),
    signOutProviderAccount: vi.fn((_p: string, id: string) => new Promise<void>((res) => {
      release = () => { accounts = accounts.map((a) => (a.id === id ? { ...a, signedIn: false } : a)); res(); };
    })),
  };
  render(<ProvidersSection api={api as unknown as Api} onSignedOut={() => undefined} />);
  return { api, release: () => release() };
}

describe.each(["en", "zh-CN"] as const)("#240 InlineConfirm and ProviderAccounts (%s)", (locale) => {
  it("InlineConfirm: Escape skips a handled key, marks its own handled, and busy turns Cancel off", () => {
    act(() => setLocale(locale));
    const onCancel = vi.fn();
    const { rerender } = render(<InlineConfirm ask="Turn off Ann?" cancelTestid="c" onCancel={onCancel}><button type="button" data-testid="go">Off</button></InlineConfirm>);
    const go = screen.getByTestId("go");
    go.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).shiftKey) e.preventDefault(); });
    fireEvent.keyDown(go, { key: "Escape", shiftKey: true });
    expect(onCancel).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(go, { key: "Escape" })).toBe(false); // defaultPrevented
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(<InlineConfirm ask="Turn off Ann?" cancelTestid="c" onCancel={onCancel} busy><button type="button" data-testid="go">Off</button></InlineConfirm>);
    const cancel = screen.getByTestId("c");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(cancel).toHaveTextContent(t("common.cancel"));
    fireEvent.click(cancel);
    fireEvent.keyDown(screen.getByTestId("go"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("group", { name: "Turn off Ann?" })).toBeInTheDocument();
  });

  it("add form: a taken name puts focus back in the field, described by the error; Escape on Next closes it", async () => {
    act(() => setLocale(locale));
    setup();
    await waitFor(() => expect(screen.getByTestId("provider-accounts-claude")).toHaveTextContent("Work"));
    fireEvent.click(screen.getByTestId("account-add-claude"));
    const input = screen.getByTestId("account-add-input-claude");
    fireEvent.change(input, { target: { value: "Work" } });
    fireEvent.click(screen.getByTestId("account-add-next-claude"));
    expect(screen.getByTestId("account-add-error-claude")).toHaveTextContent(t("settings.providers.accounts.labelTaken"));
    expect(focused()).toBe("account-add-input-claude");
    expect(input).toHaveAccessibleDescription(expect.stringContaining(t("settings.providers.accounts.labelTaken")));

    const next = screen.getByTestId("account-add-next-claude");
    next.focus();
    expect(fireEvent.keyDown(next, { key: "Escape" })).toBe(false);
    expect(screen.queryByTestId("account-add-form-claude")).toBeNull();
    await waitFor(() => expect(focused()).toBe("account-add-claude"));
  });

  it("rename: a refusal describes the field; Escape on Save cancels and focus goes back to Rename", async () => {
    act(() => setLocale(locale));
    setup();
    fireEvent.click(await screen.findByTestId(`account-rename-${B}`));
    const input = screen.getByTestId(`account-rename-input-${B}`);
    fireEvent.change(input, { target: { value: "Default" } });
    fireEvent.click(screen.getByTestId(`account-rename-save-${B}`));
    await screen.findByTestId(`account-rename-error-${B}`);
    expect(input).toHaveAccessibleDescription(t("settings.providers.accounts.labelTaken"));

    const save = screen.getByTestId(`account-rename-save-${B}`);
    save.focus();
    expect(fireEvent.keyDown(save, { key: "Escape" })).toBe(false);
    expect(screen.queryByTestId(`account-rename-input-${B}`)).toBeNull();
    await waitFor(() => expect(focused()).toBe(`account-rename-${B}`));
  });

  it("sign out: the question names the box once, the warning describes it, and Add is off while the call is out", async () => {
    act(() => setLocale(locale));
    const { release } = setup();
    fireEvent.click(await screen.findByTestId(`account-signout-${B}`));
    const ask = screen.getByTestId(`account-signout-ask-${B}`);
    expect(ask).toHaveAccessibleName(t("settings.providers.accounts.signOutAsk", { label: "Work" }));
    expect(ask).toHaveAccessibleDescription(t("settings.providers.accounts.signOutWarn"));

    fireEvent.click(screen.getByTestId(`account-signout-confirm-${B}`));
    const add = screen.getByTestId("account-add-claude");
    expect(add).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(add);
    expect(screen.queryByTestId("account-add-form-claude")).toBeNull();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId("account-add-claude")).toHaveAttribute("aria-disabled", "false"));
  });
});
