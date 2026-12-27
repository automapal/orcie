// #246 [automapal-orcie-frontend]: ProviderSetup by screen reader, in English and 简体中文. Add is described by the hint (what it
// builds, how long it takes), the progress bar by the current-step line, and Retry is named for its provider and described by
// the failure words; while Retry runs it keeps focus (aria-disabled) and reads "Retrying…".
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, ProviderInfo, ProviderSetupStatus } from "../../src/api";
import { ProviderSetup } from "../../src/ProviderSetup";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const STEPS = ["pull", "build", "bootstrap", "verify"];
const IDLE = { state: "idle", steps: STEPS, step: 0, percent: 0 } as ProviderSetupStatus;
const openai = (setup?: ProviderInfo["setup"]) => ({ id: "openai", label: "OpenAI", signedIn: false, notSetUp: true, setup }) as unknown as ProviderInfo;
const setup = (api: Partial<Api>, p: ProviderInfo) => render(<ProviderSetup api={api as Api} provider={p} onDone={noop} onSignedOut={noop} />);

describe.each(["en", "zh-CN"] as const)("#246 ProviderSetup (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("Add is described by the hint", async () => {
    go();
    setup({ providerSetupStatus: vi.fn(async () => IDLE) }, openai());
    const add = screen.getByTestId("provider-add-openai");
    expect(add).toHaveAccessibleName(t("settings.providers.setup.add", { name: "OpenAI" }));
    expect(add).toHaveAccessibleDescription(t("settings.providers.setup.hint", { name: "OpenAI" }));
    await act(async () => undefined);
  });

  it("the progress bar is named and described by the current step", async () => {
    go();
    const status = { state: "building", steps: STEPS, step: 1, percent: 40 } as ProviderSetupStatus;
    setup({ providerSetupStatus: vi.fn(async () => status) }, openai("building"));
    const bar = await screen.findByTestId("provider-setup-bar-openai");
    await waitFor(() => expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("40"));
    expect(bar).toHaveAccessibleName(t("settings.providers.setup.progress", { name: "OpenAI" }));
    // #459 [automapal-orcie-fe-4]: build is a long step, so the bar is described by the long-step hint after the current step.
    expect(bar).toHaveAccessibleDescription(`${screen.getByTestId("provider-setup-current-openai").textContent!} ${t("settings.providers.setup.longStep")}`);
  });

  it("Retry is named for its provider, described by the failure, and keeps focus while it runs", async () => {
    go();
    let open: (v: ProviderSetupStatus) => void = noop;
    const startProviderSetup = vi.fn(() => new Promise<ProviderSetupStatus>((r) => { open = r; }));
    const failed = { state: "failed", steps: STEPS, step: 1, percent: 45, errorCode: "build_failed" } as ProviderSetupStatus;
    setup({ providerSetupStatus: vi.fn(async () => failed), startProviderSetup }, openai("failed"));
    await waitFor(() => expect(screen.getByTestId("provider-setup-error-openai")).toHaveTextContent(t("settings.providers.setup.err.build", { name: "OpenAI" })));
    const retry = screen.getByTestId("provider-setup-retry-openai");
    expect(retry).toHaveAccessibleName(t("settings.providers.setup.retryAria", { name: "OpenAI" }));
    expect(retry).toHaveAccessibleDescription(t("settings.providers.setup.err.build", { name: "OpenAI" }));
    act(() => retry.focus());
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName(t("settings.providers.setup.retrying"));
    await act(async () => { open({ state: "building", steps: STEPS, step: 2, percent: 70 } as ProviderSetupStatus); });
  });
});
