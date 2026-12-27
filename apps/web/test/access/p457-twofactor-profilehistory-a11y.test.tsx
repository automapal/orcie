// #457 [automapal-orcie-fe-4] TwoFactor and ProfileHistory a11y, in English and 简体中文: the setup-code field is described by
// the line saying where the code comes from (after the error, when shown); a status line says Checking… / Starting… while the
// code is checked or setup starts; the recovery codes list is named by its title, and two screens don't share Continue's reason
// id. In profile history every "View the change" is described by the head of its own row (held changes and versions).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { HeldProposal, ProfileVersion } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { ProfileHistory } from "../../src/ProfileHistory";
import { EnrollScreen, VerifyScreen } from "../../src/TwoFactor";

const noop = () => undefined;
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
const SECRET = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" };
const CODES = ["aaaa-bbbb", "cccc-dddd"];
const ISO = "2026-12-18T10:00:00Z";
const version = (o: Partial<ProfileVersion> = {}): ProfileVersion => ({ v: 1, at: ISO, by: "agent", field: "instructions", from: "old", to: "new", ...o });
const proposal = (o: Partial<HeldProposal> = {}): HeldProposal => ({ id: "p1", agentId: "a1", createdAt: ISO, reason: "member_input", state: "held", field: "instructions", from: "old", to: "new", ...o });
function gate<T>() {
  let open!: (v: T) => void, fail!: (e: unknown) => void;
  const p = new Promise<T>((y, n) => { open = y; fail = n; });
  return { p, open, fail };
}

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); localStorage.clear(); });

describe.each(["en", "zh-CN"] as const)("#457 TwoFactor and ProfileHistory a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("the setup code is described by where it comes from, after the error; Start says Starting…, Turn on says Checking…", async () => {
    const start = gate<typeof SECRET>(), turnOn = gate<{ recoveryCodes: string[] }>();
    const api = { publicAddress: true, twoFactorEnroll: vi.fn().mockRejectedValueOnce(new ApiError(403, "setup_code_required")).mockImplementation(() => start.p),
      twoFactorConfirm: vi.fn(() => turnOn.p) } as unknown as Api;
    render(<EnrollScreen api={api} required onDone={noop} onSignedOut={noop} />);
    const why = screen.getByTestId("twofa-setup-why");
    const field = () => screen.getByTestId("twofa-setup-code");
    expect(ids(field())).toEqual([why.id]);
    const status = screen.getByTestId("twofa-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.change(field(), { target: { value: "ABCD1234" } });
    await act(async () => { fireEvent.click(screen.getByTestId("twofa-start")); });
    const err = await screen.findByTestId("twofa-error");
    expect(ids(field())).toEqual([err.id, why.id]);
    expect(field()).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(field(), { target: { value: "ABCD1234" } });
    await act(async () => { fireEvent.click(screen.getByTestId("twofa-start")); });
    expect(screen.getByTestId("twofa-status")).toHaveTextContent(t("twofa.enroll.starting"));
    await act(async () => { start.open(SECRET); });
    expect(screen.getByTestId("twofa-status")).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    await act(async () => { fireEvent.click(screen.getByTestId("twofa-confirm")); });
    expect(screen.getByTestId("twofa-status")).toHaveTextContent(t("twofa.checking"));
    await act(async () => { turnOn.open({ recoveryCodes: CODES }); });
    expect(screen.getByTestId("twofa-status")).toHaveTextContent("");
  });

  it("Continue on the code screen says Checking… while it checks, and not after a refusal", async () => {
    const g = gate<void>();
    render(<VerifyScreen api={{ twoFactorVerify: vi.fn(() => g.p) } as unknown as Api} onPassed={noop} onSignedOut={noop} />);
    const status = screen.getByTestId("twofa-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    await act(async () => { fireEvent.click(screen.getByTestId("twofa-submit")); });
    expect(status).toHaveTextContent(t("twofa.checking"));
    await act(async () => { g.fail(new ApiError(400, "bad_code")); });
    expect(await screen.findByTestId("twofa-error")).toBeInTheDocument();
    expect(status).toHaveTextContent("");
  });

  it("the recovery codes list is named by its title, and two screens don't share Continue's reason", async () => {
    const api = { publicAddress: false, twoFactorEnroll: vi.fn(async () => SECRET), twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: CODES })) } as unknown as Api;
    render(<><div data-testid="one"><EnrollScreen api={api} required onDone={noop} onSignedOut={noop} /></div>
      <div data-testid="two"><EnrollScreen api={api} required onDone={noop} onSignedOut={noop} /></div></>);
    const whys: string[] = [];
    for (const id of ["one", "two"]) {
      const s = within(screen.getByTestId(id));
      await act(async () => { fireEvent.click(s.getByTestId("twofa-start")); });
      fireEvent.change(await s.findByTestId("twofa-code"), { target: { value: "123456" } });
      await act(async () => { fireEvent.click(s.getByTestId("twofa-confirm")); });
      expect(await s.findByTestId("recovery-codes")).toHaveAccessibleName(t("twofa.codes.title"));
      const why = s.getByTestId("twofa-done-why");
      expect(ids(s.getByTestId("twofa-done"))).toEqual([why.id]);
      whys.push(why.id);
    }
    expect(whys[0]).not.toBe(whys[1]);
  });

  it("each View the change is described by the head of its own row", async () => {
    const api = {
      profileHistory: vi.fn(async () => [version({ v: 2, field: "skills" }), version()]),
      proposals: vi.fn(async () => [proposal(), proposal({ id: "p2", field: "skills" })]),
      revertProfile: vi.fn(), approveProposal: vi.fn(), rejectProposal: vi.fn(),
    } as unknown as Api;
    render(<ProfileHistory api={api} agentId="a1" onSignedOut={noop} />);
    const rows = [...await screen.findAllByTestId("held-proposal"), ...await screen.findAllByTestId("profile-version")];
    expect(rows).toHaveLength(4);
    const seen = new Set<string>();
    for (const row of rows) {
      const summary = row.querySelector<HTMLElement>("summary")!;
      expect(summary).toHaveTextContent(t("profile.history.details"));
      const head = row.querySelector<HTMLElement>(".self-edit-head")!;
      expect(ids(summary)).toEqual([head.id]);
      expect(summary).toHaveAccessibleDescription(head.textContent!.replace(/\s+/g, " ").trim());
      seen.add(head.id);
    }
    expect(seen.size).toBe(4);
  });
});
