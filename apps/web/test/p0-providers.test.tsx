// P0/P1 screens: the provider step in Hire, Resources limited to the agent's provider, provider_signed_out, Settings keys.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm } from "../src/HireForm";
import { ResourcesDialog, resourcesErrorText } from "../src/ResourcesDialog";
import { ChatHeader } from "../src/ChatHeader";
import { ProvidersSection } from "../src/Providers";
import { ApiError, type Api, type ProviderModels } from "../src/api";

const claude: ProviderModels = { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet" };
const openai: ProviderModels = { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" };
const hire = (providers: ProviderModels[], onDone = vi.fn(), onOpenSettings = vi.fn()) => {
  render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => providers} onOpenSettings={onOpenSettings} onDone={onDone} onSkip={() => undefined} onCancel={() => undefined} />);
  fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Cy" } });
  fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Designer" } });
  return { onDone, onOpenSettings };
};

describe("Hire: provider, then model (P0)", () => {
  it("skips the provider step when only one provider is signed in, and names it and its default model", async () => {
    const { onDone } = hire([claude, { ...openai, signedIn: false }]);
    await screen.findByTestId("hire-model");
    expect(screen.queryByTestId("hire-provider")).toBeNull();
    expect(screen.getByTestId("hire-provider-name")).toHaveTextContent("Claude");
    expect((screen.getByTestId("hire-model") as HTMLSelectElement).value).toBe("sonnet");
    fireEvent.change(screen.getByTestId("hire-model"), { target: { value: "opus" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).toContain("AI provider: Claude (claude)\nModel: opus\n");
  });
  it("with two signed in, picking a provider lists only its models and resets to its default", async () => {
    const { onDone } = hire([claude, openai]);
    const provider = await screen.findByTestId("hire-provider");
    expect(screen.getByTestId("hire-provider-note")).toHaveTextContent("can't be changed after the hire");
    fireEvent.change(provider, { target: { value: "openai" } });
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
  it("explains the two provider refusals", () => {
    expect(resourcesErrorText(new ApiError(400, "model_not_for_provider"))).toMatch(/isn't one of this agent's provider's models/);
    expect(resourcesErrorText(new ApiError(400, "provider_fixed"))).toMatch(/hire a new agent/);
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
  it("shows the pause first when the agent is also paused", () => {
    render(<ChatHeader conversation={conv} agent={agent({ paused: true })} working={false} onOpenSettings={() => undefined} />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Paused");
    expect(screen.queryByTestId("provider-signed-out")).toBeNull();
  });
});

describe("Settings → AI providers (P1)", () => {
  const KEY = "sk-" + "b".repeat(40);
  const mk = (over: Partial<Record<string, unknown>> = {}) => ({
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "openai", label: "openai", signedIn: false }]),
    saveProviderKey: vi.fn(async () => undefined),
    signOutProvider: vi.fn(async () => undefined),
    ...over,
  }) as unknown as Api & { saveProviderKey: ReturnType<typeof vi.fn> };

  it("shows an API-key field for OpenAI only, and no ChatGPT sign-in", async () => {
    render(<ProvidersSection api={mk()} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-key-openai")).toHaveAttribute("type", "password");
    expect(screen.queryByTestId("provider-key-claude")).toBeNull();
    expect(screen.getByTestId("providers-section").textContent).not.toMatch(/ChatGPT/);
  });
  it("sends the key once and clears the field", async () => {
    const api = mk();
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("provider-key-openai");
    fireEvent.change(input, { target: { value: ` ${KEY} ` } });
    fireEvent.click(screen.getByTestId("provider-key-save-openai"));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledWith("openai", KEY));
    expect(api.saveProviderKey).toHaveBeenCalledTimes(1);
    expect((input as HTMLInputElement).value).toBe("");
    expect(await screen.findByTestId("providers-note")).toHaveTextContent("Signed in to OpenAI");
  });
  it("catches a malformed key on the page and sends nothing", async () => {
    const api = mk();
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("provider-key-openai"), { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("provider-key-save-openai"));
    expect(screen.getByTestId("provider-key-error-openai")).toHaveTextContent("doesn't look like an OpenAI API key");
    expect(api.saveProviderKey).not.toHaveBeenCalled();
  });
  it.each([["2fa_required", 403, "needs two-step sign-in"], ["bad_key", 400, "didn't accept this key"], ["provider_unreachable", 502, "Nothing was saved"]])("shows %s and still clears the field", async (code, status, text) => {
    const api = mk({ saveProviderKey: vi.fn(async () => { throw new ApiError(status, code); }) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("provider-key-openai");
    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(screen.getByTestId("provider-key-save-openai"));
    expect(await screen.findByTestId("provider-key-error-openai")).toHaveTextContent(text);
    expect((input as HTMLInputElement).value).toBe("");
  });
  it("shows a signed-in key's kind and signs out", async () => {
    const api = mk({ providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: true, kind: "api_key" }]) });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-openai")).toHaveTextContent("Signed in with an API key");
    fireEvent.click(screen.getByTestId("provider-signout-openai"));
    await waitFor(() => expect(api.signOutProvider).toHaveBeenCalledWith("openai"));
    expect(await screen.findByTestId("providers-note")).toHaveTextContent("Signed out of OpenAI");
  });
  it("keeps the key out of browser storage", async () => {
    const api = mk();
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("provider-key-openai"), { target: { value: KEY } });
    fireEvent.click(screen.getByTestId("provider-key-save-openai"));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalled());
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain(KEY);
  });
});
