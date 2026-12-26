// #450 [automapal-orcie-fe-4]: the sidebar's account switcher and the external-agent dialogs by screen reader, in en and zh-CN.
// A second switch press before the first is back sends nothing, the buttons stay focusable while aria-disabled, a status line
// names the account, and an ended session moves focus to the note that says so; the token, link and MCP Copy buttons say what
// they copy and a failed copy is their description; Add external agent and Never sees act once, stay focusable while
// aria-disabled, say so in a status line, and a refusal is the description of the control that sent it. Each of these fails on main.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { AddExternalDialog, DenyDialog, LinkPanel, TokenPanel } from "../../src/ExternalAgent";
import { setLocale, t } from "../../src/i18n";
import { Sidebar } from "../../src/Sidebar";
import type { HeldSession } from "../../src/sessions";

const copy = vi.hoisted(() => ({ fail: false }));
vi.mock("../../src/copyText", () => ({ copyText: vi.fn(async () => { if (copy.fail) throw new Error("denied"); }) }));

const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));
const owner: HeldSession = { slot: "owner", name: "Owner", role: "owner", current: true };
const member: HeldSession = { slot: "member", name: "Ada", role: "member", current: false };
function later<T>() { let ok!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; }

beforeEach(() => { copy.fail = false; vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

function mountSwitcher(onSwitch: (slot: string) => Promise<void>) {
  const load = vi.fn(async () => [owner, member]);
  render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined}
    me={{ email: "x@example.test", role: "owner" }} switcher={{ load, onSwitch, returnPath: () => "/r/ops" }} />);
  fireEvent.click(screen.getByTestId("tools-more"));
  return load;
}

describe.each(["en", "zh-CN"] as const)("account switcher in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it("a second press sends nothing; the button stays focusable and a status line names the account", async () => {
    const run = later<void>();
    const onSwitch = vi.fn(() => run.p);
    mountSwitcher(onSwitch);
    const btn = await screen.findByTestId("more-switch-member");
    const status = screen.getByTestId("more-switch-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(/^$/);
    act(() => btn.focus());
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    expect(status).toHaveTextContent(t("side.switching", { name: "Ada (member)" }));
    await act(async () => { run.ok(); });
    expect(btn).not.toHaveAttribute("aria-disabled");
    expect(status).toHaveTextContent(/^$/);
  });

  it("an ended session moves focus to the note that says so", async () => {
    mountSwitcher(vi.fn(async () => { throw new Error("no_session"); }));
    const btn = await screen.findByTestId("more-switch-member");
    act(() => btn.focus());
    fireEvent.click(btn);
    const note = await screen.findByTestId("more-switch-note");
    expect(note).toHaveTextContent(t("side.switch.ended"));
    await waitFor(() => expect(note).toHaveFocus());
  });
});

describe.each(["en", "zh-CN"] as const)("external agents in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it("the token's Copy says whose token it copies; a failed copy is its description", async () => {
    copy.fail = true;
    render(<TokenPanel name="laptop" token="tok" endpoint={null} onClose={() => undefined} />);
    const btn = screen.getByTestId("external-token-copy");
    expect(btn).toHaveAccessibleName(t("ext.token.copyFor", { name: "laptop" }));
    fireEvent.click(btn);
    await wait();
    expect(btn).toHaveAccessibleDescription(t("ext.token.copyFailed"));
  });

  it("the link and MCP Copy buttons say which command they copy; a failed copy describes only its own button", async () => {
    copy.fail = true;
    const issue = vi.fn(async () => ({ code: "ABC123", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    render(<LinkPanel name="laptop" endpoint="http://10.0.0.2:8790" issue={issue} status={vi.fn(async () => ({ pending: true, linked: false }))} onClose={() => undefined} />);
    const link = await screen.findByTestId("link-copy");
    const mcp = screen.getByTestId("link-mcp-copy");
    expect(link).toHaveAccessibleName(t("ext.link.copyCommand", { name: "laptop" }));
    expect(mcp).toHaveAccessibleName(t("ext.link.copyMcp"));
    fireEvent.click(link);
    await wait();
    expect(link).toHaveAccessibleDescription(t("ext.token.copyFailed"));
    expect(mcp).not.toHaveAttribute("aria-describedby");
    fireEvent.click(mcp);
    await wait();
    expect(mcp).toHaveAccessibleDescription(t("ext.token.copyFailed"));
  });

  it("Add acts once, stays focusable while aria-disabled, and says so; Cancel does nothing meanwhile", async () => {
    const run = later<{ token: string; endpoint: string | null; agentName: string }>();
    const onCreate = vi.fn(() => run.p);
    const onClose = vi.fn();
    render(<AddExternalDialog agents={[]} onCreate={onCreate} onClose={onClose} />);
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "laptop" } });
    const add = screen.getByTestId("external-submit");
    const status = screen.getByTestId("external-add-status");
    expect(status).toHaveAttribute("role", "status");
    act(() => add.focus());
    fireEvent.click(add);
    fireEvent.click(add);
    fireEvent.submit(screen.getByTestId("external-name"));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).not.toBeDisabled();
    expect(add).toHaveFocus();
    expect(status).toHaveTextContent(t("ext.add.addingName", { name: "laptop" }));
    const cancel = screen.getByTestId("external-cancel");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(cancel);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { run.no(new ApiError(409, "name_taken")); });
    expect(add).not.toHaveAttribute("aria-disabled");
  });

  it("a refused Add is the description of the name field and of Add", async () => {
    render(<AddExternalDialog agents={[]} onCreate={vi.fn(async () => { throw new ApiError(409, "name_taken"); })} onClose={() => undefined} />);
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "laptop" } });
    fireEvent.click(screen.getByTestId("external-submit"));
    const err = await screen.findByTestId("external-error");
    expect(err).toHaveTextContent(t("ext.err.nameTaken"));
    expect(screen.getByTestId("external-submit")).toHaveAccessibleDescription(t("ext.err.nameTaken"));
    expect(screen.getByTestId("external-name")).toHaveAccessibleDescription(t("ext.err.nameTaken"));
  });

  it("Never sees: Save acts once, stays focusable while aria-disabled, says so, and a refusal describes it", async () => {
    const run = later<readonly string[]>();
    const save = vi.fn(() => run.p);
    const onClose = vi.fn();
    render(<DenyDialog name="laptop" agents={[{ id: "a1", name: "Scout" }]} load={async () => []} save={save} onClose={onClose} />);
    await screen.findByTestId("external-deny-option");
    const btn = screen.getByTestId("deny-save");
    const status = screen.getByTestId("deny-status");
    expect(status).toHaveAttribute("role", "status");
    act(() => btn.focus());
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(save).toHaveBeenCalledTimes(1);
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    expect(status).toHaveTextContent(t("ext.deny.savingFor", { name: "laptop" }));
    fireEvent.click(screen.getByTestId("deny-close"));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { run.no(new ApiError(500, "x")); });
    expect(btn).toHaveAccessibleDescription(t("ext.err.generic"));
    expect(status).toHaveTextContent(/^$/);
  });
});
