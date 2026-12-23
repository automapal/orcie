// #385: Settings → AI providers builds a provider's image on Add, showing the contract's ProviderSetupStatus (state,
// steps, 0-based step, percent, plain-worded error, errorCode) from POST/GET /api/providers/:id/setup and the provider-setup event,
// with a hint on long steps and Retry after a failure. [automapal-orcie-fe-4]
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeProviderSetup, type Api, type ProviderSetupStatus } from "../src/api";
import { ProvidersSection } from "../src/Providers";
import { setLocale } from "../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.useRealTimers(); });

const STEPS = ["pull", "build", "bootstrap", "verify"] as const;
const progress = (over: Partial<ProviderSetupStatus> = {}): ProviderSetupStatus =>
  ({ state: "building", steps: [...STEPS], step: 1, percent: 45, ...over });
const IDLE: ProviderSetupStatus = { state: "idle", steps: [...STEPS], step: 0, percent: 0 };
const mk = (over: Partial<Record<string, unknown>> = {}) => ({
  providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, notSetUp: true }]),
  providerSetupStatus: vi.fn(async () => IDLE),
  startProviderSetup: vi.fn(async () => progress({ state: "building", step: 0, percent: 5 })),
  ...over,
}) as unknown as Api & Record<"providers" | "providerSetupStatus" | "startProviderSetup", ReturnType<typeof vi.fn>>;

