// [automapal-orcie-fe-3] Lead #373: the Local model card and the Agents overview model switch, by keyboard and screen reader.
// Busy buttons keep focus (aria-disabled) and ignore a second press, a status says what the server is doing, the overview's ask is
// named for its agent, and Escape cancels it. en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type LocalEndpoint, type ProviderModels } from "../../src/api";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import { LocalModelCard } from "../../src/LocalModelCard";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
function gate() { let open!: () => void; const p = new Promise<undefined>((r) => { open = () => r(undefined); }); return { p, open }; }

const ep = (id: string, label: string): LocalEndpoint =>
  ({ id, label, baseUrl: "http://10.0.0.5:8000", hasKey: false, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "2026-12-20T10:00:00Z" });
function localApi(list: LocalEndpoint[]) {
  const rows = [...list];
  return { rows, localEndpoints: vi.fn(async () => [...rows]), addLocalEndpoint: vi.fn(async () => undefined), checkLocalEndpoint: vi.fn(async () => undefined),
    signOutProviderAccount: vi.fn(async () => undefined), editLocalEndpoint: vi.fn(async () => undefined) };
}
const mountCard = (a: ReturnType<typeof localApi>) => render(<LocalModelCard api={a as unknown as Api} rev={0} onSignedOut={vi.fn()} onChanged={vi.fn()} note={vi.fn()} />);

const L = {
  en: { checking: "Checking Office…", removing: "Removing Office…", removeBusy: "Removing…", change: "Change the model for Ada", saved: "Saved: Ada now uses", saving: "Saving…" },
  "zh-CN": { checking: "正在检查 Office…", removing: "正在移除 Office…", removeBusy: "正在移除…", change: "更改 Ada 的模型", saved: "已保存：Ada 现在使用", saving: "正在保存…" },
} as const;

