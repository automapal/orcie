// P0/P1 screens: the provider step in Hire, Resources limited to the agent's provider, provider_signed_out, Settings keys.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HireForm } from "../src/HireForm";
import { ResourcesDialog, resourcesErrorText } from "../src/ResourcesDialog";
import { ChatHeader } from "../src/ChatHeader";
import { ProvidersSection } from "../src/Providers";
import { Api, ApiError, normalizeAgent, providerSwitchOf, type ProviderModels } from "../src/api";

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
    expect(screen.getByTestId("hire-ai-openai")).toHaveTextContent("Not signed in");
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
  it("explains the provider refusals, D100's included", () => {
    expect(resourcesErrorText(new ApiError(400, "model_not_for_provider"))).toMatch(/isn't one of this agent's provider's models/);
    expect(resourcesErrorText(new ApiError(400, "provider_not_signed_in"))).toMatch(/Sign in under Settings/);
    expect(resourcesErrorText(new ApiError(409, "switch_running"))).toMatch(/already running/);
    expect(resourcesErrorText(new ApiError(503, "switch_failed"))).toMatch(/stays on its current one/);
    expect(resourcesErrorText(new ApiError(400, "provider_via_resources"))).toMatch(/Resources and model only/);
    expect(resourcesErrorText(new ApiError(400, "provider_fixed"))).not.toMatch(/hire a new agent/);
  });
});

describe("Resources: switching the provider (D100)", () => {
  const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] };
  const luna: ProviderModels = { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-6-luna", "gpt-5.6-luna"], defaultModel: "gpt-6-luna" };
  const open = (providers: ProviderModels[], onSave: (c: unknown, n?: string) => Promise<void> = vi.fn(async () => undefined), onClose = vi.fn()) => {
    render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "opus", diskGb: 20 }} onSave={onSave} onClose={onClose}
      load={async () => ({ host, models: [...claude.models], providerName: "Claude", providerId: "claude", providers })} />);
    return { onSave, onClose };
  };
  it("sends only {providerId, model} with the new provider's default, says what happens, and holds CPU, memory and disk", async () => {
    const { onSave, onClose } = open([claude, luna]);
    const pick = await screen.findByTestId("resources-provider-pick") as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(["Claude (now)", "OpenAI"]);
    expect(screen.queryByTestId("resources-switch-note")).toBeNull();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "3" } });
    fireEvent.change(pick, { target: { value: "openai" } });
    expect([...(screen.getByTestId("resources-model") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["gpt-6-luna", "gpt-5.6-luna"]);
    expect((screen.getByTestId("resources-model") as HTMLSelectElement).value).toBe("gpt-6-luna");
    expect(screen.getByTestId("resources-switch-note")).toHaveTextContent("current work finish first");
    expect(screen.getByTestId("resources-switch-note")).toHaveTextContent("memory, notes, files, rooms and history stay");
    expect((screen.getByTestId("resources-cpus") as HTMLInputElement).value).toBe("2");
    expect(screen.getByTestId("resources-cpus")).toBeDisabled();
    expect(screen.getByTestId("resources-memory")).toBeDisabled();
    expect(screen.getByTestId("resources-disk")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "gpt-5.6-luna" } });
    expect(screen.getByTestId("resources-save")).toHaveTextContent("Switch to OpenAI");
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith({ providerId: "openai", model: "gpt-5.6-luna" }, "OpenAI");
  });
  it("a signed-out provider can't be picked; going back to the current one restores its model", async () => {
    open([claude, { ...luna, signedIn: false }]);
    const pick = await screen.findByTestId("resources-provider-pick") as HTMLSelectElement;
    expect([...pick.options].find((o) => o.value === "openai")).toMatchObject({ disabled: true, textContent: "OpenAI (not signed in)" });
    fireEvent.change(pick, { target: { value: "openai" } });
    expect(pick.value).toBe("claude");
    expect(screen.queryByTestId("resources-switch-note")).toBeNull();
    expect(screen.getByTestId("resources-save")).toBeDisabled();
  });
  it("while a switch runs, nothing can change and it says so", async () => {
    render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "opus", switchingTo: "openai" }} onSave={async () => undefined} onClose={() => undefined}
      load={async () => ({ host, models: [...claude.models], providerName: "Claude", providerId: "claude", providers: [claude, luna] })} />);
    expect(await screen.findByTestId("resources-switch-running")).toHaveTextContent("Ada is switching to OpenAI");
    expect(screen.getByTestId("resources-provider-pick")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "haiku" } });
    expect(screen.getByTestId("resources-save")).toBeDisabled();
  });
  it("keeps the dialog open until the server takes it, and shows the refusal", async () => {
    let fail!: (e: unknown) => void;
    const onSave = vi.fn(() => new Promise<void>((_, bad) => { fail = bad; }));
    const { onClose } = open([claude, luna], onSave);
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "openai" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(screen.getByTestId("resources-save")).toHaveTextContent("Starting the switch"));
    expect(screen.getByTestId("resources-cancel")).toBeDisabled();
    fail(new ApiError(409, "switch_running"));
    expect(await screen.findByTestId("resources-error")).toHaveTextContent("already running");
    expect(onClose).not.toHaveBeenCalled();
  });
  it("the client sends a switch as exactly {providerId, model}, never with a size", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const agent = { id: "ada", name: "Ada", kind: "container", dmId: "d_1", status: "idle", model: "gpt-6-luna", providerId: "openai", workingIn: [], role: "worker" };
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return new Response(JSON.stringify(String(u) === "/api/session" ? { csrfToken: "t" } : { agent }), { status: 200, headers: { "Content-Type": "application/json" } }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const r = await api.setResources("ada", { providerId: "openai", model: "gpt-6-luna" });
    expect([calls.at(-1)![0], calls.at(-1)![1]!.method, JSON.parse(String(calls.at(-1)![1]!.body))]).toEqual(["/api/agents/ada/resources", "PUT", { providerId: "openai", model: "gpt-6-luna" }]);
    expect(r.agent.providerId).toBe("openai");
    await expect(api.setResources("ada", { providerId: "openai" })).rejects.toThrow("provider and model only");
    await expect(api.setResources("ada", { providerId: "openai", model: "gpt-6-luna", cpus: 2 })).rejects.toThrow("provider and model only");
    await expect(api.setResources("ada", { providerId: "../x", model: "gpt-6-luna" })).rejects.toThrow("invalid provider");
  });
  it("with one provider known, there's no picker, as before", async () => {
    open([claude]);
    await screen.findByTestId("resources-model");
    expect(screen.queryByTestId("resources-provider-pick")).toBeNull();
    expect(screen.getByTestId("resources-provider")).toHaveTextContent("AI provider: Claude");
  });
});

