// #232 [automapal-orcie-frontend]: Pause all / Resume / Update now keep keyboard focus on a live control after each action, in en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../src/api";
import { DrainBanner } from "../../src/DrainBanner";
import type { ServerDrain } from "../../src/drain";
import { setLocale } from "../../src/i18n";
import { PauseBanner, PauseButton } from "../../src/PauseControls";

afterEach(() => { act(() => setLocale("en")); });

function PauseHarness({ fail }: { fail?: "pause" | "resume" }) {
  const [paused, setPaused] = useState(false);
  return (
    <>
      <nav><PauseButton paused={paused} onPause={async () => { if (fail === "pause") throw new ApiError(500, "internal"); setPaused(true); }} /></nav>
      <main className="chat">
        <PauseBanner state={{ paused }} onResume={async () => { if (fail === "resume") throw new ApiError(500, "internal"); setPaused(false); }} />
        <textarea className="mbox-input" data-testid="chat-input" />
      </main>
    </>
  );
}

function DrainHarness({ fail, phone }: { fail?: boolean; phone?: boolean }) {
  const [state, setState] = useState<ServerDrain>({ draining: true, running: [{ agentId: "a_ada", name: "Ada" }] });
  const onSkip = async () => { if (fail) throw new ApiError(500, "internal"); setState({ draining: false, running: [] }); };
  return (
    <>
      {phone ? <div className="phone-notice"><DrainBanner state={state} onSkip={onSkip} testId="drain-banner-phone" /></div> : null}
      <main className="chat">
        {phone ? null : <DrainBanner state={state} onSkip={onSkip} />}
        <textarea className="mbox-input" data-testid="chat-input" />
      </main>
    </>
  );
}

const press = (id: string) => { const b = screen.getByTestId(id); b.focus(); fireEvent.click(b); };

describe.each(["en", "zh-CN"] as const)("#232 focus after pause and drain actions (%s)", (lang) => {
  it("Pause all hands focus to Resume, and Resume hands it back to Pause all", async () => {
    act(() => setLocale(lang));
    render(<PauseHarness />);
    press("pause-all");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("resume-all")));
    expect(screen.getByTestId("resume-all")).toHaveAccessibleDescription(/.+/);
    press("resume-all");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("pause-all")));
  });
  it("a refused pause or resume returns focus to the same control, with the error announced", async () => {
    act(() => setLocale(lang));
    const { unmount } = render(<PauseHarness fail="pause" />);
    press("pause-all");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("pause-all")));
    unmount();
    render(<PauseHarness fail="resume" />);
    press("pause-all");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("resume-all")));
    press("resume-all");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("resume-all")));
  });
  it("Update now moves focus to the composer when the banner goes, desktop and phone", async () => {
    act(() => setLocale(lang));
    const { unmount } = render(<DrainHarness />);
    expect(screen.getByTestId("drain-banner-skip")).toHaveAccessibleDescription(/Ada/);
    press("drain-banner-skip");
    await waitFor(() => expect(screen.queryByTestId("drain-banner")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("chat-input")));
    unmount();
    render(<DrainHarness phone />);
    press("drain-banner-phone-skip");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("chat-input")));
  });
  it("a refused Update now keeps focus on Update now", async () => {
    act(() => setLocale(lang));
    render(<DrainHarness fail />);
    press("drain-banner-skip");
    expect(await screen.findByTestId("drain-banner-error")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("drain-banner-skip")));
  });
  it("does not steal focus the owner already moved elsewhere", async () => {
    act(() => setLocale(lang));
    render(<PauseHarness />);
    const b = screen.getByTestId("pause-all"); b.focus(); fireEvent.click(b);
    screen.getByTestId("chat-input").focus();
    await new Promise((r) => setTimeout(r, 10));
    expect(document.activeElement).toBe(screen.getByTestId("chat-input"));
  });

  for (const locale of ["en", "zh-CN"] as const) {
    it(`${locale}: the drain banner's live region is its words only, so Update now is not read as part of the status [automapal-orcie-fe-3]`, () => {
      act(() => setLocale(locale));
      render(<DrainBanner state={{ draining: true, running: [{ agentId: "a_ada", name: "Ada" }] }} onSkip={async () => undefined} />);
      expect(screen.getByTestId("drain-banner")).not.toHaveAttribute("role");
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("Ada");
      expect(screen.getByTestId("drain-banner-skip").closest("[role=status]")).toBeNull();
      // jsdom versions differ on spacing between the status's child elements in the computed description, so check the
      // link to the status and its words, not the exact string.
      const skip = screen.getByTestId("drain-banner-skip");
      expect(status.id).not.toBe("");
      expect((skip.getAttribute("aria-describedby") ?? "").split(/\s+/)).toContain(status.id);
      expect(skip).toHaveAccessibleDescription(expect.stringContaining(status.querySelector("b")!.textContent!));
      expect(skip).toHaveAccessibleDescription(expect.stringContaining("Ada"));
    });
  }
});
