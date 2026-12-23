import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { AgentMenu } from "../../src/AgentMenu";
import { Api, ApiError, providerSwitchOf } from "../../src/api";

const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [{ label: "Small", cpus: 1, memoryMb: 2048 }, { label: "Medium", cpus: 2, memoryMb: 4096 }] };
const load = async () => ({ host, models: ["sonnet", "opus", "haiku"] });
const cur = { cpus: 1, memoryMb: 2048, model: "sonnet" };

describe("Resources and model (R)", () => {
  it("shows the engine's size, and saves only what changed", async () => {
    const onSave = vi.fn(async () => undefined), onClose = vi.fn();
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={onClose} />);
    expect(await screen.findByTestId("resources-host")).toHaveTextContent("Docker has 8 CPU and 16 GB. One agent may use up to 12 GB");
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "opus" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ cpus: 3, model: "opus" }));
    expect(onClose).toHaveBeenCalled();
  });
  it("a preset sets both CPU and memory", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={() => undefined} />);
    fireEvent.click((await screen.findAllByTestId("resources-preset"))[1]!);
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ cpus: 2, memoryMb: 4096 }));
  });
  it("blocks fractions and values outside the range, and words refusals", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={async () => { throw new ApiError(400, "bad_resources"); }} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "9" } });
    expect(screen.getByTestId("resources-invalid")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "1.5" } });
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    expect(await screen.findByTestId("resources-error")).toHaveTextContent("isn't allowed here");
    expect(resourcesErrorText(new ApiError(404))).toMatch(/not found/);
    expect(resourcesErrorText(new ApiError(503, "limits_failed"))).toMatch(/refused that size.*Nothing was changed/);
  });
  it("says so when the limits can't be read", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={async () => ({ host: undefined, models: [] })} onSave={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-load-error")).toHaveTextContent("Check that Docker is running");
  });
  it("without the limits (Docker read failed) the model can still be picked and saved, CPU and memory untouched (owner)", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="HR" current={{ cpus: 2, memoryMb: 4096, model: "deepseek-chat" }} onSave={onSave} onClose={() => undefined}
      load={async () => ({ host: undefined, models: ["deepseek-chat", "deepseek-reasoner"], providerName: "DeepSeek" })} />);
    expect(await screen.findByTestId("resources-load-error")).toHaveTextContent("The model can still be changed here.");
    expect(screen.queryByTestId("resources-cpus")).toBeNull();
    expect(screen.queryByTestId("resources-invalid")).toBeNull();
    const pick = screen.getByTestId("resources-model");
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(pick, { target: { value: "deepseek-reasoner" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ model: "deepseek-reasoner" }));
  });
  it("the Manage menu shows the current size and model, and the server's warning after saving", async () => {
    const onResources = vi.fn(async () => ({ warning: "Web access is on and Ada has under 4 GB, so the browser may run out of memory." }));
    render(<AgentMenu agent={{ id: "ada", name: "Ada", size: cur }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources, loadResources: load }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.getByTestId("menu-resources")).toHaveTextContent("Resources and model (1 CPU, 2 GB, sonnet)…");
    fireEvent.click(screen.getByTestId("menu-resources"));
    fireEvent.change(await screen.findByTestId("resources-memory"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onResources).toHaveBeenCalledWith("ada", { memoryMb: 3072 }));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Ada now has 1 CPU, 3 GB and sonnet. Web access is on");
  });
});

