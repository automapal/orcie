// @vitest-environment jsdom
// #298 [automapal-orcie-fe-3]: Doctor + the drain banner + the update notice, by keyboard. Each button below is disabled while
// it works, which drops keyboard focus on <body> in a browser; these check where focus goes after, and that live regions hold
// only their words (a button inside role=status is read out as part of the news).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrainBanner, MAIN_FOCUS } from "../../src/DrainBanner";
import { DoctorHomeBanner, DoctorSection } from "../../src/Doctor";
import { ApiError, type Api, type DoctorCheck } from "../../src/api";
import { focusIfLost } from "../../src/focusAfter";
import { setLocale } from "../../src/i18n";

// jsdom lays nothing out, so every element has no boxes; the focus moves only go to an element that is shown.
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); }; // a click focuses a button in a browser; jsdom's doesn't

describe("drain banner", () => {
  const state = { draining: true, running: [{ agentId: "a_echo", name: "Echo" }] };
  function Page({ onSkip }: { onSkip: () => Promise<void> }) {
    const [on, setOn] = useState(true);
    return (<main><h1 tabIndex={-1} data-testid="title">Chat</h1>
      <DrainBanner state={on ? state : undefined} onSkip={async () => { await onSkip(); setOn(false); }} />
    </main>);
  }
  it("the live region holds the words, not the Skip button", () => {
    render(<Page onSkip={async () => undefined} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Echo");
    expect(status).not.toContainElement(screen.getByTestId("drain-banner-skip"));
  });
  it("a refused skip puts focus back on Skip, beside the error", async () => {
    render(<Page onSkip={async () => { throw new ApiError(403, "forbidden"); }} />);
    press(screen.getByTestId("drain-banner-skip"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("drain-banner-skip")).toHaveFocus());
    expect(screen.getByRole("status")).not.toContainElement(screen.getByRole("alert"));
  });
  it("a skip that works removes the banner and moves focus to the page's title", async () => {
    render(<Page onSkip={async () => undefined} />);
    press(screen.getByTestId("drain-banner-skip"));
    await waitFor(() => expect(screen.queryByTestId("drain-banner")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("title")).toHaveFocus());
  });
  it("Chinese: the same words, from the same keys", () => {
    act(() => setLocale("zh-CN"));
    render(<Page onSkip={async () => undefined} />);
    expect(screen.getByRole("status").textContent).toMatch(/[一-鿿]/);
  });
});

describe("focusIfLost", () => {
  it("prefers the message box, skips a disabled or hidden one, and leaves focus that is somewhere", async () => {
    render(<main><textarea className="mbox-input" disabled data-testid="off" /><h1 tabIndex={-1} data-testid="h">T</h1><button data-testid="b">B</button></main>);
    expect(MAIN_FOCUS[0]).toContain("mbox-input");
    focusIfLost(MAIN_FOCUS);
    await waitFor(() => expect(screen.getByTestId("h")).toHaveFocus());
    screen.getByTestId("b").focus();
    focusIfLost(MAIN_FOCUS);
    await new Promise((r) => setTimeout(r, 5));
    expect(screen.getByTestId("b")).toHaveFocus();
  });
});

const WARN: DoctorCheck = { id: "agents", name: "Agents", level: "warn", detail: "2 agents stopped", fix: "Restart them.", action: "restart-agents", agentIds: ["a1"] };
const OK: DoctorCheck = { id: "server", name: "Server", level: "ok", detail: "running" };
const fake = (...runs: DoctorCheck[][]) => {
  const doctor = vi.fn<() => Promise<DoctorCheck[]>>();
  for (const r of runs) doctor.mockResolvedValueOnce(r);
  doctor.mockResolvedValue(runs[runs.length - 1]!);
  return { doctor, restartAgent: vi.fn().mockResolvedValue(undefined) } as unknown as Api;
};

describe("Doctor in Settings", () => {
  it("Run again gets focus back when the check is done", async () => {
    render(<DoctorSection api={fake([OK, WARN])} onSignedOut={vi.fn()} />);
    await screen.findByTestId("doctor-problems");
    const run = screen.getByTestId("doctor-run");
    press(run);
    await waitFor(() => expect(run).not.toBeDisabled());
    await waitFor(() => expect(screen.getByTestId("doctor-run")).toHaveFocus());
  });
  it("the summary is a live region, so Run again's result is read out", async () => {
    render(<DoctorSection api={fake([OK])} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("doctor-summary")).toHaveAttribute("role", "status");
  });
  it("a restart moves focus to the note that says how it went, even when its row goes", async () => {
    render(<DoctorSection api={fake([OK, WARN], [OK])} onSignedOut={vi.fn()} />);
    press(await screen.findByTestId("doctor-action"));
    const note = await screen.findByTestId("doctor-note");
    await waitFor(() => expect(note).toHaveFocus());
    await waitFor(() => expect(screen.queryByTestId("doctor-problems")).toBeNull());
    expect(note).toHaveFocus();
  });
});

describe("Doctor on Home", () => {
  it("Check again, still a problem: focus back on Check again", async () => {
    render(<DoctorHomeBanner api={fake([WARN])} onSignedOut={vi.fn()} />);
    press(await screen.findByTestId("doctor-home-run"));
    await waitFor(() => expect(screen.getByTestId("doctor-home-run")).not.toBeDisabled());
    await waitFor(() => expect(screen.getByTestId("doctor-home-run")).toHaveFocus());
  });
  it("Check again, all well: the banner goes and focus moves to the checklist's title", async () => {
    render(<><h1 tabIndex={-1} data-testid="gs-title">Get started</h1><DoctorHomeBanner api={fake([WARN], [OK])} onSignedOut={vi.fn()} /></>);
    press(await screen.findByTestId("doctor-home-run"));
    await waitFor(() => expect(screen.queryByTestId("doctor-home")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("gs-title")).toHaveFocus());
  });
});
