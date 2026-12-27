// #558 a11y [automapal-orcie-fe]: keyboard focus and names on the Local model card (edit form, remove ask, Check again) and on the
// Agents overview model switch. Controls that hide themselves send focus to the row's matching button, not to the page; en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type LocalEndpoint, type ProviderModels } from "../../src/api";
import { AgentsOverview, type OverviewAgent } from "../../src/AgentsOverview";
import { LocalModelCard } from "../../src/LocalModelCard";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const ep = (id: string, label: string): LocalEndpoint =>
  ({ id, label, baseUrl: "http://10.0.0.5:8000", hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "2026-12-20T10:00:00Z" });
function fakeApi(list: LocalEndpoint[]) {
  return { localEndpoints: vi.fn(async () => [...list]), addLocalEndpoint: vi.fn(async () => undefined), checkLocalEndpoint: vi.fn(async () => undefined),
    signOutProviderAccount: vi.fn(async () => undefined), editLocalEndpoint: vi.fn(async () => undefined) };
}
const mount = (a: ReturnType<typeof fakeApi>) => render(<LocalModelCard api={a as unknown as Api} rev={0} onSignedOut={vi.fn()} onChanged={vi.fn()} note={vi.fn()} />);
const focusOn = (el: HTMLElement) => { act(() => el.focus()); return el; };
const deferred = () => { let done!: () => void; const p = new Promise<undefined>((r) => { done = () => r(undefined); }); return { p, done }; };

describe("#558 a11y: Local model card", () => {
  for (const [loc, edit, check] of [["en", "Edit Office", "Check again: Office"], ["zh-CN", "编辑 Office", "重新检查 Office"]] as const) {
    it(`names: the edit form and Check again (${loc})`, async () => {
      act(() => setLocale(loc));
      mount(fakeApi([ep("acct_a", "Office")]));
      const btn = await screen.findByTestId("local-check-acct_a");
      expect(btn).toHaveAccessibleName(check);
      expect(check.startsWith(btn.textContent ?? "-")).toBe(true); // WCAG 2.5.3: the name starts with the visible text
      fireEvent.click(screen.getByTestId("local-edit-acct_a"));
      const form = screen.getByTestId("local-edit-form-acct_a");
      expect(screen.getByRole("form", { name: edit })).toBe(form);
      expect(form).toHaveAccessibleDescription(/\S/);
    });
  }
  it("Escape closes the edit form and focus goes back to Edit; Cancel does the same", async () => {
    mount(fakeApi([ep("acct_a", "Office")]));
    fireEvent.click(await screen.findByTestId("local-edit-acct_a"));
    const input = screen.getByTestId("local-edit-label-acct_a");
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("local-edit-form-acct_a")).toBeNull();
    expect(screen.getByTestId("local-edit-acct_a")).toHaveFocus();
    fireEvent.click(screen.getByTestId("local-edit-acct_a"));
    fireEvent.click(focusOn(screen.getByRole("button", { name: "Cancel" })));
    expect(screen.getByTestId("local-edit-acct_a")).toHaveFocus();
  });
  it("a saved edit sends focus back to Edit; a refused one keeps it on Save", async () => {
    const a = fakeApi([ep("acct_a", "Office")]);
    const wait = deferred();
    a.editLocalEndpoint.mockImplementationOnce(async () => wait.p).mockImplementationOnce(async () => { throw new ApiError(409, "label_taken"); });
    mount(a);
    fireEvent.click(await screen.findByTestId("local-edit-acct_a"));
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "Office 2" } });
    fireEvent.click(focusOn(screen.getByTestId("local-edit-save-acct_a")));
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(screen.queryByTestId("local-edit-form-acct_a")).toBeNull());
    expect(screen.getByTestId("local-edit-acct_a")).toHaveFocus();
    fireEvent.click(screen.getByTestId("local-edit-acct_a"));
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "Office 3" } });
    fireEvent.click(focusOn(screen.getByTestId("local-edit-save-acct_a")));
    expect(await screen.findByTestId("local-edit-error-acct_a")).toBeTruthy();
    expect(screen.getByTestId("local-edit-save-acct_a")).toHaveFocus();
  });
  it("the remove ask: Cancel and Escape send focus back to Remove; a removal sends it to Add", async () => {
    mount(fakeApi([ep("acct_a", "Office"), ep("acct_b", "Lab")]));
    fireEvent.click(await screen.findByTestId("local-remove-acct_a"));
    expect(screen.getByTestId("local-remove-confirm-acct_a")).toHaveFocus();
    fireEvent.click(focusOn(screen.getByRole("button", { name: "Cancel" })));
    expect(screen.getByTestId("local-remove-acct_a")).toHaveFocus();
    fireEvent.click(screen.getByTestId("local-remove-acct_a"));
    fireEvent.keyDown(screen.getByTestId("local-remove-confirm-acct_a"), { key: "Escape" });
    expect(screen.queryByTestId("local-remove-ask-acct_a")).toBeNull();
    expect(screen.getByTestId("local-remove-acct_a")).toHaveFocus();
    fireEvent.click(screen.getByTestId("local-remove-acct_a"));
    fireEvent.click(screen.getByTestId("local-remove-confirm-acct_a"));
    await waitFor(() => expect(screen.getByTestId("local-add")).toHaveFocus());
  });
  it("Check again keeps focus while the server checks (aria-disabled, #858) and ignores a second press", async () => {
    const a = fakeApi([ep("acct_a", "Office")]);
    const wait = deferred();
    a.checkLocalEndpoint.mockImplementationOnce(async () => wait.p);
    mount(a);
    const btn = focusOn(await screen.findByTestId("local-check-acct_a"));
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    fireEvent.click(btn);
    expect(a.checkLocalEndpoint).toHaveBeenCalledTimes(1);
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(btn).not.toHaveAttribute("aria-disabled"));
    expect(screen.getByTestId("local-check-acct_a")).toHaveFocus();
  });
});

