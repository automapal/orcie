// #459 [automapal-orcie-fe-4] ProviderSetup and SharedNameSection a11y, in English and 简体中文. While a provider builds, its
// steps list is named by the block's heading, and the progress bar is described by the long-step hint after the current step
// (only while that hint shows). In "Your name in shared rooms" a save or a clear is said in the status region (Saving… /
// Clearing…), which then says Saved / Cleared, or empties for a refusal.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type ProviderInfo, type ProviderSetupStatus } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { ProviderSetup } from "../../src/ProviderSetup";
import { SHARED_NAME_TEXT, SharedNameSection } from "../../src/SharedNameSection";

const noop = () => undefined;
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
const STEPS = ["pull", "build", "bootstrap", "verify"];
const openai = { id: "openai", label: "OpenAI", signedIn: false, notSetUp: true, setup: "building" } as unknown as ProviderInfo;
function gate<T>() {
  let open!: (v: T) => void, fail!: (e: unknown) => void;
  const p = new Promise<T>((y, n) => { open = y; fail = n; });
  return { p, open, fail };
}

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#459 ProviderSetup and SharedNameSection a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("while it builds, the steps list is named by the block's heading", async () => {
    const status = { state: "building", steps: STEPS, step: 2, percent: 70 } as ProviderSetupStatus;
    render(<ProviderSetup api={{ providerSetupStatus: vi.fn(async () => status) } as unknown as Api} provider={openai} onDone={noop} onSignedOut={noop} />);
    await waitFor(() => expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("70"));
    expect(screen.getByTestId("provider-setup-steps-openai")).toHaveAccessibleName(t("settings.providers.setup.heading", { name: "OpenAI" }));
    // bootstrap is not a long step: no hint, so the bar is described by the current step alone.
    expect(screen.queryByTestId("provider-setup-hint-openai")).toBeNull();
    expect(ids(screen.getByTestId("provider-setup-bar-openai"))).toEqual([screen.getByTestId("provider-setup-current-openai").id]);
  });

  it("on a long step the bar is described by the long-step hint after the current step, and not once it fails", async () => {
    const status = { state: "building", steps: STEPS, step: 0, percent: 10 } as ProviderSetupStatus;
    const failed = { state: "failed", steps: STEPS, step: 0, percent: 10, errorCode: "build_failed" } as ProviderSetupStatus;
    const { rerender } = render(<ProviderSetup api={{ providerSetupStatus: vi.fn(async () => status) } as unknown as Api} provider={openai} onDone={noop} onSignedOut={noop} />);
    await waitFor(() => expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("10"));
    const bar = screen.getByTestId("provider-setup-bar-openai");
    const hint = screen.getByTestId("provider-setup-hint-openai");
    expect(ids(bar)).toEqual([screen.getByTestId("provider-setup-current-openai").id, hint.id]);
    expect(bar).toHaveAccessibleDescription(`${screen.getByTestId("provider-setup-current-openai").textContent!} ${t("settings.providers.setup.longStep")}`);
    rerender(<ProviderSetup api={{ providerSetupStatus: vi.fn(async () => failed) } as unknown as Api} provider={openai} live={failed} onDone={noop} onSignedOut={noop} />);
    await screen.findByTestId("provider-setup-retry-openai");
    expect(ids(screen.getByTestId("provider-setup-bar-openai"))).toEqual([screen.getByTestId("provider-setup-current-openai").id]);
  });

  it("a save says Saving… in the status region, then Saved", async () => {
    const save = gate<string>();
    render(<SharedNameSection api={{ sharedName: vi.fn(async () => "Sam"), setSharedName: vi.fn(() => save.p) } as unknown as Api} onSignedOut={noop} />);
    fireEvent.change(await screen.findByTestId("shared-name-input"), { target: { value: "Alex" } });
    const region = screen.getByRole("status");
    expect(region).toHaveTextContent(/^$/);
    await act(async () => { fireEvent.click(screen.getByTestId("shared-name-save")); });
    expect(region).toHaveTextContent(t("settings.sharedName.saving"));
    await act(async () => { save.open("Alex"); });
    expect(region).toHaveTextContent(SHARED_NAME_TEXT.saved);
  });

  it("Clear says Clearing…, and a refusal empties the status region for the alert", async () => {
    const save = gate<string>();
    render(<SharedNameSection api={{ sharedName: vi.fn(async () => "Sam"), setSharedName: vi.fn(() => save.p) } as unknown as Api} onSignedOut={noop} />);
    await screen.findByTestId("shared-name-input");
    const region = screen.getByRole("status");
    await act(async () => { fireEvent.click(screen.getByTestId("shared-name-clear")); });
    expect(region).toHaveTextContent(t("settings.sharedName.clearing"));
    await act(async () => { save.fail(new ApiError(400, "bad_name")); });
    expect(region).toHaveTextContent(/^$/);
    expect(screen.getByRole("alert")).toHaveTextContent(SHARED_NAME_TEXT.bad);
  });
});
