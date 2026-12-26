// #450 [automapal-orcie-fe-4]: "Don't add to shared rooms" and the signed-out screens by screen reader, in en and zh-CN.
// The leave dialog's Confirm, its busy words and its room list say which agent they are about; a second switch press while the
// first is on its way sends nothing; a failed Google / Automapal sign-in is the description of the button that tries again;
// Sign out and Try again on the waiting, no-access, setup-two-step and load-failed screens act once, stay focusable while
// aria-disabled, and say what is happening in a status line. Each of these fails on main.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { LeaveSharedDialog, useNoSharedRooms } from "../../src/NoSharedRooms";
import { JoinPage, LoadFailedScreen, NoAccessScreen, SetupTwoStepFirstScreen, SignedOut, WaitingScreen } from "../../src/SignedOut";

const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));
const rooms = [{ id: "r1", title: "launch" }, { id: "r2", title: "ops" }];

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); act(() => setLocale("en")); });

function Switch({ onSet }: { onSet: (on: boolean, leave: boolean) => Promise<void> }) {
  const s = useNoSharedRooms("Ada", false, onSet, () => undefined);
  return <><button type="button" data-testid="sw" onClick={() => { void s.toggle(); }}>switch</button>{s.dialog}</>;
}

describe.each(["en", "zh-CN"] as const)("Don't add to shared rooms in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it("Confirm, its busy words and the room list name the agent", async () => {
    let done = () => undefined as void;
    render(<LeaveSharedDialog name="Ada" rooms={rooms} onConfirm={() => new Promise<void>((r) => { done = r; })} onClose={() => undefined} />);
    const ok = screen.getByTestId("shared-leave-confirm");
    expect(ok).toHaveAccessibleName(t("noShared.confirm", { name: "Ada" }));
    expect(screen.getByRole("list")).toHaveAccessibleName(t("noShared.roomsLabel", { name: "Ada" }));
    fireEvent.click(ok);
    await wait();
    expect(ok).toHaveAccessibleName(t("noShared.takingOut", { name: "Ada" }));
    expect(screen.getByTestId("shared-leave-status")).toHaveTextContent(t("noShared.takingOut", { name: "Ada" }));
    await act(async () => { done(); });
  });

  it("a second switch press while the first is on its way sends nothing", async () => {
    let done = () => undefined as void;
    const onSet = vi.fn(() => new Promise<void>((r) => { done = r; }));
    render(<Switch onSet={onSet} />);
    fireEvent.click(screen.getByTestId("sw"));
    fireEvent.click(screen.getByTestId("sw"));
    expect(onSet).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    fireEvent.click(screen.getByTestId("sw"));
    expect(onSet).toHaveBeenCalledTimes(2);
    await act(async () => { done(); });
  });
});

describe.each(["en", "zh-CN"] as const)("signed-out screens in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it.each([["google", "google-signin"], ["automapal", "automapal-signin"]] as const)("a failed sign-in describes the %s button", async (method, id) => {
    const api = { authMethods: vi.fn(async () => ({ google: true, lan: false, automapal: method === "automapal" })) } as unknown as Api;
    render(<SignedOut api={api} outcome="failed" />);
    const btn = await screen.findByTestId(id);
    expect(btn).toHaveAccessibleDescription(t("signin.outcome.failed"));
  });

  it("no outcome: the sign-in button has no description", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: true, lan: false })) } as unknown as Api;
    render(<SignedOut api={api} />);
    expect(await screen.findByTestId("google-signin")).not.toHaveAttribute("aria-describedby");
  });

  it("on an invite link, a refusal describes Sign in with Google", async () => {
    const api = { joinInfo: vi.fn(async () => ({ orcieName: "Home", kind: "member" })), joinWithPassword: vi.fn() } as unknown as Api;
    render(<JoinPage api={api} token={"t".repeat(32)} outcome="already_member" />);
    expect(await screen.findByTestId("join-google")).toHaveAccessibleDescription(t("signin.outcome.already_member"));
  });

  const screens = [
    ["waiting", (p: { onSignOut: () => void; onRetry: () => void }) => <WaitingScreen onSignOut={p.onSignOut} recheckMs={0} host="x" />, ["waiting-signout"]],
    ["no access", (p: { onSignOut: () => void; onRetry: () => void }) => <NoAccessScreen onSignOut={p.onSignOut} code="denied" host="x" />, ["no-access-signout"]],
    ["setup two-step", (p: { onSignOut: () => void; onRetry: () => void }) => <SetupTwoStepFirstScreen {...p} />, ["setup-two-step-signout", "setup-two-step-retry"]],
    ["load failed", (p: { onSignOut: () => void; onRetry: () => void }) => <LoadFailedScreen {...p} />, ["load-failed-signout", "load-retry"]],
  ] as const;

  it.each(screens)("%s: the first press is the only one, focus stays, the status says so", (_, view, ids) => {
    for (const id of ids) {
      const onSignOut = vi.fn(), onRetry = vi.fn();
      const { unmount } = render(view({ onSignOut, onRetry }));
      const btn = screen.getByTestId(id);
      const retry = id.endsWith("retry");
      expect(screen.getByTestId("signin-action-status")).toHaveAttribute("role", "status");
      expect(screen.getByTestId("signin-action-status")).toHaveTextContent(/^$/);
      act(() => btn.focus());
      fireEvent.click(btn);
      fireEvent.click(btn);
      for (const other of ids) fireEvent.click(screen.getByTestId(other));
      expect(retry ? onRetry : onSignOut).toHaveBeenCalledTimes(1);
      expect(retry ? onSignOut : onRetry).not.toHaveBeenCalled();
      for (const other of ids) expect(screen.getByTestId(other)).toHaveAttribute("aria-disabled", "true");
      expect(btn).not.toBeDisabled();
      expect(btn).toHaveFocus();
      const busy = t(retry ? "signin.retrying" : "signin.signingOut");
      expect(btn).toHaveAccessibleName(busy);
      expect(screen.getByTestId("signin-action-status")).toHaveTextContent(busy);
      unmount();
    }
  });
});
