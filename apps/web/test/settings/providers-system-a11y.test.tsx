// #304 [automapal-orcie-fe-2]: Settings → AI providers and System (Doctor, Docker VM) by keyboard, in English and 简体中文:
// where focus goes after each action, Escape on every confirm, busy buttons that keep focus (aria-disabled, not disabled) and
// don't act twice, and the loading lines announced as status.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type DoctorCheck } from "../../src/api";
import type { ProviderAccount, VmStatus } from "../../src/contract";
import { ClaudeTokenSignIn, ProvidersSection } from "../../src/Providers";
import { DeepSeekKey } from "../../src/DeepSeekKey";
import { DoctorSection } from "../../src/Doctor";
import { VmSection } from "../../src/VmSection";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const esc = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
/** A promise the test lets go of, to look at the page while the call is out. */
function gate() { let open: () => void = noop; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }
const A = "a".repeat(32);
const acct = (id: string, label: string): ProviderAccount => ({ id, providerId: "claude", label, signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });

function providersApi(over: Record<string, unknown> = {}) {
  let signedIn = true;
  const api = {
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn }]),
    providerAccounts: vi.fn(async () => [acct(A, "Default"), acct("b".repeat(32), "Work")]),
    signOutProvider: vi.fn(async () => { signedIn = false; }),
    signOutProviderAccount: vi.fn(async () => undefined),
    renameProviderAccount: vi.fn(async () => undefined),
    ...over,
  };
  return api;
}

const detail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0,
};
const vmOk: VmStatus = { runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 10, detail };
const WARN: DoctorCheck = { id: "agents", name: "Agents", level: "warn", detail: "2 agents stopped", fix: "Restart them.", action: "restart-agents", agentIds: ["a1"] };