const PROVIDERS: ProviderModels[] = [{ id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat", "deepseek-r"], defaultModel: "deepseek-chat" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" }];
const AGENTS: OverviewAgent[] = [{ id: "a1", name: "Ada", providerId: "deepseek", model: "deepseek-chat" }];
function overview(onSet: (id: string, body: unknown) => Promise<undefined>) {
  const api = { usage: vi.fn(async (range: string) => ({ range, people: [], agents: [], pairs: [], pricesDate: "2026-12-01" })),
    modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => []) };
  return { api, ...render(<AgentsOverview api={api as never} agents={AGENTS} onSet={onSet as never} onSignedOut={vi.fn()} />) };
}

describe("#558 a11y: Agents overview model switch", () => {
  it("Cancel on the provider-change ask sends focus back to the model select", async () => {
    overview(vi.fn(async () => undefined));
    const pick = await screen.findByTestId("overview-model-a1");
    await waitFor(() => expect(pick).not.toBeDisabled());
    fireEvent.change(pick, { target: { value: "openai/gpt-5.5" } });
    const ask = screen.getByTestId("overview-confirm-a1");
    const buttons = ask.querySelectorAll("button");
    fireEvent.click(focusOn(buttons[buttons.length - 1] as HTMLElement));
    await waitFor(() => expect(screen.queryByTestId("overview-confirm-a1")).toBeNull());
    expect(pick).toHaveFocus();
  });
  it("after Save (done or refused), focus goes back to the model select", async () => {
    let r!: ReturnType<typeof overview>;
    const onSet = vi.fn(async (_id: string, body: unknown) => {
      if ((body as { model?: string }).model === "deepseek-r") throw new ApiError(409, "provider_signed_out");
      r.rerender(<AgentsOverview api={r.api as never} agents={[{ ...AGENTS[0]!, providerId: "openai", model: "gpt-5.5" }]} onSet={onSet as never} onSignedOut={vi.fn()} />);
      return undefined;
    });
    r = overview(onSet);
    const pick = await screen.findByTestId("overview-model-a1");
    await waitFor(() => expect(pick).not.toBeDisabled());
    for (const value of ["openai/gpt-5.5", "deepseek/deepseek-r"]) {
      fireEvent.change(pick, { target: { value } });
      fireEvent.click(focusOn(screen.getByTestId("overview-save-a1")));
      await waitFor(() => expect(screen.queryByTestId("overview-save-a1")).toBeNull());
      await waitFor(() => expect(pick).toHaveFocus());
    }
    expect(onSet).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("overview-error-a1")).toBeTruthy();
  });
});