describe("a provider switch in the header (D100)", () => {
  const conv = { id: "dm1", kind: "dm", title: "Ada" } as never;
  const at = "2026-12-09T10:00:00.000Z";
  it("says where it is moving and at which stage, without the old model", () => {
    const { rerender } = render(<ChatHeader conversation={conv} agent={{ name: "Ada", status: "idle", model: "opus", providerSwitch: { providerId: "openai", model: "gpt-6-luna", startedAt: at, stage: "waiting" } } as never} working={false} />);
    expect(screen.getByTestId("provider-switching")).toHaveTextContent("Switching to OpenAI… finishing current work");
    expect(screen.queryByTestId("agent-model")).toBeNull();
    rerender(<ChatHeader conversation={conv} agent={{ name: "Ada", status: "idle", model: "opus", providerSwitch: { providerId: "openai", model: "gpt-6-luna", startedAt: at, stage: "restarting" } } as never} working={true} />);
    expect(screen.getByTestId("provider-switching")).toHaveTextContent("Switching to OpenAI… restarting");
  });
  it("trusts only a well-formed switch", () => {
    const ok = { providerId: "openai", model: "gpt-6-luna", startedAt: at, stage: "waiting" };
    expect(providerSwitchOf(ok)).toEqual(ok);
    for (const bad of [null, "x", { ...ok, stage: "done" }, { ...ok, providerId: "../x" }, { ...ok, model: "a b" }, { ...ok, startedAt: "soon" }]) expect(providerSwitchOf(bad), JSON.stringify(bad)).toBeUndefined();
    expect((normalizeAgent({ id: "ada", name: "Ada", providerSwitch: { ...ok, stage: "nope" } } as never) as { providerSwitch?: unknown }).providerSwitch).toBeUndefined();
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
