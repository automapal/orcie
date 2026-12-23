// #474: several accounts per provider on the provider card: list, add with a name, rename, sign one out.
// Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { ProviderAccount } from "../../src/contract";
import { ProvidersSection } from "../../src/Providers";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const noop = () => undefined;
const acct = (id: string, label: string, signedIn = true, kind: "oauth" | "key" = "oauth"): ProviderAccount => ({ id, providerId: "claude", label, signedIn, kind, addedAt: "2026-12-20T00:00:00Z" });
const TOKEN = "sk-ant-oat01-" + "a".repeat(40);
function setup(list: ProviderAccount[] = [acct("a".repeat(32), "Default"), acct("b".repeat(32), "Work")]) {
  let accounts = list;
  const api = {
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: accounts.some((a) => a.signedIn) }]),
    providerAccounts: vi.fn(async () => accounts),
    renameProviderAccount: vi.fn(async (_p: string, id: string, label: string) => { accounts = accounts.map((a) => (a.id === id ? { ...a, label } : a)); }),
    signOutProviderAccount: vi.fn(async (_p: string, id: string) => { accounts = accounts.map((a) => (a.id === id ? { ...a, signedIn: false } : a)); }),
    saveClaudeToken: vi.fn(async (_t: string, label?: string) => { accounts = [...accounts, acct("c".repeat(32), label ?? "Default")]; }),
  };
  render(<ProvidersSection api={api as unknown as Api} onSignedOut={noop} />);
  return api;
}

describe("#474 accounts on a provider card", () => {
  it("lists every account with its kind and state", async () => {
    setup([acct("a".repeat(32), "Default"), acct("b".repeat(32), "Key", false, "key")]);
    const list = await screen.findByTestId("provider-accounts-claude");
    await waitFor(() => expect(list).toHaveTextContent("Default"));
    expect(list).toHaveTextContent("Key");
    expect(list).toHaveTextContent("API key");
    expect(screen.getByTestId(`account-claude-${"b".repeat(32)}`)).toHaveTextContent("Not signed in");
  });
  it("renames an account (PATCH) and shows the new name", async () => {
    const api = setup();
    fireEvent.click(await screen.findByTestId(`account-rename-${"b".repeat(32)}`));
    const input = screen.getByTestId(`account-rename-input-${"b".repeat(32)}`);
    fireEvent.change(input, { target: { value: "  Client  " } });
    fireEvent.click(screen.getByTestId(`account-rename-save-${"b".repeat(32)}`));
    await waitFor(() => expect(api.renameProviderAccount).toHaveBeenCalledWith("claude", "b".repeat(32), "Client"));
    expect(await screen.findByTestId("provider-accounts-claude")).toHaveTextContent("Client");
  });
  it("says so when the name is taken (409 label_taken)", async () => {
    const api = setup();
    api.renameProviderAccount.mockRejectedValueOnce(new ApiError(409, "label_taken"));
    fireEvent.click(await screen.findByTestId(`account-rename-${"b".repeat(32)}`));
    fireEvent.change(screen.getByTestId(`account-rename-input-${"b".repeat(32)}`), { target: { value: "Default" } });
    fireEvent.click(screen.getByTestId(`account-rename-save-${"b".repeat(32)}`));
    expect(await screen.findByTestId(`account-rename-error-${"b".repeat(32)}`)).toHaveTextContent("already have an account");
  });
  it("signs out one account after asking, and leaves the others", async () => {
    const api = setup();
    fireEvent.click(await screen.findByTestId(`account-signout-${"b".repeat(32)}`));
    expect(screen.getByTestId(`account-signout-ask-${"b".repeat(32)}`)).toHaveTextContent("not moved to another account");
    expect(api.signOutProviderAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`account-signout-confirm-${"b".repeat(32)}`));
    await waitFor(() => expect(api.signOutProviderAccount).toHaveBeenCalledWith("claude", "b".repeat(32)));
    await waitFor(() => expect(screen.queryByTestId(`account-signout-${"b".repeat(32)}`)).toBeNull());
    expect(screen.getByTestId(`account-signout-${"a".repeat(32)}`)).toBeInTheDocument();
  });
  it("adds an account: asks for a name, then sends it with the token as `label`", async () => {
    const api = setup();
    fireEvent.click(await screen.findByTestId("account-add-claude"));
    fireEvent.change(screen.getByTestId("account-add-input-claude"), { target: { value: " Team " } });
    fireEvent.click(screen.getByTestId("account-add-next-claude"));
    const field = await screen.findByLabelText("Claude sign-in token");
    fireEvent.change(field, { target: { value: TOKEN } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    await waitFor(() => expect(api.saveClaudeToken).toHaveBeenCalledWith(TOKEN, "Team"));
    await waitFor(() => expect(screen.getByTestId("provider-accounts-claude")).toHaveTextContent("Team"));
    expect(screen.getByTestId("providers-note")).toHaveTextContent("Team");
  });
  it("refuses an empty or already used name before asking for a credential", async () => {
    setup();
    fireEvent.click(await screen.findByTestId("account-add-claude"));
    fireEvent.click(screen.getByTestId("account-add-next-claude"));
    expect(screen.getByTestId("account-add-error-claude")).toHaveTextContent("1 to 60");
    fireEvent.change(screen.getByTestId("account-add-input-claude"), { target: { value: "Work" } });
    fireEvent.click(screen.getByTestId("account-add-next-claude"));
    expect(screen.getByTestId("account-add-error-claude")).toHaveTextContent("already have an account");
    expect(screen.queryByTestId("account-add-flow-claude")).toBeNull();
  });
  it("is the same in 简体中文, with no English left in the panel", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    const panel = await screen.findByTestId("provider-accounts-claude");
    expect(panel).toHaveTextContent("账号");
    expect(screen.getByTestId("account-add-claude")).toHaveTextContent("添加账号");
    for (const en of ["Rename", "Sign out", "Add account", "Accounts"]) expect(panel).not.toHaveTextContent(en);
  });
});
