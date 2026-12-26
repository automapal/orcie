// @vitest-environment jsdom
// #413 [automapal-orcie-fe-4]: the two-step screens, Settings → cloud and the invite-link page for keyboard and screen-reader
// users, in en and zh-CN. Busy two-step buttons are aria-disabled so they keep focus (a disabled button dropped it to the
// page) and ignore a second press; a cloud error describes the control it is about (and marks a field invalid), so a screen
// reader that comes back to it hears why; a failed copy of the cloud address says so; a dead invite link is announced.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type CloudStatus, type LanLink } from "../../src/api";
import { CloudSection } from "../../src/CloudSection";
import { EnrollScreen, VerifyScreen } from "../../src/TwoFactor";
import { JoinPage } from "../../src/SignedOut";
import { NAME_DOMAIN } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const described = (el: HTMLElement) => ids(el).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
/** A keyboard press: the control has focus when it is pressed. */
const press = async (el: HTMLElement) => { el.focus(); await act(async () => { fireEvent.click(el); }); };
/** A server answer the test lets go of. */
function held<T>() { let go!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { go = a; no = b; }); return { p, go, no }; }
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });

afterEach(() => { cleanup(); act(() => setLocale("en")); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });

describe.each(["en", "zh-CN"] as const)("#413 two-step (%s)", (lang) => {
  const SECRET = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie?secret=JBSWY3DPEHPK3PXP" };
  it("Continue keeps focus while it checks, ignores a second press, then the code field takes focus on a wrong code", async () => {
    act(() => setLocale(lang));
    const h = held<undefined>();
    const verify = vi.fn(() => h.p);
    render(<VerifyScreen api={{ twoFactorVerify: verify } as unknown as Api} onPassed={() => undefined} onSignedOut={() => undefined} />);
    type("twofa-code", "123456");
    const go = screen.getByTestId("twofa-submit");
    await press(go);
    expect(go).toHaveAttribute("aria-disabled", "true");
    expect(go).toBeEnabled();
    expect(document.activeElement).toBe(go);
    await press(go);
    expect(verify).toHaveBeenCalledTimes(1);
    await act(async () => { h.no(new ApiError(400, "bad_code")); });
    expect(await screen.findByTestId("twofa-error")).toHaveTextContent(t("twofa.err.badCode"));
    expect(document.activeElement).toBe(screen.getByTestId("twofa-code"));
  });
  it("Start keeps focus while it starts; without a setup-code field the error describes Start, where focus comes back", async () => {
    act(() => setLocale(lang));
    const h = held<typeof SECRET>();
    const enroll = vi.fn(() => h.p);
    render(<EnrollScreen api={{ publicAddress: false, twoFactorEnroll: enroll } as unknown as Api} required={false} onDone={() => undefined} onSignedOut={() => undefined} />);
    const start = screen.getByTestId("twofa-start");
    await press(start);
    expect(start).toHaveAttribute("aria-disabled", "true");
    expect(start).toBeEnabled();
    expect(document.activeElement).toBe(start);
    await press(start);
    expect(enroll).toHaveBeenCalledTimes(1);
    await act(async () => { h.no(new ApiError(503, "2fa_key_unavailable")); });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-start")));
    expect(described(screen.getByTestId("twofa-start"))).toBe(t("twofa.err.keyUnavailable"));
  });
  it("Turn on keeps focus while it confirms and ignores a second press", async () => {
    act(() => setLocale(lang));
    const h = held<{ recoveryCodes: string[] }>();
    const confirm = vi.fn(() => h.p);
    render(<EnrollScreen api={{ publicAddress: false, twoFactorEnroll: vi.fn(async () => SECRET), twoFactorConfirm: confirm } as unknown as Api} required={false} onDone={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("twofa-start"));
    await screen.findByTestId("twofa-scan-lead");
    type("twofa-code", "123456");
    const on = screen.getByTestId("twofa-confirm");
    await press(on);
    expect(on).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(on);
    await press(on);
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => { h.go({ recoveryCodes: ["aaaa-bbbb"] }); });
    expect(await screen.findByTestId("recovery-codes")).toBeInTheDocument();
  });
});