for (const loc of ["en", "zh-CN"] as const) describe(`Lead #373: Local model card (${loc})`, () => {
  it("fe3-lm-check-status: Check again says it is checking in a status that is always in the page", async () => {
    act(() => setLocale(loc));
    const a = localApi([ep("acct_a", "Office")]);
    const wait = gate();
    a.checkLocalEndpoint.mockImplementationOnce(async () => wait.p);
    mountCard(a);
    const status = screen.getByTestId("local-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    press(await screen.findByTestId("local-check-acct_a"));
    expect(status).toHaveTextContent(L[loc].checking);
    await act(async () => { wait.open(); await wait.p; });
    await waitFor(() => expect(status).toHaveTextContent(""));
  });

  it("fe3-lm-remove-busy: the remove ask stays open while removing, Remove aria-disabled with focus on it; a second press and Escape do nothing", async () => {
    act(() => setLocale(loc));
    const a = localApi([ep("acct_a", "Office"), ep("acct_b", "Lab")]);
    const wait = gate();
    a.signOutProviderAccount.mockImplementationOnce(async () => { await wait.p; a.rows.splice(0, 1); return undefined; });
    mountCard(a);
    fireEvent.click(await screen.findByTestId("local-remove-acct_a"));
    const yes = screen.getByTestId("local-remove-confirm-acct_a");
    press(yes);
    expect(screen.getByTestId("local-remove-ask-acct_a")).toBeInTheDocument();
    expect(yes).toHaveAttribute("aria-disabled", "true");
    expect(yes).not.toBeDisabled();
    expect(yes).toHaveTextContent(L[loc].removeBusy);
    expect(focused()).toBe("local-remove-confirm-acct_a");
    expect(screen.getByTestId("local-remove-cancel-acct_a")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("local-status")).toHaveTextContent(L[loc].removing);
    // Only Check again reads "Checking…": the row being removed doesn't.
    expect(screen.getByTestId("local-check-acct_a")).not.toHaveTextContent(/Checking|检查中/);
    fireEvent.click(yes);
    fireEvent.keyDown(yes, { key: "Escape" });
    fireEvent.click(screen.getByTestId("local-remove-cancel-acct_a"));
    expect(screen.getByTestId("local-remove-ask-acct_a")).toBeInTheDocument();
    expect(a.signOutProviderAccount).toHaveBeenCalledTimes(1);
    await act(async () => { wait.open(); await wait.p; });
    await waitFor(() => expect(screen.queryByTestId("local-endpoint-acct_a")).toBeNull());
    await waitFor(() => expect(focused()).toBe("local-add"));
  });

  it("fe3-lm-remove-fail: a refused removal closes the ask and sends focus back to Remove", async () => {
    act(() => setLocale(loc));
    const a = localApi([ep("acct_a", "Office")]);
    a.signOutProviderAccount.mockImplementationOnce(async () => { throw new ApiError(500, "boom"); });
    mountCard(a);
    fireEvent.click(await screen.findByTestId("local-remove-acct_a"));
    press(screen.getByTestId("local-remove-confirm-acct_a"));
    expect(await screen.findByTestId("local-error-acct_a")).toBeInTheDocument();
    expect(screen.queryByTestId("local-remove-ask-acct_a")).toBeNull();
    await waitFor(() => expect(focused()).toBe("local-remove-acct_a"));
  });
});

const PROVIDERS: ProviderModels[] = [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" }];
const AGENTS: OverviewAgent[] = [{ id: "a1", name: "Ada", providerId: "claude", model: "sonnet" }];
function overview(onSet: (id: string, body: unknown) => Promise<unknown>, usage?: Promise<unknown>) {
  const api = { usage: vi.fn(async (range: string) => { if (usage) await usage; return { range, people: [], agents: [], pairs: [], pricesDate: "2026-12-01" }; }),
    modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => []) };
  return render(<AgentsOverview api={api as never} agents={AGENTS} onSet={onSet as never} onSignedOut={vi.fn()} />);
}
async function picker() {
  const pick = await screen.findByTestId("overview-model-a1");
  await waitFor(() => expect(pick).not.toBeDisabled());
  return pick;
}

for (const loc of ["en", "zh-CN"] as const) describe(`Lead #373: Agents overview model switch (${loc})`, () => {
  it("fe3-ov-loading: the loading status is in the page before and after the usage arrives", async () => {
    act(() => setLocale(loc));
    const wait = gate();
    overview(vi.fn(async () => undefined), wait.p);
    const status = screen.getByTestId("overview-loading");
    expect(status).toHaveAttribute("role", "status");
    expect(status).not.toHaveTextContent(/^$/);
    await act(async () => { wait.open(); await wait.p; });
    await screen.findByTestId("overview-list");
    expect(screen.getByTestId("overview-loading")).toBe(status);
    expect(status).toHaveTextContent("");
  });

  it("fe3-ov-ask-name: the ask is a group named for its agent, and Save is described by the restart note", async () => {
    act(() => setLocale(loc));
    overview(vi.fn(async () => undefined));
    fireEvent.change(await picker(), { target: { value: "openai/gpt-5.5" } });
    expect(screen.getByRole("group", { name: L[loc].change })).toBe(screen.getByTestId("overview-confirm-a1"));
    expect(screen.getByTestId("overview-save-a1")).toHaveAccessibleDescription(screen.getByTestId("overview-move-a1").textContent!);
  });

  it("fe3-ov-save-busy: Save keeps focus while saving (aria-disabled), ignores a second press, and the status says saving then saved", async () => {
    act(() => setLocale(loc));
    const wait = gate();
    const onSet = vi.fn(async () => wait.p);
    overview(onSet);
    fireEvent.change(await picker(), { target: { value: "claude/opus" } });
    const save = screen.getByTestId("overview-save-a1");
    press(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).not.toBeDisabled();
    expect(focused()).toBe("overview-save-a1");
    expect(screen.getByTestId("overview-cancel-a1")).toHaveAttribute("aria-disabled", "true");
    const status = screen.getByTestId("overview-status-a1");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(L[loc].saving);
    fireEvent.click(save);
    fireEvent.click(screen.getByTestId("overview-cancel-a1"));
    expect(onSet).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("overview-confirm-a1")).toBeInTheDocument();
    await act(async () => { wait.open(); await wait.p; });
    await waitFor(() => expect(status).toHaveTextContent(L[loc].saved));
  });

  it("fe3-ov-escape: Escape in the ask cancels it and sends focus back to the model picker", async () => {
    act(() => setLocale(loc));
    overview(vi.fn(async () => undefined));
    const pick = await picker();
    fireEvent.change(pick, { target: { value: "claude/opus" } });
    const cancel = screen.getByTestId("overview-cancel-a1");
    act(() => cancel.focus());
    fireEvent.keyDown(cancel, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("overview-confirm-a1")).toBeNull());
    expect(pick).toHaveValue("claude/sonnet");
    await waitFor(() => expect(focused()).toBe("overview-model-a1"));
  });
});
