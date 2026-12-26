// #195 a11y pass [automapal-orcie-fe]: the live browser view. Focus after each action (Escape included) lands on what is shown
// then, never <body>; a busy button keeps focus (aria-disabled, a second press is refused); the notice's visible text is in its
// name. In en and zh-CN. The e2e a11y-195-browser-view.spec.ts runs the same steps in a real browser at 1280 and 390 with axe.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserPanel } from "../../src/browser/BrowserPanel";
import { DownloadsSection } from "../../src/browser/DownloadsSection";
import { BrowserHelpNotice } from "../../src/browser/HelpNotice";
import type { LiveDeps } from "../../src/browser/live";
import type { BrowserView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const T0 = "2026-12-05T10:00:00.000Z";
const view = (o: Partial<BrowserView> = {}): BrowserView => ({ agentId: "a_1", running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "example.com", title: "Sign in", ...o });
const LIVE: LiveDeps = { loadRfb: () => new Promise(() => undefined), openSocket: () => { throw new Error("unused"); } };
const FILES = [{ name: "report.pdf", size: 2048, savedAt: T0 }];

/** A promise the test resolves: holds a request open so the busy state can be checked. */
function gate<T>() { let open!: (v: T) => void; const p = new Promise<T>((ok) => { open = ok; }); return { p, open }; }
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase();
const press = (tid: string) => { const el = screen.getByTestId(tid); el.focus(); fireEvent.click(el); };
/** Expand is a plain button whose name swaps (lead #5630: no aria-pressed with a swapped label). */
const expandIs = (open: boolean) => { const b = screen.getByTestId("browser-expand"); expect(b).not.toHaveAttribute("aria-pressed"); expect(b).toHaveAccessibleName(t(open ? "browser.shrink" : "browser.expand")); };
const esc = (tid: string) => fireEvent.keyDown(screen.getByTestId(tid), { key: "Escape" });

function panel(first = view(), o: { files?: typeof FILES; quietMs?: number } = {}) {
  const take = gate<BrowserView>();
  const api = {
    browserView: vi.fn(async () => first),
    browserTake: vi.fn(() => take.p),
    browserRelease: vi.fn(async () => view()),
    browserRestart: vi.fn(async () => view()),
    browserType: vi.fn(async () => undefined),
    browserDownloads: vi.fn(async () => ({ files: [...(o.files ?? [])], maxMb: 100 })),
    browserClearDownloads: vi.fn(async () => undefined),
    setBrowserDownloadCap: vi.fn(async (n: number) => n),
  };
  const r = render(<BrowserPanel api={api} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined}
    quietMs={o.quietMs ?? 60_000} liveDeps={LIVE} />);
  return { api, take, r };
}

