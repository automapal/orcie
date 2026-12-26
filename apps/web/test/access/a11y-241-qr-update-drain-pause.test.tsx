// #241 [automapal-orcie-fe]: a11y pass on QrCode, UpdateNotice, DrainBanner and PauseControls. Names, focus after each
// action, the drain banner's live region and the zh-CN text were already covered (a11y-232, p337, d121). What was missing:
// busy Pause all / Resume / Update now were natively disabled, so the pressed button dropped keyboard focus mid-action; the
// pause banner's status wrapped Resume; and a refusal didn't describe the button that failed.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { DrainBanner } from "../../src/DrainBanner";
import { setLocale, t } from "../../src/i18n";
import { PauseBanner, PauseButton } from "../../src/PauseControls";

afterEach(() => { act(() => setLocale("en")); });
const drain = { draining: true, running: [{ agentId: "a_ada", name: "Ada" }] };

/** A call that stays pending until released, so the busy state can be looked at. */
function held() {
  let release!: () => void;
  const fn = vi.fn(() => new Promise<void>((r) => { release = r; }));
  return { fn, release: () => act(async () => { release(); }) };
}

const cases = [
  { name: "Update now", id: "drain-banner-skip", busy: "drain.skipping", render: (on: () => Promise<void>) => <DrainBanner state={drain} onSkip={on} />, error: "drain-banner-error" },
  { name: "Resume", id: "resume-all", busy: "pause.resuming", render: (on: () => Promise<void>) => <PauseBanner state={{ paused: true }} onResume={on} />, error: "pause-error" },
  { name: "Pause all", id: "pause-all", busy: "pause.pausing", render: (on: () => Promise<void>) => <PauseButton paused={false} onPause={on} />, error: "pause-error" },
] as const;

describe.each(["en", "zh-CN"] as const)("#241 busy and refused pause/drain buttons (%s)", (lang) => {
  for (const c of cases) {
    it(`${c.name}: while busy it keeps focus, says so, is aria-disabled, and a second press does nothing`, async () => {
      act(() => setLocale(lang));
      const h = held();
      render(c.render(h.fn));
      const b = screen.getByTestId(c.id);
      b.focus();
      fireEvent.click(b);
      expect(b).toBeEnabled();
      expect(b).toHaveAttribute("aria-disabled", "true");
      expect(b).toHaveFocus();
      expect(b).toHaveAccessibleName(expect.stringContaining(t(c.busy)));
      fireEvent.click(b);
      fireEvent.keyDown(b, { key: "Enter" });
      expect(h.fn).toHaveBeenCalledTimes(1);
      await h.release();
      expect(b).toHaveAttribute("aria-disabled", "false");
    });

    it(`${c.name}: a refusal describes the button that failed`, async () => {
      act(() => setLocale(lang));
      render(c.render(async () => { throw new ApiError(500, "internal"); }));
      fireEvent.click(screen.getByTestId(c.id));
      const err = await screen.findByTestId(c.error);
      expect(err.id).not.toBe("");
      expect((screen.getByTestId(c.id).getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain(err.id);
      expect(screen.getByTestId(c.id)).toHaveAccessibleDescription(expect.stringContaining(err.textContent!));
    });
  }

  it("the pause banner's live region is its words only, so Resume is not read as part of the status", () => {
    act(() => setLocale(lang));
    render(<PauseBanner state={{ paused: true }} onResume={async () => undefined} />);
    expect(screen.getByTestId("pause-banner")).not.toHaveAttribute("role");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(t("pause.banner"));
    expect(screen.getByTestId("resume-all").closest("[role=status]")).toBeNull();
    expect((screen.getByTestId("resume-all").getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain(status.id);
  });
});
