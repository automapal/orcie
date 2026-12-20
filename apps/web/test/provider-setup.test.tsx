// #385: Settings → AI providers builds a provider's image and bootstraps it on Add, with a clear progress bar
// (steps, current step, percent, an estimate on long steps) and an error with Retry. [automapal-orcie-fe-4]
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeProviderSetup, type Api, type ProviderSetupProgress } from "../src/api";
import { providerSetupErrorText } from "../src/ProviderSetup";
import { ProvidersSection } from "../src/Providers";
import { setLocale, t } from "../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.useRealTimers(); });

const STEPS: ProviderSetupProgress["steps"] = [
  { id: "pull", state: "done" }, { id: "build", state: "active" }, { id: "bootstrap", state: "pending" },
];
const progress = (over: Partial<ProviderSetupProgress> = {}): ProviderSetupProgress =>
  ({ state: "building", steps: STEPS, currentStep: "build", percent: 45, ...over });
const mk = (over: Partial<Record<string, unknown>> = {}) => ({
  providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, notSetUp: true }]),
  providerSetupStatus: vi.fn(async () => ({ state: "idle", steps: [], percent: 0 } as ProviderSetupProgress)),
  startProviderSetup: vi.fn(async () => progress({ steps: [{ id: "pull", state: "active" }, { id: "build", state: "pending" }, { id: "bootstrap", state: "pending" }], currentStep: "pull", percent: 5 })),
  ...over,
}) as unknown as Api & Record<"providers" | "providerSetupStatus" | "startProviderSetup", ReturnType<typeof vi.fn>>;