describe.each(["en", "zh-CN"] as const)("browser view a11y (%s)", (locale) => {
  it("Take keeps focus while busy, refuses a second press, then focus goes to the typing field; Hand back -> Take", async () => {
    act(() => setLocale(locale));
    const { api, take } = panel();
    await waitFor(() => expect(screen.getByTestId("browser-take")).toBeTruthy());
    press("browser-take");
    await waitFor(() => expect(screen.getByTestId("browser-take")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("browser-take")).not.toBeDisabled();
    expect(focused()).toBe("browser-take");
    fireEvent.click(screen.getByTestId("browser-take"));
    expect(api.browserTake).toHaveBeenCalledTimes(1);
    await act(async () => take.open(view({ holder: "owner" })));
    await waitFor(() => expect(focused()).toBe("browser-type-text"));
    press("browser-release");
    await waitFor(() => expect(focused()).toBe("browser-take"));
  });

  it("restart: ask -> Restart now; Escape and Cancel close only the question, back to its button", async () => {
    act(() => setLocale(locale));
    const { api } = panel();
    await waitFor(() => screen.getByTestId("browser-restart-ask"));
    press("browser-restart-ask");
    await waitFor(() => expect(focused()).toBe("browser-restart-now"));
    esc("browser-restart-now");
    await waitFor(() => expect(focused()).toBe("browser-restart-ask"));
    expect(screen.queryByTestId("browser-restart-now")).toBeNull();
    press("browser-restart-ask"); press("browser-restart-cancel");
    await waitFor(() => expect(focused()).toBe("browser-restart-ask"));
    press("browser-restart-ask"); press("browser-restart-now");
    await waitFor(() => expect(api.browserRestart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(focused()).toBe("browser-restart-ask"));
  });

  it("Escape shrinks the expanded view (focus on Expand); in the downloads question it closes only that question", async () => {
    act(() => setLocale(locale));
    panel(view(), { files: FILES });
    await waitFor(() => screen.getByTestId("browser-expand"));
    press("browser-expand");
    await waitFor(() => expandIs(true));
    press("downloads-clear");
    await waitFor(() => expect(focused()).toBe("downloads-clear-now"));
    esc("downloads-clear-now");
    await waitFor(() => expect(focused()).toBe("downloads-clear"));
    expandIs(true);
    esc("downloads-clear");
    await waitFor(() => expandIs(false));
    expect(focused()).toBe("browser-expand");
  });

  it("Clear in the small view (which then hides the section) leaves focus on Expand", async () => {
    act(() => setLocale(locale));
    const { api } = panel(view(), { files: FILES });
    await waitFor(() => screen.getByTestId("downloads-clear"));
    press("downloads-clear"); press("downloads-clear-now");
    await waitFor(() => expect(api.browserClearDownloads).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("downloads")).toBeNull());
    await waitFor(() => expect(focused()).toBe("browser-expand"));
  });

  it("a session that goes quiet with focus inside collapses to Show again, which brings focus back to the view", async () => {
    act(() => setLocale(locale));
    panel(view({ active: false }), { quietMs: 30 });
    await waitFor(() => screen.getByTestId("browser-restart-ask"));
    screen.getByTestId("browser-restart-ask").focus();
    await waitFor(() => expect(focused()).toBe("browser-show-again"));
    press("browser-show-again");
    await waitFor(() => expect(focused()).toBe("browser-expand"));
  });

  it("downloads (full view): Clear now keeps focus while busy and refuses a second press, then focus goes to the cap field", async () => {
    act(() => setLocale(locale));
    const clear = gate<undefined>();
    const api = { browserDownloads: vi.fn(async () => ({ files: FILES, maxMb: 100 })), browserClearDownloads: vi.fn(() => clear.p), setBrowserDownloadCap: vi.fn(async (n: number) => n) };
    render(<DownloadsSection api={api} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    await waitFor(() => screen.getByTestId("downloads-clear"));
    expect(screen.getByRole("heading", { level: 2 })).toBeTruthy();
    press("downloads-clear"); press("downloads-clear-now");
    await waitFor(() => expect(screen.getByTestId("downloads-clear-now")).toHaveAttribute("aria-disabled", "true"));
    expect(focused()).toBe("downloads-clear-now");
    fireEvent.click(screen.getByTestId("downloads-clear-now"));
    esc("downloads-clear-now"); // ignored while busy
    expect(api.browserClearDownloads).toHaveBeenCalledTimes(1);
    await act(async () => clear.open(undefined));
    await waitFor(() => expect(focused()).toBe("downloads-cap"));
  });

  it("help notice: Open's visible text is in its name; a busy Dismiss stays focused and is refused", async () => {
    act(() => setLocale(locale));
    const d = gate<void>();
    const onDismiss = vi.fn(() => d.p);
    render(<BrowserHelpNotice asks={[{ id: "a_1", name: "Ada", reason: "sign in" }]} onOpen={() => undefined} onDismiss={onDismiss} />);
    const open = screen.getByTestId("browser-help-open-a_1");
    expect(open.textContent).toContain("Ada");
    expect(open.getAttribute("aria-label")).toContain(open.textContent!);
    press("browser-help-dismiss-a_1");
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("browser-help-dismiss-a_1")).not.toBeDisabled();
    expect(focused()).toBe("browser-help-dismiss-a_1");
    fireEvent.click(screen.getByTestId("browser-help-dismiss-a_1"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await act(async () => d.open());
  });
});