describe("Resources: move to another provider (D100)", () => {
  const providers = [
    { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
    { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5", "gpt-5.5-mini"], defaultModel: "gpt-5.5" },
    { id: "gemini", name: "Gemini", signedIn: false, models: ["g-pro"], defaultModel: "g-pro" },
  ];
  const loadAll = async () => ({ host, models: ["sonnet", "opus"], providerName: "Claude", providerId: "claude", providers });
  it("picks a signed-in provider, offers its models, and saves provider and model together", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} load={loadAll} onSave={onSave} onClose={() => undefined} />);
    const pick = await screen.findByTestId("resources-provider-pick") as HTMLSelectElement;
    expect(screen.queryByTestId("resources-provider")).toBeNull();
    expect([...pick.options].map((o) => [o.value, o.disabled, o.textContent])).toEqual([["claude", false, "Claude (now)"], ["openai", false, "OpenAI"], ["gemini", true, "Gemini (sign in first)"]]);
    expect(screen.queryByTestId("resources-provider-move")).toBeNull();
    fireEvent.change(pick, { target: { value: "openai" } });
    const model = screen.getByTestId("resources-model") as HTMLSelectElement;
    expect([...model.options].map((o) => o.value)).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
    expect(model.value).toBe("gpt-5.5");
    expect(screen.getByTestId("resources-provider-move")).toHaveTextContent("Saving restarts Ada on OpenAI, once its current reply is done. Memory and work carry over. CPU and memory stay as they are");
    fireEvent.change(model, { target: { value: "gpt-5.5-mini" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providerId: "openai", model: "gpt-5.5-mini" }));
  });
  it("a switch goes on its own: a size edited first is reset, the size controls hide, and only {providerId, model} is sent", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} load={loadAll} onSave={onSave} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("resources-provider-pick"), { target: { value: "openai" } });
    expect(screen.queryByTestId("resources-cpus")).toBeNull(); // hidden during a move (commander's 1280/390 check)
    expect(screen.queryByTestId("resources-preset")).toBeNull();
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providerId: "openai", model: "gpt-5.5" }));
  });
  it("an agent with its browser on is told it has none on a provider other than Claude (owner's 0.1.0 report)", async () => {
    const { unmount } = render(<ResourcesDialog name="Ada" current={cur} browser load={loadAll} onSave={async () => undefined} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "openai" } });
    expect(screen.getByTestId("resources-provider-browser")).toHaveTextContent("On OpenAI, Ada has no web browser. Switching back to Claude brings it back.");
    unmount();
    render(<ResourcesDialog name="Ada" current={cur} load={loadAll} onSave={async () => undefined} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "openai" } });
    expect(screen.queryByTestId("resources-provider-browser")).toBeNull();
  });
  it("the Manage menu passes the agent's browser to the dialog", async () => {
    render(<AgentMenu agent={{ id: "ada", name: "Ada", size: cur, browser: true }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources: async () => ({}), loadResources: loadAll }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-resources"));
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "openai" } });
    expect(screen.getByTestId("resources-provider-browser")).toBeInTheDocument();
  });
  it("moving an OpenAI agent with a browser to Claude says nothing about losing it", async () => {
    const fromOpenai = async () => ({ host, models: ["gpt-5.5"], providerName: "OpenAI", providerId: "openai", providers });
    render(<ResourcesDialog name="Ada" current={{ ...cur, model: "gpt-5.5" }} browser load={fromOpenai} onSave={async () => undefined} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "claude" } });
    expect(screen.getByTestId("resources-provider-move")).toBeInTheDocument();
    expect(screen.queryByTestId("resources-provider-browser")).toBeNull();
  });
  it("the browser's disk line says it's kept for Claude during a move off Claude", async () => {
    render(<ResourcesDialog name="Ada" current={{ ...cur, diskGb: 20, browserDiskGb: 2 }} browser load={loadAll} onSave={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-browser-disk")).toHaveTextContent("Its browser keeps its own 2 GB disk.");
    fireEvent.change(screen.getByTestId("resources-provider-pick"), { target: { value: "openai" } });
    expect(screen.getByTestId("resources-browser-disk")).toHaveTextContent("Its browser keeps its own 2 GB disk, ready for when it's back on Claude.");
    fireEvent.change(screen.getByTestId("resources-provider-pick"), { target: { value: "claude" } });
    expect(screen.getByTestId("resources-browser-disk")).not.toHaveTextContent("back on Claude");
  });
  it("going back to its own provider restores its model and changes nothing", async () => {
    render(<ResourcesDialog name="Ada" current={{ ...cur, model: "opus" }} load={loadAll} onSave={async () => undefined} onClose={() => undefined} />);
    const pick = await screen.findByTestId("resources-provider-pick");
    fireEvent.change(pick, { target: { value: "openai" } });
    expect(screen.getByTestId("resources-save")).toBeEnabled();
    fireEvent.change(pick, { target: { value: "claude" } });
    expect((screen.getByTestId("resources-model") as HTMLSelectElement).value).toBe("opus");
    expect(screen.queryByTestId("resources-provider-move")).toBeNull();
    expect(screen.getByTestId("resources-save")).toBeDisabled();
  });
  it("with no other provider signed in, shows no picker, only the provider's name", async () => {
    const lone = providers.map((p) => p.id === "claude" ? p : { ...p, signedIn: false });
    render(<ResourcesDialog name="Ada" current={cur} load={async () => ({ ...(await loadAll()), providers: lone })} onSave={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-provider")).toHaveTextContent("AI provider: Claude.");
    expect(screen.queryByTestId("resources-provider-pick")).toBeNull();
  });
  it("the Manage menu says memory and work carry over after a move", async () => {
    const onResources = vi.fn(async () => ({}));
    render(<AgentMenu agent={{ id: "ada", name: "Ada", size: cur }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources, loadResources: loadAll }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-resources"));
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "openai" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onResources).toHaveBeenCalledWith("ada", { providerId: "openai", model: "gpt-5.5" }));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Ada now has 1 CPU, 2 GB. It moves to gpt-5.5 once its current reply is done, then restarts; memory and work carry over.");
  });
  it("the client sends a new provider only with a model, both in one PUT", async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const f = vi.fn(async (url: string, _init?: RequestInit) => url === "/api/session"
      ? json({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" })
      : json({ agent: { id: "a_x", name: "Ada" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    f.mockClear();
    await expect(api.setResources("a_x", { providerId: "openai" })).rejects.toThrow("needs a model");
    await expect(api.setResources("a_x", { providerId: "openai", model: "gpt-5.5", diskGb: 20 })).rejects.toThrow("on its own");
    expect(f).not.toHaveBeenCalled();
    await api.setResources("a_x", { providerId: "openai", model: "gpt-5.5" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/agents\/a_x\/resources$/);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ model: "gpt-5.5", providerId: "openai" });
  });
  it("while a move runs, shows its stage and offers no second move", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={loadAll} switching={{ providerId: "openai", stage: "waiting" }} onSave={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-provider-switching")).toHaveTextContent("Ada is moving to OpenAI: waiting for its current reply to finish. Memory and work carry over.");
    expect(screen.queryByTestId("resources-provider-pick")).toBeNull();
    expect(resourcesErrorText(new ApiError(409, "provider_switch_running"))).toMatch(/already moving to another provider or being laid off/);
    expect(resourcesErrorText(new ApiError(400, "provider_via_resources"))).toMatch(/from Resources and model only/);
  });
  it("reads providerSwitch from the server, dropping odd values", () => {
    const ok = { providerId: "openai", model: "gpt-5.5", startedAt: "2026-12-09T02:00:00Z", stage: "restarting" };
    expect(providerSwitchOf(ok)).toEqual(ok);
    expect(providerSwitchOf({ ...ok, stage: "done" })).toBeUndefined();
    expect(providerSwitchOf({ ...ok, providerId: "../x" })).toBeUndefined();
    expect(providerSwitchOf({ ...ok, model: "a b" })).toBeUndefined();
    expect(providerSwitchOf("openai")).toBeUndefined();
  });
});
