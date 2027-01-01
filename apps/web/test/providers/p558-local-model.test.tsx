// #558 slice 2: the Local model card (endpoints, check again, tools chip) and local models in the hire picker. [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeLocalEndpoint, type LocalEndpoint, type ProviderModels } from "../../src/api";
import { HireForm } from "../../src/HireForm";
import { LocalModelCard, OPENAI_BRIDGE_DOC, localErrorKey } from "../../src/LocalModelCard";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const ep = (id: string, label: string, models: string[], bad: string[] = []): LocalEndpoint =>
  ({ id, label, baseUrl: `http://10.0.0.${id.length}:8000`, hasKey: id === "acct_a", models, toolsOk: Object.fromEntries(models.map((m) => [m, !bad.includes(m)])), lastCheck: "2026-12-20T10:00:00Z" });

function fakeApi(list: LocalEndpoint[]) {
  return { localEndpoints: vi.fn(async () => list), addLocalEndpoint: vi.fn(async () => undefined), checkLocalEndpoint: vi.fn(async () => undefined),
    signOutProviderAccount: vi.fn(async () => undefined), editLocalEndpoint: vi.fn(async () => undefined) };
}
const mount = (a: ReturnType<typeof fakeApi>) => render(<LocalModelCard api={a as unknown as Api} rev={0} onSignedOut={vi.fn()} onChanged={vi.fn()} note={vi.fn()} />);

describe("#558 local endpoint model names", () => {
  it("keeps Ollama tags and LM Studio paths, drops junk", () => {
    const e = normalizeLocalEndpoint({ id: "acct_a", label: "Lab", baseUrl: "http://10.0.0.5:11434", hasKey: false,
      models: ["qwen2.5-coder:7b", "org/model", "ok", "-bad", "a b", "x".repeat(129)], toolsOk: { "qwen2.5-coder:7b": true, "org/model": false }, lastCheck: "" });
    expect(e?.models).toEqual(["qwen2.5-coder:7b", "org/model", "ok"]);
    expect(e?.toolsOk).toEqual({ "qwen2.5-coder:7b": true, "org/model": false });
  });
});

