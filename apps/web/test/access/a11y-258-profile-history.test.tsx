// #258 [automapal-orcie-frontend]: profile history for keyboard and screen-reader users, in en and zh-CN. The panel is named by
// its heading; while an approve/reject/revert works every button stays focusable (aria-disabled) and a second press is a
// no-op; a status line says what is working; a refusal is announced and describes the button it is about; a failed load
// offers Retry, described by the failure.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { HeldProposal, ProfileVersion } from "../../src/contract";
import { ProfileHistory } from "../../src/ProfileHistory";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ISO = "2026-12-18T10:00:00Z";
const version = (over: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...over });
const proposal = (over: Partial<HeldProposal> = {}): HeldProposal => ({ id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...over });
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const status = () => screen.getByTestId("profile-history-status");

describe.each(["en", "zh-CN"] as const)("#258 profile history a11y (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("names the panel by its heading; a busy approve keeps focus, ignores a second press and says it is working", async () => {
    setup();
    const g = gate();
    const approveProposal = vi.fn(async () => { await g.p; return { version: version({ v: 2 }) }; });
    const api = {
      profileHistory: vi.fn(async () => [version()]),
      proposals: vi.fn(async () => [proposal(), proposal({ id: "p2", field: "skills" })]),
      revertProfile: vi.fn(), approveProposal, rejectProposal: vi.fn(),
    } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    expect(screen.getByRole("region", { name: t("profile.history.title") })).toBe(screen.getByTestId("profile-history"));
    const approve = (await screen.findAllByTestId("held-proposal-approve"))[0]!;
    expect(status().getAttribute("role")).toBe("status");
    expect(status().textContent).toBe("");
    press(approve);
    expect(approve).toHaveFocus();
    expect(approve).not.toBeDisabled();
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    for (const b of [...screen.getAllByTestId("held-proposal-reject"), ...screen.getAllByTestId("profile-revert")]) {
      expect(b).not.toBeDisabled();
      expect(b.getAttribute("aria-disabled")).toBe("true");
    }
    expect(status().textContent).toBe(t("proposals.approving"));
    press(approve);
    press(screen.getAllByTestId("held-proposal-reject")[1]!);
    press(screen.getByTestId("profile-revert"));
    expect(approveProposal).toHaveBeenCalledTimes(1);
    expect(api.rejectProposal).not.toHaveBeenCalled();
    expect(api.revertProfile).not.toHaveBeenCalled();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(screen.getByTestId("profile-history-note")).toHaveFocus());
    expect(status().textContent).toBe("");
  });

  it("a refused revert is announced, takes focus and describes the Revert it is about", async () => {
    setup();
    const api = {
      profileHistory: vi.fn(async () => [version({ v: 2 }), version({ v: 1 })]),
      proposals: vi.fn(async () => []),
      revertProfile: vi.fn(async () => { throw new ApiError(400, "bad_revert"); }),
      approveProposal: vi.fn(), rejectProposal: vi.fn(),
    } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    const [r2, r1] = await screen.findAllByTestId("profile-revert");
    press(r1!);
    const err = await screen.findByTestId("profile-history-action-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(t("profile.history.err.badRevert"));
    await waitFor(() => expect(err).toHaveFocus());
    expect(described(r1!)).toBe(err.textContent);
    expect(r1!.getAttribute("aria-disabled")).toBeNull();
    expect(described(r2!)).toBe("");
  });

  it("a refused reject describes that Reject alongside its row head", async () => {
    setup();
    const api = {
      profileHistory: vi.fn(async () => []),
      proposals: vi.fn(async () => [proposal()]),
      revertProfile: vi.fn(), approveProposal: vi.fn(),
      rejectProposal: vi.fn(async () => { throw new ApiError(409, "proposal_decided"); }),
    } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    const reject = await screen.findByTestId("held-proposal-reject");
    press(reject);
    const err = await screen.findByTestId("profile-history-action-error");
    expect(described(reject)).toContain(err.textContent!);
    expect(described(reject)).toContain(t("proposals.reason.member_input"));
    expect(described(screen.getByTestId("held-proposal-approve"))).not.toContain(err.textContent!);
  });

  it("a failed load offers Retry, described by the failure, that loads again", async () => {
    setup();
    const profileHistory = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue([version()]);
    const proposals = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue([]);
    const api = { profileHistory, proposals, revertProfile: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn() } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={() => undefined} />);
    const vRetry = await screen.findByTestId("profile-history-retry");
    const hRetry = await screen.findByTestId("held-proposals-retry");
    expect(vRetry.textContent).toBe(t("common.retry"));
    expect(described(vRetry)).toBe(t("profile.history.failed"));
    expect(described(hRetry)).toBe(t("proposals.failed"));
    press(vRetry);
    press(hRetry);
    expect(await screen.findByTestId("profile-version")).toBeTruthy();
    expect(await screen.findByTestId("held-proposals-empty")).toBeTruthy();
    expect(profileHistory).toHaveBeenCalledTimes(2);
    expect(proposals).toHaveBeenCalledTimes(2);
  });
});
