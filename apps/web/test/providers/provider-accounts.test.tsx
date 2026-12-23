// #474: per-agent provider account picker in Hire and Resources, providerAccountId on the API, and the two refusals. Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type ProviderModels } from "../../src/api";
import type { ProviderAccount } from "../../src/contract";
import { AgentMenu } from "../../src/AgentMenu";
import { HireForm, hostHireErrorText, type HostHire } from "../../src/HireForm";
import { ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [] };
const providers: readonly ProviderModels[] = [
  { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
];
const account = (id: string, providerId: string, label: string, signedIn = true, kind: "oauth" | "key" = providerId === "claude" ? "oauth" : "key"): ProviderAccount =>
  ({ id, providerId, label, signedIn, kind, addedAt: "2026-12-20T00:00:00Z" });
const ACCOUNTS: Readonly<Record<string, readonly ProviderAccount[]>> = {
  claude: [account("acct_old", "claude", "Old", false), account("acct_default", "claude", "Default"), account("acct_work", "claude", "Work")],
  openai: [account("acct_open", "openai", "OpenAI work"), account("acct_open_personal", "openai", "OpenAI personal"), account("acct_open_old", "openai", "OpenAI old", false)],
};
const accountsFor = async (providerId: string) => ACCOUNTS[providerId] ?? [];
const cur = { cpus: 1, memoryMb: 2048, model: "sonnet" };
const loadAll = async () => ({ host, models: ["sonnet", "opus"], providerName: "Claude", providerId: "claude", providers, accounts: ACCOUNTS });

const hireProps = { agents: [], takenNames: [], onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };

describe("#474 Hire accounts", () => {
  it("container hire never shows an account picker and sends no Provider account line to HR", async () => {
    const onDone = vi.fn();
    const loadAccounts = vi.fn(accountsFor);
    render(<HireForm {...hireProps} onDone={onDone} loadProviders={async () => [...providers]} loadAccounts={loadAccounts} />);
    await screen.findByTestId("hire-model");
    expect(screen.queryByTestId("hire-account")).toBeNull();
    expect(loadAccounts).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Ada" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Writer" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    const prompt = onDone.mock.calls[0]![0] as string;
    expect(prompt).toContain("AI provider: Claude (claude)\nModel: sonnet\nSize:");
    expect(prompt).not.toContain("Provider account:");
  });

  it("host hire lists Claude's two signed-in accounts, preselects the first, and sends the chosen id to createAgent", async () => {
    const onHireHost = vi.fn(async () => undefined);
    const loadAccounts = vi.fn(accountsFor);
    render(<HireForm {...hireProps} side onHireHost={onHireHost} loadProviders={async () => [...providers]} loadAccounts={loadAccounts} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
    const pick = await screen.findByTestId("hire-account") as HTMLSelectElement;
    expect(loadAccounts).toHaveBeenCalledWith("claude");
    expect([...pick.options].map((o) => [o.value, o.textContent])).toEqual([["acct_default", "Default"], ["acct_work", "Work"]]);
    expect(pick.value).toBe("acct_default");
    fireEvent.change(pick, { target: { value: "acct_work" } });
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "~/site" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(onHireHost).toHaveBeenCalledWith(expect.objectContaining({ name: "Site", providerAccountId: "acct_work", model: "sonnet" })));
  });

  it("hides the host picker with fewer than two signed-in accounts and omits providerAccountId", async () => {
    const onHireHost = vi.fn(async (_h: HostHire) => undefined);
    const loadAccounts = vi.fn(async (providerId: string) => providerId === "claude" ? [account("acct_old", "claude", "Old", false), account("acct_only", "claude", "Only")] : []);
    render(<HireForm {...hireProps} side onHireHost={onHireHost} loadProviders={async () => [...providers]} loadAccounts={loadAccounts} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
    await waitFor(() => expect(loadAccounts).toHaveBeenCalledWith("claude"));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("hire-account")).toBeNull();
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "~/site" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(onHireHost).toHaveBeenCalled());
    const sent = onHireHost.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(sent).toMatchObject({ name: "Site", model: "sonnet" });
    expect(sent).not.toHaveProperty("providerAccountId");
  });

  it("explains the account refusal for a host hire, and has a zh-CN sentence", () => {
    expect(hostHireErrorText(new ApiError(400, "account_not_for_provider"))).toMatch(/isn't one of Claude's accounts/);
    act(() => setLocale("zh-CN"));
    expect(hostHireErrorText(new ApiError(400, "account_not_for_provider"))).toMatch(/这个账号不是/);
    expect(hostHireErrorText(new ApiError(400, "provider_not_signed_in"))).not.toBe(hostHireErrorText(new Error("x")));
  });
});

