// #243 [automapal-orcie-frontend]: HireForm and Providers by keyboard and screen reader, in English and 简体中文.
// While a host hire is out the pressed button keeps focus (aria-disabled, not disabled), and Cancel/Skip do nothing; a refused
// hire describes the button with its error. Name and role are marked required. The provider sign-out ask is named by its
// question and described by the warning alone (it read the question twice), and a failed Sign in / Start is described by its error.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { HireForm } from "../../src/HireForm";
import { GeminiSignIn, ProvidersSection } from "../../src/Providers";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const providers = async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" }];

async function hostForm(onHireHost: () => Promise<void>, onCancel = vi.fn()) {
  render(<HireForm agents={[]} takenNames={[]} loadProviders={providers} onDone={vi.fn()} onSkip={vi.fn()} onCancel={onCancel} side onHireHost={onHireHost} />);
  await screen.findByTestId("hire-provider");
  fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
  fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
  fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
  fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "~/site" } });
}

describe.each(["en", "zh-CN"] as const)("#243 HireForm + Providers (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("HireForm: name and role are required", async () => {
    go();
    render(<HireForm agents={[]} takenNames={[]} loadProviders={providers} onDone={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId("hire-name")).toBeRequired();
    expect(screen.getByTestId("hire-role")).toBeRequired();
    await screen.findByTestId("hire-provider");
  });

  it("HireForm: the hire button keeps focus while the hire is out, and Cancel waits", async () => {
    go();
    let finish: () => void = noop;
    const onCancel = vi.fn();
    await hostForm(() => new Promise<void>((res) => { finish = res; }), onCancel);
    const submit = screen.getByTestId("hire-submit");
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toHaveTextContent(t("hire.submitHiring")));
    expect(submit).toHaveFocus();
    expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(submit).not.toBeDisabled();
    expect(screen.getByTestId("hire-cancel")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("hire-cancel"));
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    await waitFor(() => expect(submit).toHaveAttribute("aria-disabled", "false"));
  });

  it("HireForm: a refused hire describes the button with its error", async () => {
    go();
    await hostForm(async () => { throw new ApiError(400, "folder_outside_home"); });
    fireEvent.click(screen.getByTestId("hire-submit"));
    const err = await screen.findByTestId("hire-host-error");
    await waitFor(() => expect(err).toHaveFocus());
    expect(screen.getByTestId("hire-submit")).toHaveAccessibleDescription(err.textContent!);
  });

  it("Providers: the sign-out ask is named by its question and described by the warning only", async () => {
    go();
    const api = {
      providers: vi.fn(async () => [{ id: "claude", label: "Claude", signedIn: true }]),
      providerAccounts: vi.fn(async () => []),
      signOutProvider: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={noop} />);
    fireEvent.click(await screen.findByTestId("provider-signout-claude"));
    const ask = screen.getByTestId("provider-signout-ask-claude");
    expect(ask).toHaveAccessibleName(t("settings.providers.signOutAsk", { name: "Claude" }));
    expect(ask).toHaveAccessibleDescription(t("settings.providers.signOutWarn", { name: "Claude" }));
  });

  it("Gemini: a failed Start is described by its error", async () => {
    go();
    const api = { geminiSignInStart: vi.fn(async () => { throw new Error("down"); }) } as unknown as Api;
    render(<GeminiSignIn api={api} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    const err = await screen.findByTestId("gemini-signin-error");
    expect(screen.getByTestId("gemini-signin-start")).toHaveAccessibleDescription(err.textContent!);
  });
});
