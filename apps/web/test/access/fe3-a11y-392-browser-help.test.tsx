// #392 a11y pass [automapal-orcie-fe-3]: the browser view and the help notice, in en and zh-CN. Already covered elsewhere (not
// repeated here): focus after each action and busy buttons (test/browser/browser-view-a11y), Dismiss focus order and refusals
// (test/chat/help-dismiss), the Chinese words (test/i18n/d140-browser-zh). New here:
// fe3-392-label: every notice button's name contains its visible words (zh-CN "Dismiss all" did not).
// fe3-392-err: a refused dismiss's message describes its Dismiss button.
// fe3-392-restart: the restart question names the group that holds Restart and Cancel.
// fe3-392-mode: the live/screenshots/paused mode is a status, so a fall back is announced.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserPanel } from "../../src/browser/BrowserPanel";
import { BrowserHelpNotice } from "../../src/browser/HelpNotice";
import type { LiveDeps } from "../../src/browser/live";
import type { BrowserView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const T0 = "2026-12-05T10:00:00.000Z";
const view = (o: Partial<BrowserView> = {}): BrowserView => ({ agentId: "a_1", running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "example.com", title: "Sign in", ...o });
const LIVE: LiveDeps = { loadRfb: () => new Promise(() => undefined), openSocket: () => { throw new Error("unused"); } };
const ASKS = [{ id: "a_1", name: "Ada", reason: "sign in" }, { id: "a_2", name: "Bo" }];

function panel() {
  const api = {
    browserView: vi.fn(async () => view()),
    browserTake: vi.fn(async () => view()),
    browserRelease: vi.fn(async () => view()),
    browserRestart: vi.fn(async () => view()),
    browserType: vi.fn(async () => undefined),
    browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })),
    browserClearDownloads: vi.fn(async () => undefined),
    setBrowserDownloadCap: vi.fn(async (n: number) => n),
  };
  return render(<BrowserPanel api={api} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined} quietMs={60_000} liveDeps={LIVE} />);
}

describe.each(["en", "zh-CN"] as const)("#392 browser view and help notice (%s)", (locale) => {
  it("fe3-392-label: each notice button's accessible name contains its visible words", () => {
    act(() => setLocale(locale));
    render(<BrowserHelpNotice asks={ASKS} onOpen={() => undefined} onDismiss={async () => undefined} />);
    for (const id of ["browser-help-open-a_1", "browser-help-dismiss-a_1", "browser-help-open-a_2", "browser-help-dismiss-a_2", "browser-help-dismiss-all"]) {
      const b = screen.getByTestId(id);
      expect(b.getAttribute("aria-label"), id).toContain(b.textContent!.trim());
    }
  });

  it("fe3-392-err: a refused dismiss's message describes its Dismiss; it goes when the next try starts", async () => {
    act(() => setLocale(locale));
    let refuse = true;
    const onDismiss = vi.fn(async () => { if (refuse) throw new Error("no"); });
    render(<BrowserHelpNotice asks={ASKS} onOpen={() => undefined} onDismiss={onDismiss} />);
    const b = screen.getByTestId("browser-help-dismiss-a_1");
    expect(b).not.toHaveAttribute("aria-describedby");
    fireEvent.click(b);
    const err = await screen.findByTestId("browser-help-dismiss-error-a_1");
    expect(err.textContent).toBe(t("browser.noticeDismissFailed"));
    expect(b.getAttribute("aria-describedby")).toBe(err.id);
    expect(screen.getByTestId("browser-help-dismiss-a_2")).not.toHaveAttribute("aria-describedby");
    refuse = false;
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByTestId("browser-help-dismiss-error-a_1")).toBeNull());
  });

  it("fe3-392-restart: Restart and Cancel sit in a group named by the question", async () => {
    act(() => setLocale(locale));
    panel();
    fireEvent.click(await screen.findByTestId("browser-restart-ask"));
    const group = screen.getByRole("group", { name: t("browser.restartAsk") });
    expect(group).toContainElement(screen.getByTestId("browser-restart-now"));
    expect(group).toContainElement(screen.getByTestId("browser-restart-cancel"));
  });

  it("fe3-392-mode: the view's mode is a status", async () => {
    act(() => setLocale(locale));
    panel();
    const mode = await screen.findByTestId("browser-mode");
    expect(mode).toHaveAttribute("role", "status");
    expect(mode.textContent).toBe(t("browser.mode.connecting"));
  });
});
