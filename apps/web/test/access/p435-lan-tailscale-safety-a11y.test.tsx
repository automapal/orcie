// #435 a11y pass [automapal-orcie-fe-4]: Settings → Tailscale and Safety (Home network: nothing open, see the PR). Tailscale's
// address list is named by its "On" line. The relaxed-mode switch is named by its label alone and described by its state and
// the default line (and the first-owner line); a save is said in a status that is in the page from the start, a second press
// then is ignored, and a failed save's alert describes the control that was pressed. In en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeTailscale, type Api } from "../../src/api";
import { SafetySection } from "../../src/SafetySection";
import { TailscaleSection } from "../../src/TailscaleSection";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const deferred = () => { let done!: () => void; const p = new Promise<undefined>((r) => { done = () => r(undefined); }); return { p, done }; };
const focusOn = (el: HTMLElement) => { act(() => el.focus()); return el; };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));
const noop = () => undefined;
const safetyApi = (relaxed: boolean, setSafety: (on: boolean) => Promise<{ relaxed: boolean }>) =>
  ({ safety: vi.fn(async () => ({ relaxed })), setSafety: vi.fn(setSafety), hostAgents: vi.fn(async () => undefined) } as unknown as Api);

describe.each(["en", "zh-CN"] as const)("#435 tailscale and safety a11y (%s)", (locale) => {
  it("tailscale: the address list is named by its On line", async () => {
    act(() => setLocale(locale));
    const ts = normalizeTailscale({ on: true, name: "box.tail1.ts.net", pointsHere: true });
    render(<TailscaleSection api={{ tailscale: vi.fn(async () => ts) } as unknown as Api} onSignedOut={noop} />);
    expect(await screen.findByTestId("tailscale-names")).toHaveAccessibleName(t("settings.tailscale.on"));
  });

  it("safety: the switch is named by its label alone, described by its state and the default line", async () => {
    act(() => setLocale(locale));
    render(<SafetySection api={safetyApi(false, async (on) => ({ relaxed: on }))} onSignedOut={noop} readOnly />);
    const sw = await screen.findByTestId("safety-relaxed");
    expect(sw).toHaveAccessibleName(t("settings.safety.label"));
    const by = describedBy(sw);
    expect(by[0]).toHaveTextContent(t("settings.safety.state.off"));
    expect(by).toContain(screen.getByTestId("safety-first-owner"));
    expect(by.map((e) => e?.textContent)).toContain(t("settings.safety.default"));
  });

  it("safety: a save is said while it runs, a second press is ignored, and the status clears after", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    const api = safetyApi(true, async (on) => { await wait.p; return { relaxed: on }; });
    render(<SafetySection api={api} onSignedOut={noop} />);
    const sw = focusOn(await screen.findByTestId("safety-relaxed"));
    const said = screen.getByTestId("safety-said");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    fireEvent.click(sw);
    expect(said).toHaveTextContent(t("settings.safety.turningOff"));
    expect(sw).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(sw);
    expect(api.setSafety).toHaveBeenCalledTimes(1);
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(said).toHaveTextContent(""));
    expect(screen.getByTestId("safety-note")).toHaveTextContent(t("settings.safety.off"));
    expect(sw).toHaveFocus();
  });

  it("safety: a failed turn-off's alert describes the switch, and goes once a retry works", async () => {
    act(() => setLocale(locale));
    const setSafety = vi.fn().mockRejectedValueOnce(new ApiError(500, "boom")).mockImplementation(async (on: boolean) => ({ relaxed: on }));
    render(<SafetySection api={safetyApi(true, setSafety)} onSignedOut={noop} />);
    fireEvent.click(focusOn(await screen.findByTestId("safety-relaxed")));
    const err = await screen.findByTestId("safety-note");
    expect(err).toHaveAttribute("role", "alert");
    expect(describedBy(screen.getByTestId("safety-relaxed"))).toContain(err);
    expect(screen.getByTestId("safety-said")).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("safety-relaxed"));
    await waitFor(() => expect(screen.getByTestId("safety-note")).toHaveAttribute("role", "status"));
    expect(describedBy(screen.getByTestId("safety-relaxed"))).not.toContain(screen.getByTestId("safety-note"));
  });

  it("safety: a failed Turn on in the confirm describes Turn on, not the switch", async () => {
    act(() => setLocale(locale));
    const setSafety = vi.fn().mockRejectedValueOnce(new ApiError(500, "boom")).mockImplementation(async (on: boolean) => ({ relaxed: on }));
    render(<SafetySection api={safetyApi(false, setSafety)} onSignedOut={noop} />);
    fireEvent.click(await screen.findByTestId("safety-relaxed"));
    const yes = focusOn(screen.getByTestId("safety-confirm-yes"));
    fireEvent.click(yes);
    const err = await screen.findByTestId("safety-note");
    expect(err).toHaveAttribute("role", "alert");
    expect(describedBy(yes)).toContain(err);
    expect(describedBy(yes)[0]).toHaveTextContent(t("settings.safety.risk"));
    expect(describedBy(screen.getByTestId("safety-relaxed"))).not.toContain(err);
    fireEvent.click(yes);
    await waitFor(() => expect(screen.getByTestId("safety-note")).toHaveAttribute("role", "status"));
    expect(describedBy(screen.getByTestId("safety-relaxed"))).not.toContain(screen.getByTestId("safety-note"));
    await waitFor(() => expect(screen.getByTestId("safety-relaxed")).toHaveFocus());
  });
});