describe("#474 Resources accounts", () => {
  it("shows the agent's signed-in accounts, marks the current one, and switches account on its own", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} currentAccountId="acct_default" load={loadAll} onSave={onSave} onClose={() => undefined} />);
    const pick = await screen.findByTestId("resources-account-pick") as HTMLSelectElement;
    expect([...pick.options].map((o) => [o.value, o.textContent])).toEqual([["acct_default", "Default (now)"], ["acct_work", "Work"]]);
    expect(pick.value).toBe("acct_default");
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(pick, { target: { value: "acct_work" } });
    expect(screen.getByTestId("resources-account-move")).toHaveTextContent("Saving restarts Ada on that account");
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providerAccountId: "acct_work" }));
  });

  it("moving to another provider loads its accounts and sends provider, model and account together", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} currentAccountId="acct_default" load={loadAll} onSave={onSave} onClose={() => undefined} />);
    await screen.findByTestId("resources-account-pick");
    fireEvent.change(screen.getByTestId("resources-provider-pick"), { target: { value: "openai" } });
    await waitFor(() => expect(screen.getByTestId("resources-account-pick")).toHaveValue("acct_open"));
    expect(screen.getByTestId("resources-provider-move")).toHaveTextContent("restarts Ada on OpenAI");
    fireEvent.change(screen.getByTestId("resources-account-pick"), { target: { value: "acct_open_personal" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ providerId: "openai", model: "gpt-5.5", providerAccountId: "acct_open_personal" }));
  });

  it("the Manage menu passes the agent's account, and notes an account switch", async () => {
    const onResources = vi.fn(async () => ({}));
    render(<AgentMenu agent={{ id: "ada", name: "Ada", providerId: "claude", providerAccountId: "acct_default", size: cur }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources, loadResources: loadAll }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-resources"));
    const pick = await screen.findByTestId("resources-account-pick");
    expect(pick).toHaveValue("acct_default");
    fireEvent.change(pick, { target: { value: "acct_work" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onResources).toHaveBeenCalledWith("ada", { providerAccountId: "acct_work" }));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Ada will switch accounts");
  });

  it("words the two refusals in en + zh-CN", () => {
    expect(resourcesErrorText(new ApiError(400, "account_not_for_provider"))).toMatch(/doesn't belong to this provider/);
    expect(resourcesErrorText(new ApiError(400, "provider_not_signed_in"))).toMatch(/provider or account isn't signed in/);
    act(() => setLocale("zh-CN"));
    const a = resourcesErrorText(new ApiError(400, "account_not_for_provider"));
    const b = resourcesErrorText(new ApiError(400, "provider_not_signed_in"));
    expect(a).toMatch(/该账号不属于此服务商/);
    expect(b).toMatch(/服务商或账号/);
    expect(a).not.toBe(b);
  });
});

describe("#474 API providerAccountId", () => {
  it("uses the shared providerAccounts copy, and sends providerAccountId on hire and resources", async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/session") return json({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" });
      calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url === "/api/providers/openai/accounts") return json({ accounts: [
        { id: "acct_work", providerId: "openai", label: "Work", signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" },
        { id: "bad id", providerId: "openai", label: "Bad id", signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" },
        { id: "acct_key", providerId: "openai", label: "Key", signedIn: false, kind: "key", addedAt: "2026-12-20T00:00:00Z" },
      ] });
      if (url === "/api/agents" && method === "POST") return json({ id: "a_x", name: "Ada" });
      if (url === "/api/agents/a_x/resources") return json({ agent: { id: "a_x", name: "Ada" } });
      throw new Error(`unexpected ${method} ${url}`);
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.providerAccounts("openai")).toEqual([
      account("acct_work", "openai", "Work", true, "oauth"),
      account("acct_key", "openai", "Key", false, "key"),
    ]);
    await api.createAgent({ name: "Ada", providerId: "openai", providerAccountId: "acct_work" });
    await api.setResources("a_x", { providerAccountId: "acct_key" });
    expect(calls).toEqual([
      { url: "/api/providers/openai/accounts", method: "GET" },
      { url: "/api/agents", method: "POST", body: { name: "Ada", providerId: "openai", providerAccountId: "acct_work" } },
      { url: "/api/agents/a_x/resources", method: "PUT", body: { providerAccountId: "acct_key" } },
    ]);
    await expect(api.setResources("a_x", { providerAccountId: "../bad" })).rejects.toThrow("invalid account");
    await expect(api.setResources("a_x", { providerAccountId: "acct_work", diskGb: 20 })).rejects.toThrow("on its own");
  });
});
