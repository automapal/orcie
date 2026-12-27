// #437 a11y pass [automapal-orcie-fe-4]: SecretInput and DeepSeekKey. The field takes the caller's own lines after its hint; the
// DeepSeek opener is described by its hint and the field by the steps line. Only a refused key marks the field invalid; another
// error (a taken label, the plain-http home network) still describes the field and Save. A busy Save sends once and keeps focus.
// In en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { DeepSeekKey } from "../../src/DeepSeekKey";
import { setLocale, t } from "../../src/i18n";
import { SecretInput } from "../../src/SecretInput";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const deferred = () => { let done!: () => void; const p = new Promise<undefined>((r) => { done = () => r(undefined); }); return { p, done }; };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));
const KEY = "sk-" + "x".repeat(32);
const paste = () => fireEvent.change(screen.getByTestId("deepseek-key"), { target: { value: KEY } });

describe.each(["en", "zh-CN"] as const)("#437 secret input and DeepSeek key a11y (%s)", (locale) => {
  it("secret input: the caller's own lines are read after the hint", () => {
    act(() => setLocale(locale));
    render(<><p id="steps">Paste it here.</p><SecretInput inputRef={createRef()} onFilled={noop} label="Key" testId="s" describedBy="steps" /></>);
    const by = describedBy(screen.getByTestId("s"));
    expect(by.map((e) => e?.textContent)).toEqual([t("secret.hiddenHint"), "Paste it here."]);
  });

  it("deepseek: the opener is described by its hint, the field by the steps line", () => {
    act(() => setLocale(locale));
    render(<DeepSeekKey api={{} as Api} onSignedIn={noop} onSignedOut={noop} />);
    const open = screen.getByTestId("deepseek-key-open");
    expect(describedBy(open)).toEqual([screen.getByTestId("provider-hint-deepseek")]);
    fireEvent.click(open);
    const by = describedBy(screen.getByTestId("deepseek-key"));
    expect(by.map((e) => e?.textContent)).toContain(t("settings.providers.deepseek.steps"));
    expect(screen.getByTestId("deepseek-key")).toHaveAttribute("aria-invalid", "false");
  });

  it("deepseek: a taken label describes the field and Save, but the key is not marked invalid", async () => {
    act(() => setLocale(locale));
    const saveProviderKey = vi.fn().mockRejectedValueOnce(new ApiError(409, "label_taken")).mockResolvedValue(undefined);
    render(<DeepSeekKey api={{ saveProviderKey } as unknown as Api} onSignedIn={noop} onSignedOut={noop} label="work" startOpen />);
    paste();
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    const err = await screen.findByTestId("deepseek-key-error");
    expect(err).toHaveTextContent(t("settings.providers.accounts.labelTaken"));
    const field = screen.getByTestId("deepseek-key");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute("aria-invalid", "false");
    // #5545: the error is read first, before the hidden-text hint and the steps line (e2e fe3-notices-secret-a11y:121).
    expect(describedBy(field)[0]).toBe(err);
    expect(describedBy(field).map((e) => e?.textContent)).toEqual([err.textContent, t("secret.hiddenHint"), t("settings.providers.deepseek.steps")]);
    paste();
    expect(describedBy(screen.getByTestId("deepseek-key-save"))).toEqual([err]);
  });

  it("deepseek: a refused key marks the field invalid and describes Save; a new try clears both", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    const saveProviderKey = vi.fn().mockRejectedValueOnce(new ApiError(400, "token_invalid")).mockImplementation(async () => wait.p);
    render(<DeepSeekKey api={{ saveProviderKey } as unknown as Api} onSignedIn={noop} onSignedOut={noop} startOpen />);
    paste();
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    const err = await screen.findByTestId("deepseek-key-error");
    const field = screen.getByTestId("deepseek-key");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(describedBy(field)[0]).toBe(err);
    paste();
    const save = screen.getByTestId("deepseek-key-save");
    expect(describedBy(save)).toEqual([err]);
    act(() => save.focus());
    fireEvent.click(save);
    expect(screen.queryByTestId("deepseek-key-error")).toBeNull();
    expect(save).not.toHaveAttribute("aria-describedby");
    expect(field).toHaveAttribute("aria-invalid", "false");
    expect(save).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(save);
    fireEvent.click(screen.getByTestId("deepseek-key-cancel"));
    expect(saveProviderKey).toHaveBeenCalledTimes(2);
    expect(save).toHaveFocus();
    await act(async () => { wait.done(); await wait.p; });
  });
});
