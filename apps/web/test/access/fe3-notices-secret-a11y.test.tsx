// [automapal-orcie-fe-3] a11y pass on SecretInput, the D119 leave-shared dialog and the Needs-you security notices: while
// busy their controls stay focusable (aria-disabled, a second press does nothing) so the keyboard is not dropped to the
// page; the secret field says it is hidden and is read with its error; the dialog is described by what it will do and says
// it is busy in a status line. In en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { LeaveSharedDialog, NO_SHARED_TEXT } from "../../src/NoSharedRooms";
import type { NoticeView } from "../../src/notices-d94";
import { PasswordsPage } from "../../src/PasswordsPage";
import { SecretInput } from "../../src/SecretInput";
import { SecurityNotices } from "../../src/SecurityNotices";

afterEach(() => act(() => setLocale("en")));

const HINT = { en: "Hidden while you type. A screen reader may still read it out.", "zh-CN": "输入时会隐藏。屏幕阅读器可能仍会读出来。" } as const;
const BUSY = { en: "Taking Writer out…", "zh-CN": "正在让 Writer 退出…" } as const;
const pending = () => { let done!: () => void; let fail!: (e: unknown) => void; const p = new Promise<void>((y, n) => { done = y; fail = n; }); return { p, done, fail }; };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id}?`);

function Secret({ busy = false, invalid = false, testId = "s" }: { busy?: boolean; invalid?: boolean; testId?: string }) {
  return <SecretInput inputRef={createRef()} onFilled={() => undefined} label="Key" testId={testId} disabled={busy} invalid={invalid} errorId={`${testId}-err`} />;
}

describe.each(["en", "zh-CN"] as const)("SecretInput (%s)", (loc) => {
  it("is described by the hidden-state hint, with an id of its own per field", () => {
    act(() => setLocale(loc));
    render(<><Secret testId="a" /><Secret testId="b" /></>);
    const a = screen.getByTestId("a"), b = screen.getByTestId("b");
    expect(describedBy(a)).toEqual([HINT[loc]]);
    expect(describedBy(b)).toEqual([HINT[loc]]);
    expect(a.getAttribute("aria-describedby")).not.toBe(b.getAttribute("aria-describedby"));
    expect(a).not.toHaveAttribute("aria-invalid", "true");
  });
  it("once invalid, it is read with the caller's error too", () => {
    act(() => setLocale(loc));
    render(<><Secret invalid /><p id="s-err">Wrong key</p></>);
    const f = screen.getByTestId("s");
    expect(f).toHaveAttribute("aria-invalid", "true");
    expect(describedBy(f)).toEqual(["Wrong key", HINT[loc]]);
  });
  it("while busy it is read-only and aria-disabled, not disabled, so focus stays on it", () => {
    act(() => setLocale(loc));
    const { rerender } = render(<Secret />);
    const f = screen.getByTestId("s");
    f.focus();
    rerender(<Secret busy />);
    expect(f).not.toBeDisabled();
    expect(f).toHaveAttribute("readonly");
    expect(f).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(f);
    rerender(<Secret />);
    expect(f).not.toHaveAttribute("readonly");
    expect(f).not.toHaveAttribute("aria-disabled");
  });
});

describe.each(["en", "zh-CN"] as const)("D119 leave-shared dialog (%s)", (loc) => {
  function open(onConfirm: () => Promise<void>) {
    act(() => setLocale(loc));
    const onClose = vi.fn();
    render(<LeaveSharedDialog name="Writer" rooms={[{ id: "r1", title: "Design" }, { id: "m1", title: "From Beta" }]} onConfirm={onConfirm} onClose={onClose} />);
    return onClose;
  }
  it("is named by its heading and described by what it will do", () => {
    open(async () => undefined);
    const d = screen.getByRole("dialog");
    expect(d).toHaveAccessibleName(NO_SHARED_TEXT.confirmTitle("Writer"));
    expect(d).toHaveAccessibleDescription(NO_SHARED_TEXT.confirmBody("Writer", 2));
  });
  it("while taking the agent out: focus stays on Confirm, a second press and Escape do nothing, the status line says so", async () => {
    const w = pending();
    const onConfirm = vi.fn(() => w.p);
    const onClose = open(onConfirm);
    const confirm = screen.getByTestId("shared-leave-confirm"), cancel = screen.getByTestId("shared-leave-cancel");
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute("aria-disabled", "true"));
    expect(confirm).not.toBeDisabled();
    expect(cancel).not.toBeDisabled();
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByRole("status")).toHaveTextContent(BUSY[loc]);
    fireEvent.click(confirm);
    fireEvent.click(cancel);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { w.done(); await w.p; });
  });
  it("a failure keeps focus on Confirm, read with the error; it can be pressed again", async () => {
    const w = pending();
    const onConfirm = vi.fn().mockImplementationOnce(() => w.p).mockResolvedValue(undefined);
    open(onConfirm);
    const confirm = screen.getByTestId("shared-leave-confirm");
    confirm.focus();
    fireEvent.click(confirm);
    await act(async () => { w.fail(new Error("no")); await w.p.catch(() => undefined); });
    const err = await screen.findByTestId("shared-leave-error");
    expect(document.activeElement).toBe(confirm);
    expect(confirm).toHaveAttribute("aria-disabled", "false");
    expect(confirm).toHaveAccessibleDescription(err.textContent ?? "");
    expect(screen.getByRole("status")).toHaveTextContent("");
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});

const at = "2026-12-08T10:00:00.000Z";
const vault: NoticeView = { id: 1, action: "vault_used", device: "Safari on iPhone", deviceId: "phone0000000000000001", createdAt: at };
const dl: NoticeView = { id: 3, action: "browser_download", device: "", createdAt: at, download: { agentId: "ada", file: "r.pdf" } };

describe.each(["en", "zh-CN"] as const)("security notices while busy (%s)", (loc) => {
  function mount(list: NoticeView[], over: Record<string, unknown>) {
    act(() => setLocale(loc));
    const api = {
      notices: vi.fn(async () => list),
      dismissNotice: vi.fn(async () => undefined),
      sessions: vi.fn(async () => [{ id: vault.deviceId, current: false }, { id: "here00000000000000001", current: true }] as never),
      revokeSession: vi.fn(async () => undefined),
      browserClearDownloads: vi.fn(async () => undefined),
      ...over,
    };
    render(<div data-testid="needs-panel" tabIndex={0}><SecurityNotices api={api} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} /></div>);
    return api;
  }
  it.each([["notice-dismiss", "dismissNotice"], ["notice-sign-out", "revokeSession"]] as const)("%s keeps focus, is aria-disabled, and answers one press only", async (testid, call) => {
    const w = pending();
    const api = mount([vault], { [call]: vi.fn(() => w.p) });
    await screen.findByTestId("notice-sign-out");
    const btn = screen.getByTestId(testid);
    const other = screen.getByTestId(testid === "notice-dismiss" ? "notice-sign-out" : "notice-dismiss");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute("aria-disabled", "true"));
    expect(other).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toBeDisabled();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    fireEvent.click(other);
    expect(api[call]).toHaveBeenCalledTimes(1);
    expect(api[testid === "notice-dismiss" ? "revokeSession" : "dismissNotice"]).not.toHaveBeenCalled();
    await act(async () => { w.fail(new Error("no")); await w.p.catch(() => undefined); });
    await waitFor(() => expect(btn).toHaveAttribute("aria-disabled", "false"));
    expect(document.activeElement).toBe(btn);
  });
  it("Allow keeps focus while busy and answers one press only", async () => {
    const w = pending();
    const api = mount([dl], { browserClearDownloads: vi.fn(() => w.p) });
    const btn = await screen.findByTestId("notice-allow");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute("aria-disabled", "true"));
    expect(btn).not.toBeDisabled();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    expect(api.browserClearDownloads).toHaveBeenCalledTimes(1);
    await act(async () => { w.fail(new Error("no")); await w.p.catch(() => undefined); });
    await waitFor(() => expect(btn).toHaveAttribute("aria-disabled", "false"));
    expect(document.activeElement).toBe(btn);
  });
});

// [automapal-orcie-fe-3] lead #5115: a busy secret field is read-only (not disabled), so its Escape must not cancel a save
// on its way: the form stays open and the save's answer lands in it.
describe.each(["en", "zh-CN"] as const)("Escape while a secret saves (%s)", (loc) => {
  it("SecretInput holds Escape while busy and passes it on otherwise", () => {
    act(() => setLocale(loc));
    const esc = vi.fn();
    const { rerender } = render(<SecretInput inputRef={createRef()} onFilled={() => undefined} label="Key" testId="s" disabled onEscape={esc} />);
    fireEvent.keyDown(screen.getByTestId("s"), { key: "Escape" });
    expect(esc).not.toHaveBeenCalled();
    rerender(<SecretInput inputRef={createRef()} onFilled={() => undefined} label="Key" testId="s" disabled={false} onEscape={esc} />);
    fireEvent.keyDown(screen.getByTestId("s"), { key: "Escape" });
    expect(esc).toHaveBeenCalledTimes(1);
  });
  const PAT = ["github", "pat", "UnitCanary0123456789abcdef"].join("_"); // built, so the safety scan doesn't take it for a real token
  it.each([
    { what: "a password", open: "vault-add", id: "vault-new", call: "vaultCreate" as const, fill: () => {
      fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "portal" } });
      fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@example.com" } });
      fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "https://portal.example.net/login" } });
      fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: "long-enough-1" } });
    } },
    { what: "a code-host token", open: "vault-add-codehost", id: "codehost-new", call: "vaultCreateCodeHost" as const, fill: () => {
      fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: PAT } });
    } },
  ])("$what: Escape in the field mid-save neither closes the form nor drops focus", async ({ open, id, call, fill }) => {
    act(() => setLocale(loc));
    const w = pending();
    const api = { vaultList: vi.fn(async () => []), [call]: vi.fn(() => w.p) };
    render(<PasswordsPage api={api as unknown as Api} agents={[{ id: "ada", name: "Ada", external: false }]} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId(open));
    fill();
    fireEvent.click(screen.getByTestId(`${id}-save`));
    const field = screen.getByTestId(`${id}-secret`);
    await waitFor(() => expect(screen.getByTestId(`${id}-save`)).toHaveAttribute("aria-disabled", "true"));
    expect(field).toHaveAttribute("readonly");
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByTestId(`${id === "vault-new" ? "vault-form-new" : "codehost-form-new"}`)).toBeInTheDocument();
    expect(document.activeElement).toBe(field);
    expect(api[call]).toHaveBeenCalledTimes(1);
    await act(async () => { w.fail(new Error("no")); await w.p.catch(() => undefined); });
    await waitFor(() => expect(screen.getByTestId(`${id}-save`)).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId(`${id === "vault-new" ? "vault-form-new" : "codehost-form-new"}`)).toBeInTheDocument();
    expect(screen.getByTestId("vault-note")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId(`${id}-secret`));
  });
});