describe("#558 Local model card", () => {
  it("lists endpoints with the tools chip per model", async () => {
    mount(fakeApi([ep("acct_a", "Office", ["qwen", "tiny"], ["tiny"])]));
    expect(await screen.findByTestId("local-endpoint-acct_a")).toBeTruthy();
    expect(screen.getByTestId("local-chip-acct_a-qwen").textContent).toBe("tools OK");
    expect(screen.getByTestId("local-chip-acct_a-tiny").textContent).toBe("no tool calls");
    expect(screen.getByTestId("local-badnote-acct_a")).toBeTruthy();
  });
  it("#558 7b: a model the probe has not judged reads 'not verified', not 'tools OK' (en + zh-CN) [automapal-orcie-fe-2]", async () => {
    const e = { ...ep("acct_a", "Office", ["qwen", "new"]), toolsOk: { qwen: true } };
    mount(fakeApi([e]));
    expect(await screen.findByTestId("local-endpoint-acct_a")).toBeTruthy();
    expect(screen.getByTestId("local-chip-acct_a-qwen").textContent).toBe("tools OK");
    const chip = screen.getByTestId("local-chip-acct_a-new");
    expect(chip.textContent).toBe("not verified");
    expect(chip.className).toContain("unverified");
    expect(screen.queryByTestId("local-badnote-acct_a")).toBeNull();
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("local-chip-acct_a-new").textContent).toBe(zh["local.toolsUnverified"]);
  });
  it("check again calls the check route and reloads", async () => {
    const a = fakeApi([ep("acct_a", "Office", ["qwen"])]);
    mount(a);
    fireEvent.click(await screen.findByTestId("local-check-acct_a"));
    await waitFor(() => expect(a.checkLocalEndpoint).toHaveBeenCalledWith("acct_a"));
    await waitFor(() => expect(a.localEndpoints).toHaveBeenCalledTimes(2));
  });
  it("add sends label, address and key; a refusal is shown in words", async () => {
    const a = fakeApi([]);
    a.addLocalEndpoint.mockRejectedValueOnce(new ApiError(502, "local_unreachable"));
    mount(a);
    fireEvent.click(await screen.findByTestId("local-add"));
    fireEvent.change(screen.getByTestId("local-add-label"), { target: { value: "Lab" } });
    fireEvent.change(screen.getByTestId("local-add-url"), { target: { value: "http://10.0.0.9:11434" } });
    fireEvent.change(screen.getByTestId("local-add-key"), { target: { value: "sk-x" } });
    fireEvent.click(screen.getByTestId("local-add-save"));
    expect((await screen.findByTestId("local-add-error")).textContent).toContain("couldn't reach");
    expect(a.addLocalEndpoint).toHaveBeenCalledWith({ label: "Lab", baseUrl: "http://10.0.0.9:11434", key: "sk-x" });
  });
  it("remove asks first", async () => {
    const a = fakeApi([ep("acct_a", "Office", ["qwen"])]);
    mount(a);
    fireEvent.click(await screen.findByTestId("local-remove-acct_a"));
    expect(a.signOutProviderAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("local-remove-confirm-acct_a"));
    await waitFor(() => expect(a.signOutProviderAccount).toHaveBeenCalledWith("local", "acct_a"));
  });
  it("edit sends only what changed; a refused key keeps the form open with the reason; the address can't be edited", async () => {
    const a = fakeApi([ep("acct_a", "Office", ["qwen"]), ep("acct_bb", "Lab", ["tiny"])]);
    a.editLocalEndpoint.mockRejectedValueOnce(new ApiError(502, "local_unreachable"));
    mount(a);
    fireEvent.click(await screen.findByTestId("local-edit-acct_a"));
    const form = screen.getByTestId("local-edit-form-acct_a");
    expect(form.querySelector("input[data-testid='local-edit-label-acct_a']")).toBeTruthy();
    expect(form.textContent).toContain("can't be changed");
    expect(form.querySelectorAll("input").length).toBe(3); // label, key, remove-key; no address
    // a taken label is refused before any call
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "lab" } });
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    expect(screen.getByTestId("local-edit-error-acct_a")).toBeTruthy();
    expect(a.editLocalEndpoint).not.toHaveBeenCalled();
    // a new key only: the label stays out of the body; the refusal is shown in words
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "Office" } });
    fireEvent.change(screen.getByTestId("local-edit-key-acct_a"), { target: { value: "sk-new" } });
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    expect((await screen.findByTestId("local-edit-error-acct_a")).textContent).toContain("couldn't reach");
    expect(a.editLocalEndpoint).toHaveBeenLastCalledWith("acct_a", { key: "sk-new" });
    // rename and remove the key
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "Office 2" } });
    fireEvent.click(screen.getByTestId("local-edit-dropkey-acct_a"));
    expect((screen.getByTestId("local-edit-key-acct_a") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    await waitFor(() => expect(a.editLocalEndpoint).toHaveBeenLastCalledWith("acct_a", { label: "Office 2", key: "" }));
    await waitFor(() => expect(screen.queryByTestId("local-edit-form-acct_a")).toBeNull());
    expect(a.localEndpoints).toHaveBeenCalledTimes(2);
    // no key stored: no remove-key box
    fireEvent.click(screen.getByTestId("local-edit-acct_bb"));
    expect(screen.queryByTestId("local-edit-dropkey-acct_bb")).toBeNull();
  });
  it("#562: only the OpenAI-only refusal links to the bridge guide, on add and on check again (en + zh-CN)", async () => {
    const a = fakeApi([ep("acct_a", "Office", ["qwen"])]);
    a.addLocalEndpoint.mockRejectedValueOnce(new ApiError(502, "local_openai_only")).mockRejectedValueOnce(new ApiError(502, "local_not_anthropic_api"));
    a.checkLocalEndpoint.mockRejectedValueOnce(new ApiError(502, "local_openai_only"));
    mount(a);
    fireEvent.click(await screen.findByTestId("local-add"));
    fireEvent.change(screen.getByTestId("local-add-label"), { target: { value: "Lab" } });
    fireEvent.change(screen.getByTestId("local-add-url"), { target: { value: "http://10.0.0.9:8000" } });
    fireEvent.click(screen.getByTestId("local-add-save"));
    const link = await screen.findByTestId("local-add-error-bridge");
    expect(screen.getByTestId("local-add-error").textContent).toContain(en["local.err.openaiOnly"]);
    expect(link.textContent).toBe(en["local.bridgeLink"]);
    expect(link.getAttribute("href")).toBe(OPENAI_BRIDGE_DOC);
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    fireEvent.click(screen.getByTestId("local-add-save"));
    await waitFor(() => expect(screen.getByTestId("local-add-error").textContent).toBe(en["local.err.notAnthropic"]));
    expect(screen.queryByTestId("local-add-error-bridge")).toBeNull();
    act(() => setLocale("zh-CN"));
    fireEvent.click(screen.getByTestId("local-check-acct_a"));
    expect((await screen.findByTestId("local-error-acct_a-bridge")).textContent).toBe(zh["local.bridgeLink"]);
    expect(screen.getByTestId("local-error-acct_a").textContent).toContain(zh["local.err.openaiOnly"]);
  });
  it("maps the four server refusals", () => {
    expect(localErrorKey(new ApiError(502, "local_unreachable", undefined))).toBe("local.err.unreachable");
    expect(localErrorKey(new ApiError(400, "local_bad_url", undefined))).toBe("local.err.badUrl");
    expect(localErrorKey(new ApiError(502, "local_not_anthropic_api", undefined))).toBe("local.err.notAnthropic");
    expect(localErrorKey(new ApiError(502, "local_openai_only", undefined))).toBe("local.err.openaiOnly");
    expect(localErrorKey(new Error("x"))).toBe("local.err.generic");
  });
  it("zh-CN has every local key", () => {
    for (const k of Object.keys(en).filter((x) => x.startsWith("local."))) expect((zh as unknown as Record<string, string>)[k], k).toBeTruthy();
  });
});