describe.each(["en", "zh-CN"] as const)("#413 Settings → cloud (%s)", (lang) => {
  const ADDR = `https://ann.${NAME_DOMAIN}`;
  const OFF: CloudStatus = { offered: true, registered: false, signInReady: false };
  const NONE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "none" };
  const ACTIVE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" };
  const api = (status: CloudStatus, extra: Record<string, unknown> = {}) => ({
    cloudStatus: vi.fn(async () => status), cloudRegister: vi.fn(async () => { throw new ApiError(502, "cloud_unreachable"); }),
    cloudClaimName: vi.fn(async () => { throw new ApiError(409, "name_taken"); }), ...extra,
  }) as unknown as Api;
  const show = (a: Api, lan = false) => { act(() => setLocale(lang)); render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan={lan} />); };
  const errorText = () => screen.getByTestId("cloud-error").textContent ?? "";

  it("a failed Connect: the error describes Connect", async () => {
    show(api(OFF));
    await press(await screen.findByTestId("cloud-connect"));
    await screen.findByTestId("cloud-error");
    await waitFor(() => expect(described(screen.getByTestId("cloud-connect"))).toBe(errorText()));
  });
  it("a refused name: the error describes the name field (after its hint) and marks it invalid", async () => {
    show(api(NONE));
    fireEvent.change(await screen.findByTestId("cloud-name"), { target: { value: "ann" } });
    await press(screen.getByTestId("cloud-name-claim"));
    await screen.findByTestId("cloud-error");
    const field = screen.getByTestId("cloud-name");
    await waitFor(() => expect(ids(field)).toContain(screen.getByTestId("cloud-error").id));
    expect(ids(field)[0]).toBe("cloud-name-hint");
    expect(field).toHaveAttribute("aria-invalid", "true");
  });
  it("a failed Hide / Disconnect: the error describes the button pressed", async () => {
    const fail = vi.fn(async () => { throw new ApiError(500, "internal"); });
    show(api(ACTIVE, { cloudSetAccess: fail, cloudDisconnect: fail }));
    await press(await screen.findByTestId("cloud-access"));
    await screen.findByTestId("cloud-error");
    await waitFor(() => expect(described(screen.getByTestId("cloud-access"))).toBe(errorText()));
    expect(ids(screen.getByTestId("cloud-disconnect"))).toEqual([]);
    fireEvent.click(screen.getByTestId("cloud-disconnect"));
    await press(await screen.findByTestId("cloud-disconnect-yes"));
    await waitFor(() => expect(described(screen.getByTestId("cloud-disconnect"))).toBe(errorText()));
    expect(ids(screen.getByTestId("cloud-access"))).toEqual([]);
  });
  it("a wrong two-step code on the LAN link: the error describes the code box and marks it invalid", async () => {
    const confirm: LanLink = { state: "confirm", email: "ann@example.com", name: "ann-home", codeNeeded: true, twoStep: true };
    show(api(OFF, { lanLinkStart: vi.fn(), lanLink: vi.fn(async () => confirm), lanLinkCancel: vi.fn(async () => undefined),
      lanLinkConfirm: vi.fn(async () => { throw new ApiError(400, "bad_code"); }) }), true);
    fireEvent.change(await screen.findByTestId("cloud-lan-code"), { target: { value: "000000" } });
    await press(screen.getByTestId("cloud-lan-confirm-yes"));
    await screen.findByTestId("cloud-error");
    const box = screen.getByTestId("cloud-lan-code");
    await waitFor(() => expect(described(box)).toBe(errorText()));
    expect(box).toHaveAttribute("aria-invalid", "true");
  });
  it("a copy of the address that fails says so in the status line", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("denied"); }) }, configurable: true });
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    show(api(ACTIVE));
    await press(await screen.findByTestId("cloud-address-copy"));
    await waitFor(() => expect(screen.getByTestId("cloud-address-copied")).toHaveTextContent(t("people.copyFailed")));
    expect(screen.getByTestId("cloud-address-copied")).toHaveAttribute("role", "status");
  });
});

describe.each(["en", "zh-CN"] as const)("#413 invite-link page (%s)", (lang) => {
  it("a link that doesn't work is announced in a status that was in the page while it loaded", async () => {
    act(() => setLocale(lang));
    const h = held<undefined>();
    render(<JoinPage api={{ joinInfo: vi.fn(() => h.p), joinWithPassword: vi.fn() }} token="AbCdEfGhIjKlMnOpQrStUv" />);
    const status = screen.getByTestId("join-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(t("join.loading"));
    await act(async () => { h.go(undefined); });
    expect(screen.getByTestId("join-status")).toBe(status);
    expect(status).toHaveTextContent(t("join.unknown.lead"));
  });
});
