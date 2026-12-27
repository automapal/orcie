// #558: on the Agents overview, picking another endpoint of a local agent's own provider restarts the agent (the server's
// switchProvider), so the confirm step says so, naming the endpoint, in en and zh-CN. A model on the same endpoint says nothing.
// Author: [automapal-orcie-fe]
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderModels, UsageReport } from "../../src/api";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const LOCAL: ProviderModels = {
  id: "local", name: "Local", signedIn: true, models: ["qwen3:8b", "llama/3.1", "gemma3"], defaultModel: "qwen3:8b",
  byAccount: {
    acct_lab: { label: "Lab", models: ["qwen3:8b", "llama/3.1"], toolsOk: { "qwen3:8b": true, "llama/3.1": true } },
    acct_office: { label: "Office", models: ["qwen3:8b", "gemma3"], toolsOk: { "qwen3:8b": true, gemma3: true } },
  },
};
const PROVIDERS: ProviderModels[] = [{ id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" }, LOCAL];
const CY: OverviewAgent[] = [{ id: "a3", name: "Cy", providerId: "local", providerAccountId: "acct_lab", model: "qwen3:8b" }];
function setup(onSet = vi.fn(async () => undefined)) {
  const api = { usage: vi.fn(async (range: UsageReport["range"]) => ({ range, people: [], agents: [], pairs: [], pricesDate: "2026-12-01" })), modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => []) };
  render(<AgentsOverview api={api as never} agents={CY} onSet={onSet} onSignedOut={vi.fn()} />);
  return { onSet };
}
// The providers load after the first render; until then the select is disabled with no options.
async function picker() { const pick = await screen.findByTestId("overview-model-a3"); await waitFor(() => expect(pick).not.toBeDisabled()); return pick as HTMLSelectElement; }

describe("#558 endpoint-only move note on the Agents overview", () => {
  it("another endpoint shows the restart note with the endpoint, then saves {model, providerAccountId}", async () => {
    const { onSet } = setup();
    fireEvent.change(await picker(), { target: { value: "local#acct_office/gemma3" } });
    expect(screen.getByTestId("overview-move-a3")).toHaveTextContent("Saving restarts Cy on Local · Office, once its current reply is done.");
    fireEvent.click(screen.getByTestId("overview-save-a3"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a3", { model: "gemma3", providerAccountId: "acct_office" }));
  });
  it("the same model on another endpoint is a move too", async () => {
    setup();
    fireEvent.change(await picker(), { target: { value: "local#acct_office/qwen3:8b" } });
    expect(screen.getByTestId("overview-move-a3")).toHaveTextContent("Local · Office");
  });
  it("another model on the same endpoint shows no note", async () => {
    setup();
    fireEvent.change(await picker(), { target: { value: "local#acct_lab/llama/3.1" } });
    expect(screen.getByTestId("overview-confirm-a3")).toBeInTheDocument();
    expect(screen.queryByTestId("overview-move-a3")).toBeNull();
  });
  it("another provider still shows the note", async () => {
    setup();
    fireEvent.change(await picker(), { target: { value: "openai/gpt-5.5" } });
    expect(screen.getByTestId("overview-move-a3")).toHaveTextContent("Saving restarts Cy on OpenAI");
  });
  it("reads in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    fireEvent.change(await picker(), { target: { value: "local#acct_office/gemma3" } });
    expect(screen.getByTestId("overview-move-a3")).toHaveTextContent("保存后，Cy 会在当前回复结束后在 Local · Office 上重启。");
    fireEvent.change(await picker(), { target: { value: "local#acct_lab/llama/3.1" } });
    expect(screen.queryByTestId("overview-move-a3")).toBeNull();
  });
});
