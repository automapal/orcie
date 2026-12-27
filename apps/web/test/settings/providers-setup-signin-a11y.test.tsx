// [automapal-orcie-fe] Settings → AI providers a11y: Add and Retry keep focus while their request runs (aria-disabled, not
// disabled, which dropped focus to the page) and don't start twice; the building block isn't aria-busy, so its step status
// is read out; Esc from any control in a sign-in card (ChatGPT, Claude, Gemini, DeepSeek) closes it with focus back on its
// opener, not only from the card's field, and an Esc in the field closes it once.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, ProviderSetupStatus } from "../../src/api";
import { ChatGPTSignIn, ClaudeTokenSignIn, GeminiSignIn, ProvidersSection } from "../../src/Providers";
import { DeepSeekKey } from "../../src/DeepSeekKey";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
const escOn = (id: string) => { const el = screen.getByTestId(id); act(() => el.focus()); fireEvent.keyDown(el, { key: "Escape" }); };
function gate<T>() { let open: (v: T) => void = noop; const p = new Promise<T>((r) => { open = r; }); return { p, open }; }
const STEPS = ["pull", "build", "bootstrap", "verify"];
const IDLE: ProviderSetupStatus = { state: "idle", steps: STEPS, step: 0, percent: 0 } as ProviderSetupStatus;
const building = { state: "building", steps: STEPS, step: 0, percent: 5 } as ProviderSetupStatus;

describe.each(["en", "zh-CN"] as const)("providers a11y (%s)", (locale) => {
  it("Add keeps focus while it starts, a second press is ignored, then focus goes to the block's heading", async () => {
    act(() => setLocale(locale));
    const g = gate<ProviderSetupStatus>();
    const startProviderSetup = vi.fn(() => g.p);
    const api = {
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, notSetUp: true }]),
      providerSetupStatus: vi.fn(async () => IDLE), startProviderSetup,
    } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={noop} />);
    const add = await screen.findByTestId("provider-add-openai");
    act(() => add.focus()); fireEvent.click(add);
    await waitFor(() => expect(add).toHaveAttribute("aria-disabled", "true"));
    expect(add).not.toBeDisabled();
    expect(focused()).toBe("provider-add-openai");
    fireEvent.click(add);
    expect(startProviderSetup).toHaveBeenCalledTimes(1);
    await act(async () => { g.open(building); await g.p; });
    await waitFor(() => expect(focused()).toBe("provider-setup-head-openai"));
    expect(screen.getByTestId("provider-setup-openai")).not.toHaveAttribute("aria-busy");
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveAttribute("role", "status");
  });

  it("Retry after a failed build keeps focus while it starts and isn't pressed twice", async () => {
    act(() => setLocale(locale));
    const g = gate<ProviderSetupStatus>();
    const startProviderSetup = vi.fn(() => g.p);
    const api = {
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, setup: "failed" }]),
      providerSetupStatus: vi.fn(async () => ({ state: "failed", steps: STEPS, step: 1, percent: 45, errorCode: "build_failed" })), startProviderSetup,
    } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={noop} />);
    const retry = await screen.findByTestId("provider-setup-retry-openai");
    act(() => retry.focus()); fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(focused()).toBe("provider-setup-retry-openai");
    fireEvent.click(retry);
    expect(startProviderSetup).toHaveBeenCalledTimes(1);
    await act(async () => { g.open({ ...building, step: 2, percent: 70 } as ProviderSetupStatus); await g.p; });
    await waitFor(() => expect(focused()).toBe("provider-setup-head-openai"));
  });

  it("Esc on the ChatGPT card's Go button cancels the sign-in, focus back on Sign in", async () => {
    act(() => setLocale(locale));
    const cancelProviderSignIn = vi.fn(async () => undefined);
    const api = {
      startProviderSignIn: vi.fn(async () => ({ id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345", expiresAt: Date.now() + 600_000 })),
      providerSignInStatus: vi.fn(async () => "waiting"), cancelProviderSignIn,
    } as unknown as Api;
    render(<ChatGPTSignIn api={api} provider={{ id: "openai", label: "openai", signedIn: false, kind: "chatgpt" }} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("provider-signin-openai"));
    await screen.findByTestId("provider-signin-go-openai");
    escOn("provider-signin-go-openai");
    expect(screen.queryByTestId("provider-signin-flow-openai")).toBeNull();
    await waitFor(() => expect(focused()).toBe("provider-signin-openai"));
    expect(cancelProviderSignIn).toHaveBeenCalledTimes(1);
  });

  it("Esc on the Claude card's Copy or Cancel closes it, focus back on its opener", async () => {
    act(() => setLocale(locale));
    render(<ClaudeTokenSignIn api={{ saveClaudeToken: vi.fn() } as unknown as Api} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("claude-signin-open"));
    escOn("claude-server-copy");
    expect(screen.queryByTestId("claude-signin-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("claude-signin-open"));
    fireEvent.click(screen.getByTestId("claude-signin-open"));
    escOn("claude-token-cancel");
    expect(screen.queryByTestId("claude-signin-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("claude-signin-open"));
  });

  it("Esc on the Gemini card's link closes it; Esc in its field cancels once", async () => {
    act(() => setLocale(locale));
    const geminiSignInCancel = vi.fn(async () => undefined);
    const api = { geminiSignInStart: vi.fn(async () => "https://accounts.google.com/o/oauth2/auth?x=1"), geminiSignInCancel } as unknown as Api;
    render(<GeminiSignIn api={api} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    await screen.findByTestId("gemini-signin-card");
    escOn("gemini-signin-open");
    expect(screen.queryByTestId("gemini-signin-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("gemini-signin-start"));
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    await screen.findByTestId("gemini-signin-card");
    escOn("gemini-code");
    expect(screen.queryByTestId("gemini-signin-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("gemini-signin-start"));
    expect(geminiSignInCancel).toHaveBeenCalledTimes(2);
  });

  it("Esc on the DeepSeek card's Cancel closes it, focus back on its opener", async () => {
    act(() => setLocale(locale));
    render(<DeepSeekKey api={{ saveProviderKey: vi.fn() } as unknown as Api} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("deepseek-key-open"));
    escOn("deepseek-key-cancel");
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("deepseek-key-open"));
  });
});