describe("#385 provider setup progress", () => {
  it("reads the progress shape defensively: state aliases, string steps, current step by name and a failed error object", () => {
    expect(normalizeProviderSetup({ status: "running", steps: ["pull", "build", "bootstrap"], step: "build", pct: 40 })).toMatchObject({
      state: "building", currentStep: "build", percent: 40,
      steps: [{ id: "pull", state: "done" }, { id: "build", state: "active" }, { id: "bootstrap", state: "pending" }],
    });
    expect(normalizeProviderSetup({ state: "failed", error: { code: "image_build_failed", message: "boom" } })).toMatchObject({
      state: "error", errorCode: "image_build_failed", errorMessage: "boom",
    });
    expect(normalizeProviderSetup({ state: "done", steps: [{ id: "pull" }, { id: "bootstrap" }] })).toMatchObject({ state: "done", percent: 100, currentStep: "bootstrap" });
    // The server's real shape: 0-based step index into the fixed four steps; failed carries a stable error code.
    expect(normalizeProviderSetup({ state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45 })).toMatchObject({
      state: "building", currentStep: "build", percent: 45,
      steps: [{ id: "pull", state: "done" }, { id: "build", state: "active" }, { id: "bootstrap", state: "pending" }, { id: "verify", state: "pending" }],
    });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull", "build", "bootstrap", "verify"], step: 2, percent: 60, error: "build_failed" })).toMatchObject({
      state: "error", currentStep: "bootstrap", errorCode: "build_failed",
      steps: [{ id: "pull", state: "done" }, { id: "build", state: "done" }, { id: "bootstrap", state: "error" }, { id: "verify", state: "pending" }],
    });
    expect(normalizeProviderSetup({ state: "ready", steps: ["pull", "build", "bootstrap", "verify"], step: 3, percent: 100 })).toMatchObject({ state: "done", percent: 100, currentStep: "verify" });
    expect(normalizeProviderSetup(null)).toEqual({ state: "idle", steps: [], percent: 0 });
    expect(normalizeProviderSetup({ state: "building", percent: 140 }).percent).toBe(100);
  });

  it("Add starts the setup, shows the steps, current step, percent and estimate, polls to done, then offers sign-in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let ready = false;
    let statusCalls = 0;
    const api = mk({
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, ...(ready ? {} : { notSetUp: true }) }]),
      startProviderSetup: vi.fn(async () => progress({
        steps: [{ id: "pull", state: "active" }, { id: "build", state: "pending" }, { id: "bootstrap", state: "pending" }],
        currentStep: "pull", percent: 5, etaSeconds: 300,
      })),
      providerSetupStatus: vi.fn(async () => {
        statusCalls++;
        if (statusCalls === 1) return { state: "idle", steps: [], percent: 0 } as ProviderSetupProgress;
        ready = true;
        return progress({ state: "done", currentStep: "bootstrap", percent: 100, steps: [{ id: "pull", state: "done" }, { id: "build", state: "done" }, { id: "bootstrap", state: "done" }] });
      }),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Not set up");
    expect(screen.getByTestId("provider-setup-openai")).toHaveTextContent("Add OpenAI to build its agent image on this Orcie. This can take a few minutes.");
    expect(screen.getByTestId("provider-add-openai")).toHaveTextContent("Add OpenAI");

    fireEvent.click(screen.getByTestId("provider-add-openai"));
    await waitFor(() => expect(api.startProviderSetup).toHaveBeenCalledWith("openai"));
    const bar = await screen.findByTestId("provider-setup-bar-openai");
    expect(bar).toHaveAttribute("value", "5");
    expect(bar).toHaveAttribute("max", "100");
    expect(bar).toHaveAttribute("aria-label", "Setting up OpenAI progress");
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 1 of 3: Pulling the base image · 5% done");
    expect(screen.getByTestId("provider-setup-eta-openai")).toHaveTextContent("About 5 min left");
    const steps = screen.getAllByTestId("provider-setup-step-openai");
    expect(steps).toHaveLength(3);
    expect(steps[0]).toHaveTextContent("Pulling the base image");
    expect(steps[0]).toHaveAttribute("data-state", "active");
    expect(steps[0]).toHaveAttribute("aria-current", "step");
    expect(steps[1]).toHaveAttribute("data-state", "pending");
    expect(screen.getByTestId("provider-setup-openai")).toHaveAttribute("aria-busy", "true");

    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await waitFor(() => expect(api.providers).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-signin-openai")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-setup-openai")).toBeNull();
  });

  it("a failure is shown in words with Retry, and Retry starts the setup again", async () => {
    const start = vi.fn()
      .mockResolvedValueOnce(progress({ state: "error", errorCode: "image_build_failed", currentStep: "build", percent: 40 }))
      .mockResolvedValue(progress());
    const api = mk({ startProviderSetup: start });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    const failed = await screen.findByTestId("provider-setup-error-openai");
    expect(failed).toHaveTextContent("The OpenAI image could not be built. Check Docker and try again.");
    expect(screen.getByTestId("provider-setup-retry-openai")).toHaveTextContent("Retry");
    expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "40");

    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45");
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 2 of 3: Building the OpenAI image · 45% done");
    expect(screen.getByTestId("provider-setup-eta-openai")).toHaveTextContent("Pulling and building the image can take a few minutes.");
    expect(screen.queryByTestId("provider-setup-error-openai")).toBeNull();
  });

  it("takes the live progress from a provider-setup stream event at once", async () => {
    const api = mk();
    const { rerender } = render(<ProvidersSection api={api} onSignedOut={() => undefined} providerSetup={{}} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
    const live = progress({ currentStep: "build", percent: 70, steps: [{ id: "pull", state: "done" }, { id: "build", state: "active" }, { id: "bootstrap", state: "pending" }] });
    rerender(<ProvidersSection api={api} onSignedOut={() => undefined} providerSetup={{ openai: live }} />);
    expect(await screen.findByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "70");
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 2 of 3: Building the OpenAI image · 70% done");
    expect(screen.getAllByTestId("provider-setup-step-openai")[1]).toHaveAttribute("data-state", "active");
  });

  it("shows the provider list's setup state: building starts the bar, failed starts with an error and Retry", async () => {
    const api = mk({
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, setup: "failed" }]),
      providerSetupStatus: vi.fn(async () => progress({ state: "error", errorCode: "bootstrap_failed", currentStep: "bootstrap", percent: 80 })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Setup failed");
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("OpenAI could not be prepared. Try again.");
    expect(screen.queryByTestId("provider-signin-openai")).toBeNull();
  });

  it("if starting fails, shows the failure with Retry instead of the Add button", async () => {
    const start = vi.fn().mockRejectedValueOnce(new ApiError(503, "no_docker")).mockResolvedValue(progress());
    const api = mk({ startProviderSetup: start });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Docker isn't answering. Start Docker and try again.");
    expect(screen.queryByTestId("provider-add-openai")).toBeNull();
    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45");
  });

  it("on a reload during a build, shows the server's live progress and keeps polling", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const status = vi.fn()
      .mockResolvedValueOnce(progress())
      .mockResolvedValue(progress({ state: "error", errorCode: "bootstrap_failed", currentStep: "bootstrap", percent: 80 }));
    const api = mk({ providerSetupStatus: status });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45");
    expect(screen.getByTestId("provider-setup-openai")).toHaveAttribute("aria-busy", "true");
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("OpenAI could not be prepared. Try again.");
    expect(status).toHaveBeenCalledWith("openai");
  });

  it("maps every #385 error code to distinct words, and an unknown code to the generic failure", () => {
    const tr = (k: Parameters<typeof t>[0], v?: Record<string, string | number>) => t(k, v);
    const codes = ["no_docker", "disk_full", "network", "pull_failed", "build_failed", "bootstrap_failed", "verify_failed", "timeout", "unknown"];
    const en = codes.map((code) => providerSetupErrorText(code, "OpenAI", tr));
    expect(new Set(en).size).toBeGreaterThanOrEqual(8);
    expect(en[0]).toContain("Docker");
    expect(en[4]).toContain("image could not be built");
    expect(providerSetupErrorText("something_new", "OpenAI", tr)).toBe(t("settings.providers.setup.failed", { name: "OpenAI" }));
    act(() => setLocale("zh-CN"));
    for (const code of codes) expect(providerSetupErrorText(code, "OpenAI", (k, v) => t(k, v))).toMatch(/[一-鿿]/);
  });

  it("is in 简体中文 for the Add state, steps, current step, percent, failure and Retry", async () => {
    act(() => setLocale("zh-CN"));
    const api = mk({
      startProviderSetup: vi.fn(async () => progress({
        state: "error", errorCode: "bootstrap_failed", currentStep: "bootstrap", percent: 80,
        steps: [{ id: "pull", state: "done" }, { id: "build", state: "done" }, { id: "bootstrap", state: "error" }],
      })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-setup-openai")).toHaveTextContent("添加 OpenAI 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。");
    expect(screen.getByTestId("provider-add-openai")).toHaveTextContent("添加 OpenAI");
    fireEvent.click(screen.getByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-current-openai")).toHaveTextContent("第 3/3 步：准备 OpenAI · 已完成 80%");
    expect(screen.getAllByTestId("provider-setup-step-openai")[0]).toHaveTextContent("拉取基础镜像");
    expect(screen.getByTestId("provider-setup-error-openai")).toHaveTextContent("无法准备 OpenAI，请重试。");
    expect(screen.getByTestId("provider-setup-retry-openai")).toHaveTextContent("重试");
    expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("aria-label", "设置 OpenAI 进度");
  });
});
