// #474: the Resources dialog shows an Account picker only when the provider has 2+ signed-in accounts.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourcesDialog } from "../../src/ResourcesDialog";
import type { ProviderAccount, ResourceHostView } from "../../src/contract";

const host: ResourceHostView = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] };
const acct = (id: string, label: string): ProviderAccount => ({ id, providerId: "openai", label, signedIn: true, kind: "key", addedAt: "2026-01-01T00:00:00Z" });
const two = [acct("default", "Default"), acct("work", "Work")];

function setup(accounts: ProviderAccount[], onSave = vi.fn(async (_c: unknown) => undefined)) {
  render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "gpt-5.1" }} currentAccountId="default"
    load={async () => ({ host, models: ["gpt-5.1"], providerName: "OpenAI", providerId: "openai", providers: [{ id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.1"], defaultModel: "gpt-5.1" }], accounts: { openai: accounts } })} onSave={onSave} onClose={() => undefined} />);
  return onSave;
}

describe("#474 resources account picker", () => {
  it("is hidden with one account", async () => {
    setup([acct("default", "Default")]);
    await screen.findByTestId("resources-model");
    expect(screen.queryByTestId("resources-account-pick")).toBeNull();
  });

  it("changing the account sends providerAccountId alone", async () => {
    const onSave = setup(two);
    const pick = await screen.findByTestId("resources-account-pick");
    fireEvent.change(pick, { target: { value: "work" } });
    expect(screen.getByTestId("resources-account-move")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("resources-save"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0]).toEqual({ providerAccountId: "work" });
  });
});
