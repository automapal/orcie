// #474: a provider card lists its accounts (label, status, Rename, Sign out) once it has two or more.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "../src/Providers";
import { ApiError, type Api } from "../src/api";

const acc = (id: string, label: string, signedIn = true) => ({ id, providerId: "claude", label, signedIn, kind: "oauth" as const, addedAt: "2026-01-01T00:00:00Z" });
function mk(accounts: ReturnType<typeof acc>[], extra: Partial<Record<string, unknown>> = {}) {
  return { providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }]), providerAccounts: vi.fn(async () => accounts),
    renameProviderAccount: vi.fn(async () => undefined), signOutProviderAccount: vi.fn(async () => undefined), ...extra };
}

describe("provider accounts on the card (#474)", () => {
  it("one account shows no list", async () => {
    const api = mk([acc("default", "Default")]);
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={() => undefined} />);
    await screen.findByTestId("provider-state-claude");
    await waitFor(() => expect(api.providerAccounts).toHaveBeenCalled());
    expect(screen.queryByTestId("provider-accounts-claude")).toBeNull();
  });
  it("lists accounts, renames one and signs one out after a confirm", async () => {
    const api = mk([acc("default", "Default"), acc("work", "Work")]);
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={() => undefined} />);
    await screen.findByTestId("provider-account-claude-work");
    fireEvent.click(screen.getByTestId("provider-account-rename-work"));
    fireEvent.change(screen.getByTestId("provider-account-label-work"), { target: { value: "  Office  " } });
    fireEvent.click(screen.getByTestId("provider-account-save-work"));
    await waitFor(() => expect(api.renameProviderAccount).toHaveBeenCalledWith("claude", "work", "Office"));
    fireEvent.click(screen.getByTestId("provider-account-signout-work"));
    expect(api.signOutProviderAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("provider-account-confirm-work"));
    await waitFor(() => expect(api.signOutProviderAccount).toHaveBeenCalledWith("claude", "work"));
  });
  it("says so when the name is taken", async () => {
    const api = mk([acc("default", "Default"), acc("work", "Work")], { renameProviderAccount: vi.fn(async () => { throw new ApiError(409, "label_taken"); }) });
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={() => undefined} />);
    await screen.findByTestId("provider-account-claude-work");
    fireEvent.click(screen.getByTestId("provider-account-rename-work"));
    fireEvent.change(screen.getByTestId("provider-account-label-work"), { target: { value: "Default" } });
    fireEvent.click(screen.getByTestId("provider-account-save-work"));
    expect(await screen.findByTestId("provider-accounts-error-claude")).toHaveTextContent(/already has that name/);
  });
});
