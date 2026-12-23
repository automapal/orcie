// P0/P1 screens: the provider step in Hire, Resources limited to the agent's provider, provider_signed_out, Settings keys.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HireForm } from "../../src/HireForm";
import { ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { ChatHeader } from "../../src/ChatHeader";
import { ProvidersSection } from "../../src/Providers";
import { ApiError, type Api, type ProviderModels } from "../../src/api";

const claude: ProviderModels = { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet" };
const openai: ProviderModels = { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" };
const hire = (providers: ProviderModels[], onDone = vi.fn(), onOpenSettings = vi.fn()) => {
  render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => providers} onOpenSettings={onOpenSettings} onDone={onDone} onSkip={() => undefined} onCancel={() => undefined} />);
  fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Cy" } });
  fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Designer" } });
  return { onDone, onOpenSettings };
};

describe("Hire: provider, then model (P0)", () => {
  it("always shows which AI it runs on: a signed-out one is shown greyed, with how to sign it in", async () => {
    const { onDone, onOpenSettings } = hire([claude, { ...openai, signedIn: false }]);
    await screen.findByTestId("hire-model");
    expect(screen.getByTestId("hire-provider")).toHaveTextContent("Which AI it runs on");
    expect(screen.getByTestId("hire-provider-name")).toHaveTextContent("Claude");
    expect(screen.getByTestId("hire-ai-claude").querySelector("input")).toBeChecked();
    expect(screen.getByTestId("hire-ai-openai")).toHaveTextContent("Sign in first");
    expect(screen.getByTestId("hire-ai-openai").querySelector("input")).toBeDisabled();
    expect(screen.getByTestId("hire-ai-signin")).toHaveTextContent("To hire on OpenAI, sign in under Settings first");
    fireEvent.click(screen.getByTestId("hire-settings-link"));
    expect(onOpenSettings).toHaveBeenCalled();
    expect((screen.getByTestId("hire-model") as HTMLSelectElement).value).toBe("sonnet");
    fireEvent.change(screen.getByTestId("hire-model"), { target: { value: "opus" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).toContain("AI provider: Claude (claude)\nModel: opus\n");
  });
  it("with two signed in, picking a provider lists only its models and resets to its default", async () => {
    const { onDone } = hire([claude, openai]);
    await screen.findByTestId("hire-provider");
    expect(screen.getByTestId("hire-provider-note")).toHaveTextContent("can both change later");
    expect(screen.queryByTestId("hire-ai-signin")).toBeNull();
    fireEvent.click(screen.getByTestId("hire-ai-openai").querySelector("input")!);
    expect(screen.getByTestId("hire-provider-name")).toHaveTextContent("OpenAI");
    const options = [...(screen.getByTestId("hire-model") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(["gpt-5.5"]);
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).toContain("AI provider: OpenAI (openai)\nModel: gpt-5.5\n");
  });
  it("with none signed in, warns, links to Settings and names no provider", async () => {
    const { onOpenSettings, onDone } = hire([{ ...claude, signedIn: false }]);
    await screen.findByTestId("hire-no-provider");
    expect(screen.queryByTestId("hire-model")).toBeNull();
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).not.toContain("AI provider");
    fireEvent.click(screen.getByTestId("hire-settings-link"));
    expect(onOpenSettings).toHaveBeenCalled();
  });
  it("when the list can't be read, names no provider, as before P0", async () => {
    const onDone = vi.fn();
    render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => { throw new Error("down"); }} onDone={onDone} onSkip={() => undefined} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Cy" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Designer" } });
    await Promise.resolve();
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).not.toContain("AI provider");
  });
});

describe("Resources: only the agent's own provider's models (P0)", () => {
  const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] };
  it("lists only the models it was given and names the provider", async () => {
    render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "gpt-5.5" }} load={async () => ({ host, models: ["gpt-5.5"], providerName: "OpenAI" })} onSave={async () => undefined} onClose={() => undefined} />);
    const select = await screen.findByTestId("resources-model");
    expect([...(select as HTMLSelectElement).options].map((o) => o.value)).toEqual(["gpt-5.5"]);
    expect(screen.getByTestId("resources-provider")).toHaveTextContent("AI provider: OpenAI");
  });
  it("explains the provider refusals", () => {
    expect(resourcesErrorText(new ApiError(400, "model_not_for_provider"))).toMatch(/isn't one of this agent's provider's models/);
    expect(resourcesErrorText(new ApiError(400, "provider_not_signed_in"))).toMatch(/isn't signed in on this Orcie.*Nothing was changed/);
    expect(resourcesErrorText(new ApiError(400, "provider_via_resources"))).toMatch(/from Resources and model only/);
  });
});