describe("#385 provider setup progress", () => {
  it("reads the contract's ProviderSetupStatus defensively (unknown state reads as idle, step and percent clamped)", () => {
    expect(normalizeProviderSetup({ state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45 })).toEqual({
      state: "building", steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 45,
    });
    expect(normalizeProviderSetup({ state: "ready", steps: ["pull", "build", "bootstrap", "verify"], step: 3, percent: 100 })).toEqual({
      state: "ready", steps: ["pull", "build", "bootstrap", "verify"], step: 3, percent: 100,
    });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull", "build", "bootstrap", "verify"], step: 2, percent: 60, error: "no space left on device" })).toEqual({
      state: "failed", steps: ["pull", "build", "bootstrap", "verify"], step: 2, percent: 60, error: "no space left on device",
    });
    expect(normalizeProviderSetup(null)).toEqual({ state: "idle", steps: [], step: 0, percent: 0 });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull"], error: "server words", errorCode: "build_failed" })).toEqual({
      state: "failed", steps: ["pull"], step: 0, percent: 0, error: "server words", errorCode: "build_failed",
    });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull"], error: "server words", errorCode: "unknown" })).toMatchObject({ errorCode: "unknown", error: "server words" });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull"], error: "server words", errorCode: "future_code" }).errorCode).toBeUndefined();
    // The old stub fields (status, pct, currentStep) are gone: only the contract shape counts.
    expect(normalizeProviderSetup({ status: "running", pct: 40, currentStep: "build" })).toEqual({ state: "idle", steps: [], step: 0, percent: 0 });
    expect(normalizeProviderSetup({ state: "weird", steps: ["pull", "nope", "build"], step: 99, percent: 140 })).toMatchObject({ state: "idle", steps: ["pull", "build"], step: 1, percent: 100 });
    expect(normalizeProviderSetup({ state: "building", steps: ["pull"], step: 0, percent: -5, error: "   " })).toEqual({ state: "building", steps: ["pull"], step: 0, percent: 0 });
    expect(normalizeProviderSetup({ state: "failed", steps: ["pull"], error: 42 }).error).toBeUndefined();
    expect(normalizeProviderSetup({ state: "ready", steps: ["pull"], percent: 40 }).percent).toBe(40);
  });

  it("Add starts the setup, shows the steps, current step, percent and long-step hint, polls to ready, then offers sign-in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let ready = false;
    let statusCalls = 0;
    const api = mk({
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, ...(ready ? {} : { notSetUp: true }) }]),
      startProviderSetup: vi.fn(async () => progress({ state: "building", step: 0, percent: 5 })),
      providerSetupStatus: vi.fn(async () => {
        statusCalls++;
        if (statusCalls === 1) return IDLE;
        ready = true;
        return progress({ state: "ready", step: 3, percent: 100 });
      }),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Not set up");
    expect(screen.getByTestId("provider-setup-openai")).toHaveTextContent("Add OpenAI to build its agent image on this Orcie. This can take a few minutes.");
    expect(screen.getByTestId("provider-add-openai")).toHaveTextContent("Add OpenAI");

    fireEvent.click(screen.getByTestId("provider-add-openai"));
    await waitFor(() => expect(api.startProviderSetup).toHaveBeenCalledWith("openai"));
    const bar = await screen.findByTestId("provider-setup-bar-openai");
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setting up…"));
    expect(bar).toHaveAttribute("value", "5");
    expect(bar).toHaveAttribute("max", "100");
    expect(bar).toHaveAttribute("aria-label", "Setting up OpenAI progress");
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 1 of 4: Pulling the base image · 5% done");
    expect(screen.getByTestId("provider-setup-hint-openai")).toHaveTextContent("Pulling and building the image can take a few minutes.");
    const steps = screen.getAllByTestId("provider-setup-step-openai");
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveTextContent("Pulling the base image");
    expect(steps.map((s) => s.getAttribute("data-state"))).toEqual(["active", "pending", "pending", "pending"]);
    expect(steps[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getByTestId("provider-setup-openai")).toHaveAttribute("aria-busy", "true");

    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await waitFor(() => expect(api.providers).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-signin-openai")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-setup-openai")).toBeNull();
  });

  it("a failure with a missing code shows the generic line over the server's plain words, with Retry; Retry starts again", async () => {
    const start = vi.fn()
      .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, error: "the image build failed: no network" }))
      .mockResolvedValue(progress());
    const api = mk({ startProviderSetup: start });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    const failed = await screen.findByTestId("provider-setup-error-openai");
    expect(failed).toHaveTextContent("Setup did not finish. Try again.");
    expect(failed).toHaveTextContent("the image build failed: no network");
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setup failed"));
    expect(screen.getByTestId("provider-setup-retry-openai")).toHaveTextContent("Retry");
    expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "40");
    expect(screen.getAllByTestId("provider-setup-step-openai").map((s) => s.getAttribute("data-state"))).toEqual(["done", "error", "pending", "pending"]);

    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45"));
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setting up…"));
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 2 of 4: Building the OpenAI image · 45% done");
    expect(screen.getByTestId("provider-setup-hint-openai")).toHaveTextContent("Pulling and building the image can take a few minutes.");
    expect(screen.queryByTestId("provider-setup-error-openai")).toBeNull();
  });

  it("a failure with no reason falls back to the generic line, and later steps have no long-step hint", async () => {
    const api = mk({
      startProviderSetup: vi.fn(async () => progress({ state: "failed", step: 2, percent: 70 })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Setup did not finish. Try again.");
    expect(screen.queryByTestId("provider-setup-hint-openai")).toBeNull();
  });

  it("takes the live status from a provider-setup stream event at once", async () => {
    const api = mk();
    const { rerender } = render(<ProvidersSection api={api} onSignedOut={() => undefined} providerSetup={{}} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    await waitFor(() => expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5"));
    rerender(<ProvidersSection api={api} onSignedOut={() => undefined} providerSetup={{ openai: progress({ step: 1, percent: 70 }) }} />);
    await waitFor(() => expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "70"));
    expect(screen.getByTestId("provider-setup-current-openai")).toHaveTextContent("Step 2 of 4: Building the OpenAI image · 70% done");
    expect(screen.getAllByTestId("provider-setup-step-openai")[1]).toHaveAttribute("data-state", "active");
  });

  it("shows the provider list's setup state: building starts the bar, failed starts with an error and Retry", async () => {
    const api = mk({
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, setup: "failed" }]),
      providerSetupStatus: vi.fn(async () => progress({ state: "failed", step: 2, percent: 60, error: "no space left on device" })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setup failed"));
    const err = await screen.findByTestId("provider-setup-error-openai");
    expect(err).toHaveTextContent("Setup did not finish. Try again.");
    expect(err).toHaveTextContent("no space left on device");
    expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "60");
    expect(screen.queryByTestId("provider-signin-openai")).toBeNull();
  });

  it("if starting fails, shows the failure with Retry instead of the Add button", async () => {
    const start = vi.fn().mockRejectedValueOnce(new ApiError(503)).mockResolvedValue(progress());
    const api = mk({ startProviderSetup: start });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Couldn't reach Orcie. Try again.");
    expect(screen.queryByTestId("provider-add-openai")).toBeNull();
    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45"));
  });

  it("a 404 provider_unknown on start reads as the generic failure", async () => {
    const api = mk({ startProviderSetup: vi.fn().mockRejectedValueOnce(new ApiError(404, "provider_unknown")) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Setting up OpenAI failed. Try again.");
  });

  it("on a reload during a build, shows the server's live status and keeps polling until it fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const status = vi.fn()
      .mockResolvedValueOnce(progress())
      .mockResolvedValue(progress({ state: "failed", step: 2, percent: 80, error: "The build did not finish. Try again." }));
    const api = mk({ providerSetupStatus: status });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45"));
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setting up…"));
    expect(screen.getByTestId("provider-setup-openai")).toHaveAttribute("aria-busy", "true");
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    const err = await screen.findByTestId("provider-setup-error-openai");
    expect(err).toHaveTextContent("Setup did not finish. Try again.");
    expect(err).toHaveTextContent("The build did not finish. Try again.");
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Setup failed"));
    expect(status).toHaveBeenCalledWith("openai");
  });

  it("translates known setup errorCode values in en and zh-CN instead of showing the server words", async () => {
    const cases = [
      ["en", "build_failed", "The OpenAI image could not be built. Check Docker and try again."],
      ["en", "verify_failed", "The OpenAI setup check failed. Try again."],
      ["en", "interrupted", "Setting up OpenAI was interrupted. Try again."],
      ["zh-CN", "build_failed", "无法构建 OpenAI 镜像。请检查 Docker 后重试。"],
      ["zh-CN", "verify_failed", "OpenAI 设置检查失败，请重试。"],
      ["zh-CN", "interrupted", "设置 OpenAI 被中断，请重试。"],
    ] as const;
    for (const [locale, code, expected] of cases) {
      act(() => setLocale(locale));
      const api = mk({
        startProviderSetup: vi.fn(async () => progress({ state: "failed", step: 1, percent: 40, error: "server plain words", errorCode: code })),
      });
      const view = render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
      fireEvent.click(await screen.findByTestId("provider-add-openai"));
      const error = await screen.findByTestId("provider-setup-error-openai");
      expect(error).toHaveTextContent(expected);
      expect(error).not.toHaveTextContent("server plain words");
      view.unmount();
    }
  });

  it("for the 'unknown' code or an unknown errorCode shows the generic line over the server words (and the line alone when they are missing)", async () => {
    const api = mk({
      startProviderSetup: vi.fn()
        .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, error: "server words for unknown", errorCode: "unknown" }))
        .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, error: "future server words", errorCode: "future_code" as never }))
        .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, errorCode: "unknown" })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    const err = await screen.findByTestId("provider-setup-error-openai");
    expect(err).toHaveTextContent("Setup did not finish. Try again.");
    expect(err).toHaveTextContent("server words for unknown");
    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(api.startProviderSetup).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Setup did not finish. Try again.");
    expect(screen.getByTestId("provider-setup-error-openai")).toHaveTextContent("future server words");
    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(api.startProviderSetup).toHaveBeenCalledTimes(3));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("Setup did not finish. Try again.");
  });

  it("in zh-CN, an unknown or missing errorCode shows the translated generic line and the server text as detail", async () => {
    act(() => setLocale("zh-CN"));
    const api = mk({
      startProviderSetup: vi.fn()
        .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, error: "no space left on device", errorCode: "unknown" }))
        .mockResolvedValueOnce(progress({ state: "failed", step: 1, percent: 40, error: "server plain words" })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    const err = await screen.findByTestId("provider-setup-error-openai");
    expect(err).toHaveTextContent("设置未完成，请重试。");
    expect(err).toHaveTextContent("no space left on device");
    fireEvent.click(screen.getByTestId("provider-setup-retry-openai"));
    await waitFor(() => expect(api.startProviderSetup).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("provider-setup-error-openai")).toHaveTextContent("设置未完成，请重试。");
    expect(screen.getByTestId("provider-setup-error-openai")).toHaveTextContent("server plain words");
  });

  it("is in 简体中文 for the Add state, steps, current step, percent, generic failure and Retry", async () => {
    act(() => setLocale("zh-CN"));
    const api = mk({
      startProviderSetup: vi.fn(async () => progress({ state: "failed", step: 2, percent: 80 })),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-setup-openai")).toHaveTextContent("添加 OpenAI 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。");
    expect(screen.getByTestId("provider-add-openai")).toHaveTextContent("添加 OpenAI");
    fireEvent.click(screen.getByTestId("provider-add-openai"));
    expect(await screen.findByTestId("provider-setup-current-openai")).toHaveTextContent("第 3/4 步：准备 OpenAI · 已完成 80%");
    expect(screen.getAllByTestId("provider-setup-step-openai")[0]).toHaveTextContent("拉取基础镜像");
    expect(screen.getByTestId("provider-setup-error-openai")).toHaveTextContent("设置未完成，请重试。");
    expect(screen.getByTestId("provider-setup-retry-openai")).toHaveTextContent("重试");
    expect(screen.getByTestId("provider-setup-bar-openai")).toHaveAttribute("aria-label", "设置 OpenAI 进度");
  });
});