describe.each(["en", "zh-CN"] as const)("#304 Providers + System by keyboard (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("AI providers: the loading line is a status", async () => {
    go();
    render(<ProvidersSection api={providersApi() as unknown as Api} onSignedOut={noop} />);
    expect(screen.getByTestId("providers-loading")).toHaveAttribute("role", "status");
    await screen.findByTestId("provider-claude");
  });

  it("provider Sign out: focus on Cancel, Escape back to Sign out; confirming stays busy then lands on the note", async () => {
    go();
    const g = gate();
    const api = providersApi();
    const out = api.signOutProvider;
    api.signOutProvider = vi.fn(async () => { await g.p; await out(); });
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={noop} />);
    press(await screen.findByTestId("provider-signout-claude"));
    expect(focused()).toBe("provider-signout-cancel-claude");
    const ask = screen.getByTestId("provider-signout-ask-claude");
    expect(ask).toHaveAttribute("role", "alertdialog");
    expect(ask.getAttribute("aria-describedby")).toBe("provider-signout-text-claude");
    esc();
    expect(screen.queryByTestId("provider-signout-ask-claude")).toBeNull();
    expect(focused()).toBe("provider-signout-claude");
    press(screen.getByTestId("provider-signout-claude"));
    const confirm = screen.getByTestId("provider-signout-confirm-claude");
    press(confirm);
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).not.toHaveAttribute("disabled");
    expect(focused()).toBe("provider-signout-confirm-claude");
    fireEvent.click(confirm);
    esc(); // busy: the card stays
    expect(screen.getByTestId("provider-signout-ask-claude")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("providers-note"));
    expect(api.signOutProvider).toHaveBeenCalledTimes(1);
  });

  it("account Sign out and Rename: Escape gives focus back; confirming lands on the note", async () => {
    go();
    const api = providersApi();
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={noop} />);
    // The spoken name starts with the words on the button (WCAG 2.5.3), in both languages.
    for (const b of [await screen.findByTestId(`account-signout-${A}`), screen.getByTestId(`account-rename-${A}`)])
      expect(b.getAttribute("aria-label")!.startsWith(b.textContent!)).toBe(true);
    press(screen.getByTestId(`account-signout-${A}`));
    expect(focused()).toBe(`account-signout-cancel-${A}`);
    expect(screen.getByTestId(`account-signout-ask-${A}`).getAttribute("aria-describedby")).toBe(`account-signout-text-${A}`);
    esc();
    expect(focused()).toBe(`account-signout-${A}`);
    press(screen.getByTestId(`account-signout-${A}`));
    press(screen.getByTestId(`account-signout-confirm-${A}`));
    await waitFor(() => expect(focused()).toBe("providers-note"));
    expect(api.signOutProviderAccount).toHaveBeenCalledTimes(1);

    press(screen.getByTestId(`account-rename-${"b".repeat(32)}`));
    press(screen.getByTestId(`account-rename-cancel-${"b".repeat(32)}`));
    expect(focused()).toBe(`account-rename-${"b".repeat(32)}`);
  });

  it("account Rename refused: focus goes to the name field next to the error", async () => {
    go();
    const api = providersApi({ renameProviderAccount: vi.fn(async () => { throw new ApiError(409, "label_taken"); }) });
    render(<ProvidersSection api={api as unknown as Api} onSignedOut={noop} />);
    const B = "b".repeat(32);
    press(await screen.findByTestId(`account-rename-${B}`));
    fireEvent.change(screen.getByTestId(`account-rename-input-${B}`), { target: { value: "Default" } });
    press(screen.getByTestId(`account-rename-save-${B}`));
    await screen.findByTestId(`account-rename-error-${B}`);
    await waitFor(() => expect(focused()).toBe(`account-rename-input-${B}`));
  });

  it("Claude token: a non-token puts focus on the field; a busy Sign in keeps focus and sends once; Cancel goes back to the opener", async () => {
    go();
    const g = gate();
    const saveClaudeToken = vi.fn(async () => { await g.p; throw new ApiError(500); });
    render(<ClaudeTokenSignIn api={{ saveClaudeToken } as unknown as Api} onSignedIn={noop} onSignedOut={noop} />);
    press(screen.getByTestId("claude-signin-open"));
    const field = () => screen.getByTestId("claude-token") as HTMLInputElement;
    fireEvent.change(field(), { target: { value: "not a token" } });
    press(screen.getByTestId("claude-token-save"));
    expect(screen.getByTestId("claude-signin-error")).toBeInTheDocument();
    expect(focused()).toBe("claude-token");
    fireEvent.change(field(), { target: { value: "sk-ant-oat01-" + "a".repeat(40) } });
    const save = screen.getByTestId("claude-token-save");
    press(save);
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).not.toHaveAttribute("disabled");
    expect(focused()).toBe("claude-token-save");
    fireEvent.click(save);
    fireEvent.click(screen.getByTestId("claude-token-cancel")); // busy: stays open
    expect(screen.getByTestId("claude-signin-card")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await screen.findByTestId("claude-signin-error");
    await waitFor(() => expect(focused()).toBe("claude-token"));
    expect(saveClaudeToken).toHaveBeenCalledTimes(1);
    press(screen.getByTestId("claude-token-cancel"));
    expect(focused()).toBe("claude-signin-open");
  });

  it("DeepSeek key: a refused key puts focus on the field; Escape goes back to the opener", async () => {
    go();
    const saveProviderKey = vi.fn(async () => { throw new ApiError(400, "token_invalid"); });
    render(<DeepSeekKey api={{ saveProviderKey } as unknown as Api} onSignedIn={noop} onSignedOut={noop} />);
    press(screen.getByTestId("deepseek-key-open"));
    fireEvent.change(screen.getByTestId("deepseek-key"), { target: { value: "sk-" + "x".repeat(32) } });
    press(screen.getByTestId("deepseek-key-save"));
    await screen.findByTestId("deepseek-key-error");
    await waitFor(() => expect(focused()).toBe("deepseek-key"));
    esc();
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
    expect(focused()).toBe("deepseek-key-open");
  });

  it("Doctor: the loading line is a status; Restart keeps focus while busy, then lands on the note", async () => {
    go();
    const g = gate();
    const restartAgent = vi.fn(async () => { await g.p; });
    const api = { doctor: vi.fn(async () => [WARN]), restartAgent } as unknown as Api;
    render(<DoctorSection api={api} onSignedOut={noop} />);
    expect(screen.getByTestId("doctor-loading")).toHaveAttribute("role", "status");
    const action = await screen.findByTestId("doctor-action");
    press(action);
    expect(action).toHaveAttribute("aria-disabled", "true");
    expect(focused()).toBe("doctor-action");
    fireEvent.click(action);
    fireEvent.click(screen.getByTestId("doctor-run"));
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("doctor-note"));
    expect(restartAgent).toHaveBeenCalledTimes(1);
  });

  it("Docker VM: Resize opens a dialog with focus on Cancel, Escape goes back; Resize now keeps focus, sends once, lands on the note", async () => {
    go();
    const g = gate();
    const vmResize = vi.fn(async () => { await g.p; throw new ApiError(409, "no_change"); });
    render(<VmSection api={{ vmStatus: vi.fn(async () => vmOk), vmResize }} onSignedOut={noop} pollMs={0} />);
    await screen.findByTestId("vm-resize");
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    press(screen.getByTestId("vm-resize"));
    const dialog = screen.getByTestId("vm-confirm");
    expect(dialog).toHaveAttribute("role", "alertdialog");
    // #308: described by the warning and the list of what else stops (#226: useId ids)
    const [textId] = dialog.getAttribute("aria-describedby")!.split(" ");
    expect(document.getElementById(textId!)?.textContent).toBe(t("settings.vm.confirm"));
    expect(focused()).toBe("vm-resize-cancel");
    esc();
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
    expect(focused()).toBe("vm-resize");
    press(screen.getByTestId("vm-resize"));
    const now = screen.getByTestId("vm-resize-now");
    press(now);
    expect(now).toHaveAttribute("aria-disabled", "true");
    expect(now).not.toHaveAttribute("disabled");
    expect(focused()).toBe("vm-resize-now");
    fireEvent.click(now);
    esc(); // busy: the dialog stays
    expect(screen.getByTestId("vm-confirm")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("vm-note"));
    expect(vmResize).toHaveBeenCalledTimes(1);
  });
});