describe("provider_signed_out in the header (P0)", () => {
  const conv = { id: "dm1", kind: "dm", title: "Ada" } as never;
  const agent = (extra: object) => ({ name: "Ada", status: "provider_signed_out", model: "gpt-5.5", ...extra });
  it("says the provider is signed out, links to Settings and hides the model", () => {
    const onOpenSettings = vi.fn();
    render(<ChatHeader conversation={conv} agent={agent({})} working={false} onOpenSettings={onOpenSettings} />);
    expect(screen.getByTestId("provider-signed-out")).toHaveTextContent("Its AI provider is signed out");
    expect(screen.queryByTestId("agent-model")).toBeNull();
    fireEvent.click(screen.getByTestId("provider-signed-out-settings"));
    expect(onOpenSettings).toHaveBeenCalled();
  });
  it("says so before any turn when the providers list shows the agent's provider isn't signed in", () => {
    render(<ChatHeader conversation={conv} agent={agent({ status: "idle" })} working={false} providerOff="OpenAI" onOpenSettings={() => undefined} />);
    expect(screen.getByTestId("provider-signed-out")).toHaveTextContent("OpenAI isn't signed in, so it can't answer");
    expect(screen.getByTestId("provider-signed-out-settings")).toHaveTextContent("Sign in to OpenAI in Settings");
    expect(screen.queryByTestId("agent-model")).toBeNull();
  });
  it("shows the pause first when the agent is also paused", () => {
    render(<ChatHeader conversation={conv} agent={agent({ paused: true })} working={false} onOpenSettings={() => undefined} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Paused");
    expect(screen.queryByTestId("provider-signed-out")).toBeNull();
  });
});

describe("Settings → AI providers (P1, D49: ChatGPT by device code)", () => {
  const CODE = "WXYZ-98765";
  const START = { id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: CODE, expiresAt: Date.now() + 15 * 60_000 };
  const mk = (over: Partial<Record<string, unknown>> = {}) => ({
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "openai", label: "openai", signedIn: false }]),
    startProviderSignIn: vi.fn(async () => START),
    providerSignInStatus: vi.fn(async () => "waiting"),
    cancelProviderSignIn: vi.fn(async () => undefined),
    signOutProvider: vi.fn(async () => undefined),
    ...over,
  }) as unknown as Api & Record<"startProviderSignIn" | "providerSignInStatus" | "cancelProviderSignIn" | "signOutProvider" | "providers", ReturnType<typeof vi.fn>>;
  afterEach(() => { vi.useRealTimers(); });

  it("a provider this install has no image for shows Not set up with an Add button, and no sign-in until it is added", async () => {
    const api = mk({ providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "gemini", label: "gemini", signedIn: false, notSetUp: true }, { id: "openai", label: "openai", signedIn: false, notSetUp: true }]) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-gemini")).toHaveTextContent("Not set up");
    expect(screen.getByTestId("provider-setup-gemini")).toHaveTextContent("Add Gemini to build its agent image on this Orcie");
    expect(screen.getByTestId("provider-add-gemini")).toHaveTextContent("Add Gemini");
    expect(screen.queryByTestId("gemini-signin-start")).toBeNull();
    expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Not set up");
    expect(screen.getByTestId("provider-add-openai")).toHaveTextContent("Add OpenAI");
    expect(screen.queryByTestId("provider-signin-openai")).toBeNull();
    expect(screen.getByTestId("provider-state-claude")).toHaveTextContent("Signed in");
  });
  it("DeepSeek (D138) shows its row with the CLI hint for the user's own key, no key field, and no hint once signed in", async () => {
    const providers = vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "deepseek", label: "deepseek", signedIn: false }]);
    const api = mk({ providers });
    const { unmount } = render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-deepseek")).toHaveTextContent("DeepSeek");
    expect(screen.getByTestId("provider-state-deepseek")).toHaveTextContent("Not signed in");
    expect(screen.getByTestId("provider-hint-deepseek")).toHaveTextContent("orcie provider signin deepseek");
    expect(document.querySelector("input[type=password], input[type=text]")).toBeNull();
    unmount();
    providers.mockImplementation(async () => [{ id: "deepseek", label: "deepseek", signedIn: true }]);
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-deepseek")).toHaveTextContent("Signed in");
    expect(screen.queryByTestId("provider-hint-deepseek")).toBeNull();
  });
  it("offers Sign in with ChatGPT for OpenAI only, and no API-key field anywhere", async () => {
    const { container } = render(<ProvidersSection api={mk()} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-signin-openai")).toHaveTextContent("Sign in with ChatGPT");
    expect(screen.queryByTestId("provider-signin-claude")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toMatch(/API key/i);
  });
  it("shows the code masked until the owner reveals it, and links to OpenAI's page in a new tab", async () => {
    render(<ProvidersSection api={mk()} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    const code = await screen.findByTestId("provider-signin-code-openai");
    expect(code).not.toHaveTextContent(CODE);
    const link = screen.getByTestId("provider-signin-link-openai");
    expect(link).toHaveAttribute("href", START.verificationUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByTestId("provider-signin-show-openai"));
    expect(code).toHaveTextContent(CODE);
  });
  it("one button copies the code and opens OpenAI's code page, and the steps say where the code goes", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<ProvidersSection api={mk()} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    const flow = await screen.findByTestId("provider-signin-flow-openai");
    expect(flow).toHaveTextContent("OpenAI then asks for a code: paste it there");
    fireEvent.click(screen.getByTestId("provider-signin-go-openai"));
    expect(open).toHaveBeenCalledWith(START.verificationUrl, "_blank", "noopener,noreferrer");
    expect(writeText).toHaveBeenCalledWith(CODE);
    await waitFor(() => expect(screen.getByTestId("provider-signin-copy-openai")).toHaveTextContent("Copied"));
    expect(screen.getByTestId("provider-signin-code-openai")).not.toHaveTextContent(CODE); // still masked on screen
    open.mockRestore(); vi.unstubAllGlobals();
  });
  it("never shows a link off OpenAI's sign-in host", async () => {
    render(<ProvidersSection api={mk({ startProviderSignIn: vi.fn(async () => ({ ...START, verificationUrl: "https://evil.example/" })) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    await waitFor(() => expect(screen.getByTestId("provider-signin-openai")).not.toBeDisabled());
    expect(screen.queryByTestId("provider-signin-link-openai")).toBeNull();
    expect(document.body.textContent).not.toContain(CODE);
  });
  it("polls until done, then drops the code and reloads the providers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mk({ providerSignInStatus: vi.fn().mockResolvedValueOnce("waiting").mockResolvedValue("done") });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    await screen.findByTestId("provider-signin-code-openai");
    await vi.advanceTimersByTimeAsync(3100);
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByTestId("providers-note")).toHaveTextContent("Signed in to OpenAI");
    expect(api.providerSignInStatus).toHaveBeenCalledWith("openai", START.id);
    expect(api.providers).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("provider-signin-code-openai")).toBeNull();
  });
  it.each([["expired", "ran out"], ["denied", "didn't allow"]])("ends on %s and drops the code", async (status, text) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<ProvidersSection api={mk({ providerSignInStatus: vi.fn(async () => status) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    await screen.findByTestId("provider-signin-code-openai");
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByTestId("provider-signin-error-openai")).toHaveTextContent(text);
    expect(screen.queryByTestId("provider-signin-code-openai")).toBeNull();
  });
  it("ends the flow on a 4xx while polling, such as 2fa_required after a reset", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<ProvidersSection api={mk({ providerSignInStatus: vi.fn(async () => { throw new ApiError(403, "2fa_required"); }) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    await screen.findByTestId("provider-signin-code-openai");
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByTestId("provider-signin-error-openai")).toBeInTheDocument();
    expect(screen.getByTestId("provider-signin-error-openai").textContent).not.toMatch(/two-step/i); // D94
    expect(screen.queryByTestId("provider-signin-code-openai")).toBeNull();
  });
  it("cancels with the flow id, and cancels a waiting flow when the page is left", async () => {
    const api = mk();
    const { unmount } = render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    fireEvent.click(await screen.findByTestId("provider-signin-cancel-openai"));
    await waitFor(() => expect(api.cancelProviderSignIn).toHaveBeenCalledWith("openai", START.id));
    expect(screen.queryByTestId("provider-signin-code-openai")).toBeNull();
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    await screen.findByTestId("provider-signin-code-openai");
    unmount();
    expect(api.cancelProviderSignIn).toHaveBeenCalledTimes(2);
  });
  it("after a reload, a 409 offers Start over, which cancels this session's flow without an id and starts again", async () => {
    const start = vi.fn().mockRejectedValueOnce(new ApiError(409, "signin_in_progress")).mockResolvedValue(START);
    const api = mk({ startProviderSignIn: start });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    fireEvent.click(await screen.findByTestId("provider-signin-restart-openai"));
    await screen.findByTestId("provider-signin-code-openai");
    expect(api.cancelProviderSignIn).toHaveBeenCalledWith("openai");
    expect(start).toHaveBeenCalledTimes(2);
  });
  it("Start over on another device's flow says so and starts nothing", async () => {
    const start = vi.fn(async () => { throw new ApiError(409, "signin_in_progress"); });
    const api = mk({ startProviderSignIn: start, cancelProviderSignIn: vi.fn(async () => { throw new ApiError(404, "not_found"); }) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    fireEvent.click(await screen.findByTestId("provider-signin-restart-openai"));
    expect(await screen.findByTestId("provider-signin-error-openai")).toHaveTextContent("another device");
    expect(start).toHaveBeenCalledTimes(1);
  });
  it.each([["device_code_unavailable", 503, "orcie provider signin openai --browser"], ["provider_unreachable", 502, "Couldn't reach OpenAI"]])("shows %s", async (code, status, text) => {
    render(<ProvidersSection api={mk({ startProviderSignIn: vi.fn(async () => { throw new ApiError(status, code); }) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    expect(await screen.findByTestId("provider-signin-error-openai")).toHaveTextContent(text);
  });
  it("shows a neutral Not signed in, and a signed-in Claude can be signed out from the page (D59)", async () => {
    render(<ProvidersSection api={mk({ providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true, kind: "oauth" }, { id: "openai", label: "openai", signedIn: false }]) })} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Not signed in");
    expect(screen.getByTestId("provider-signout-claude")).toHaveTextContent("Sign out");
    expect(screen.queryByTestId("claude-signin-open")).toBeNull();
  });
  it("shows a ChatGPT sign-in and signs out", async () => {
    const api = mk({ providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: true, kind: "chatgpt" }]) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Signed in with ChatGPT");
    expect(screen.queryByTestId("provider-signin-openai")).toBeNull();
    fireEvent.click(screen.getByTestId("provider-signout-openai"));
    expect(screen.getByTestId("provider-signout-ask-openai")).toHaveTextContent("stop answering until you sign in again");
    expect(api.signOutProvider).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("provider-signout-confirm-openai"));
    await waitFor(() => expect(api.signOutProvider).toHaveBeenCalledWith("openai"));
    expect(await screen.findByTestId("providers-note")).toHaveTextContent("Signed out of OpenAI");
  });
  it("keeps the code out of browser storage", async () => {
    render(<ProvidersSection api={mk()} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signin-openai"));
    fireEvent.click(await screen.findByTestId("provider-signin-show-openai"));
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain(CODE);
  });
});

describe("Settings → AI providers: a slow older answer never undoes a sign-out (QA, e2e flake under load)", () => {
  it("after Sign out, a providers list that was asked for earlier and answers late is ignored", async () => {
    const on = [{ id: "openai", label: "openai", signedIn: true }];
    const off = [{ id: "openai", label: "openai", signedIn: false }];
    const base = { startProviderSignIn: vi.fn(), providerSignInStatus: vi.fn(), cancelProviderSignIn: vi.fn(), signOutProvider: vi.fn(async () => undefined) };
    const a = { ...base, providers: vi.fn(async () => on) } as unknown as Api;
    const { rerender } = render(<ProvidersSection api={a} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent(/^Signed in/));
    // A new api object reloads the list; that answer is slow (it was taken while still signed in).
    let late!: (v: typeof on) => void;
    const providers = vi.fn().mockImplementationOnce(() => new Promise((r) => { late = r; })).mockImplementation(async () => off);
    rerender(<ProvidersSection api={{ ...base, providers } as unknown as Api} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("provider-signout-openai"));
    fireEvent.click(screen.getByTestId("provider-signout-confirm-openai"));
    await waitFor(() => expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Not signed in"));
    late(on);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("provider-state-openai")).toHaveTextContent("Not signed in");
  });
});