describe("#558 hire picker", () => {
  it("shows the chosen endpoint's models, marks tool failures, and follows the endpoint", async () => {
    const providers: ProviderModels[] = [{ id: "local", name: "Local model", signedIn: true, models: ["qwen", "tiny", "llama"], defaultModel: "qwen",
      byAccount: { acct_a: { label: "Office", models: ["qwen", "tiny"], toolsOk: { qwen: true, tiny: false } }, acct_b: { label: "Lab", models: ["llama"], toolsOk: { llama: true } } } }];
    const accounts = async () => [{ id: "acct_a", providerId: "local", label: "Office", signedIn: true, kind: "key" as const, addedAt: "" }, { id: "acct_b", providerId: "local", label: "Lab", signedIn: true, kind: "key" as const, addedAt: "" }];
    render(<HireForm agents={[]} takenNames={[]} onDone={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} loadProviders={async () => providers} loadAccounts={accounts} />);
    const sel = await screen.findByTestId("hire-model") as HTMLSelectElement;
    await waitFor(() => expect(Array.from(sel.options).map((o) => o.value)).toEqual(["qwen", "tiny"]));
    expect(Array.from(sel.options)[1]!.textContent).toBe("tiny (no tool calls)");
    expect(screen.getByTestId("hire-local-usage")).toBeTruthy();
    fireEvent.change(await screen.findByTestId("hire-local-endpoint"), { target: { value: "acct_b" } });
    await waitFor(() => expect(Array.from((screen.getByTestId("hire-model") as HTMLSelectElement).options).map((o) => o.value)).toEqual(["llama"]));
    expect((screen.getByTestId("hire-model") as HTMLSelectElement).value).toBe("llama");
  });
});

describe("#558 setResources model names", () => {
  it("lets a local model name with ':' or '/' through and still refuses junk", async () => {
    const sent: unknown[] = [];
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return json({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" });
      sent.push(JSON.parse(String(init?.body)));
      return json({ agent: { id: "a_x", name: "Ada" } });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.setResources("a_x", { model: "qwen2.5-coder:7b" });
    await api.setResources("a_x", { model: "org/model" });
    expect(sent).toEqual([{ model: "qwen2.5-coder:7b" }, { model: "org/model" }]);
    await expect(api.setResources("a_x", { model: "a b" })).rejects.toThrow("invalid model");
  });
});
