import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserPanel, DOWN_RETRY_MS, type BrowserPanelProps } from "../../src/browser/BrowserPanel";
import type { LiveDeps } from "../../src/browser/live";
import { Api, ApiError } from "../../src/api";
import { BROWSER_LIMITS, type BrowserState, type BrowserView } from "../../src/contract";

// B3: the owner's browser panel. The live view is faked here (browser-live.test.ts covers it); these check what the owner sees
// and which calls go out, in which order.

const T0 = "2026-12-05T10:00:00.000Z";
const view = (o: Partial<BrowserView> = {}): BrowserView => ({ agentId: "a_1", running: true, active: true, holder: "agent", since: T0, helpPending: false, session: 1, host: "example.com", title: "Sign in", ...o });

// A live view that never connects: the panel stays on "Connecting".
const LIVE: LiveDeps = { loadRfb: () => new Promise(() => undefined), openSocket: () => { throw new Error("unused"); } };

function setup(o: Partial<BrowserPanelProps> = {}, first: BrowserView = view(), firstFails?: unknown) {
  const log: string[] = [];
  const api = {
    browserView: vi.fn(async () => first),
    browserTake: vi.fn(async () => { log.push("take"); return view({ holder: "owner", since: "2026-12-05T10:01:00.000Z" }); }),
    browserRelease: vi.fn(async (_id: string, note?: string) => { log.push(`release:${note ?? ""}`); return view({ since: "2026-12-05T10:02:00.000Z" }); }),
    browserRestart: vi.fn(async () => { log.push("restart"); return view(); }),
    browserType: vi.fn(async (_id: string, text: string, submit: boolean) => { log.push(`type:${text}:${submit}`); }),
    browserDownloads: vi.fn(async () => ({ files: [] as { name: string; size: number; savedAt: string }[], maxMb: 100 })),
    browserClearDownloads: vi.fn(async () => undefined),
    setBrowserDownloadCap: vi.fn(async (n: number) => n),
  };
  if (firstFails) api.browserView.mockRejectedValueOnce(firstFails);
  const onClose = vi.fn();
  const r = render(<BrowserPanel api={api} agentId="a_1" agentName="Ada" onClose={onClose} onSignedOut={() => undefined} quietMs={50}
    liveDeps={LIVE} {...o} />);
  return { api, log, onClose, r };
}

describe("BrowserPanel (B3)", () => {
  it("shows who holds control, the page's title and host as plain text, and Take control", async () => {
    setup({}, view({ title: "<img src=x onerror=alert(1)>" }));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"));
    expect(screen.getByTestId("browser-page").textContent).toBe("<img src=x onerror=alert(1)> · example.com");
    expect(document.querySelector("img[src='x']")).toBeNull();
    expect(screen.getByTestId("browser-take")).toBeEnabled();
    expect(screen.queryByTestId("browser-release")).toBeNull();
    expect(screen.getByTestId("browser-mode").textContent).toBe("Connecting");
  });

  it("take control, type into the focused field, then hand back with a note", async () => {
    const { api, log } = setup();
    await waitFor(() => expect(api.browserView).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("browser-take"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("You have control"));
    fireEvent.change(screen.getByTestId("browser-type-text"), { target: { value: "hunter" } });
    fireEvent.click(screen.getByTestId("browser-type-enter"));
    fireEvent.click(screen.getByTestId("browser-type-send"));
    await waitFor(() => expect(log).toContain("type:hunter:true"));
    // The box clears after the send resolves, a tick after the call is logged (failed under CI load when checked at once).
    await waitFor(() => expect((screen.getByTestId("browser-type-text") as HTMLInputElement).value).toBe(""));
    // The note has a visible label, not a placeholder, so it stays readable while typing (commander, 390).
    const noteField = screen.getByLabelText("Note for Ada (optional)");
    expect(noteField).toBe(screen.getByTestId("browser-release-note"));
    expect(noteField.getAttribute("placeholder")).toBeNull();
    fireEvent.change(screen.getByTestId("browser-release-note"), { target: { value: "Signed in for you" } });
    expect(screen.getByTestId("browser-release-note-label").textContent).toContain("Note for Ada (optional)");
    fireEvent.click(screen.getByTestId("browser-release"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"));
    expect(log).toEqual(["take", "type:hunter:true", "release:Signed in for you"]);
  });

  it("the stream's newer state wins: a restart elsewhere hands control back, and the controls follow", async () => {
    const { r, api } = setup({}, view({ holder: "owner" }));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("You have control"));
    const st: BrowserState = { active: true, holder: "agent", since: "2026-12-05T10:05:00.000Z", helpPending: false, session: 1 };
    r.rerender(<BrowserPanel api={api} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined} streamState={st} liveDeps={LIVE} />);
    expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control");
    expect(screen.queryByTestId("browser-type")).toBeNull();
  });

  it("a help request shows the agent's reason as plain text, with Take control", async () => {
    setup({}, view({ helpPending: true, helpReason: "Two-step code needed <script>" }));
    await waitFor(() => expect(screen.getByTestId("browser-help-reason").textContent).toBe("Two-step code needed <script>"));
    expect(screen.getByTestId("browser-holder").textContent).toBe("Ada needs your help");
    expect(document.querySelector(".browser-panel script")).toBeNull();
  });

  it("#669: the screen and one side column holding the type field, the note and Hand back share bp-body", async () => {
    const { api } = setup({}, view({ holder: "owner" }));
    await waitFor(() => expect(api.browserView).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("browser-release")).toBeInTheDocument());
    const side = screen.getByTestId("browser-side");
    const body = side.parentElement!;
    expect(body.className).toBe("bp-body");
    expect(body.querySelector(".bp-main > .bp-screen")).not.toBeNull();
    for (const id of ["browser-type-text", "browser-type-enter", "browser-type-send", "browser-release-note", "browser-release"]) {
      expect(side.contains(screen.getByTestId(id))).toBe(true);
    }
    // The column is the wide expanded view only; elsewhere the wrappers add no box, so the floating view and a phone stay stacked.
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    expect(css).toContain(".bp-body, .bp-main, .bp-side { display: contents; }");
    expect(css).toMatch(/\.browser-panel\.max \.bp-body \{ display: grid; grid-template-columns: minmax\(0, 1fr\) 320px;/);
    // Only the row's own inputs fill the column width; the note's input inside .bp-field (a column flex) keeps its height.
    expect(css).toContain(".browser-panel.max .bp-side .bp-row > input[type=text] { flex-basis: 100%; }");
  });

  it("restart asks first", async () => {
    const { log } = setup();
    await waitFor(() => expect(screen.getByTestId("browser-restart-ask")).toBeEnabled());
    expect(screen.queryByTestId("browser-restart-now")).toBeNull();
    fireEvent.click(screen.getByTestId("browser-restart-ask"));
    fireEvent.click(screen.getByTestId("browser-restart-now"));
    await waitFor(() => expect(log).toEqual(["restart"]));
  });

  it("D94: no second-factor gate after sign-in; it connects at once and a stray 2fa_required isn't worded as one", () => {
    const { api } = setup({});
    expect(api.browserView).toHaveBeenCalled();
    expect(screen.queryByTestId("browser-error")).toBeNull();
    expect(screen.getByTestId("browser-panel").textContent).not.toMatch(/two-step|two-factor/i);
  });

  it("an error from the server reads as a sentence", async () => {
    const { api } = setup();
    api.browserTake.mockRejectedValueOnce(new ApiError(503, "browser_down"));
    await waitFor(() => expect(screen.getByTestId("browser-take")).toBeEnabled());
    fireEvent.click(screen.getByTestId("browser-take"));
    await waitFor(() => expect(screen.getByTestId("browser-error").textContent).toBe("Ada's browser isn't answering. Try again, or restart it."));
  });

  it("a browser that isn't running says so in the head, offers Restart there, and recovers after it", async () => {
    const { log } = setup({}, view(), new ApiError(503, "browser_down"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser not running"));
    expect(screen.getByTestId("browser-mode").textContent).toBe("Off");
    expect(screen.getByTestId("browser-panel").textContent).not.toMatch(/Connecting/);
    expect(screen.getByTestId("browser-error").textContent).toBe("Ada's browser isn't answering. Try again, or restart it.");
    fireEvent.click(screen.getByTestId("browser-head-restart"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"));
    expect(log).toEqual(["restart"]);
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
    expect(screen.queryByTestId("browser-error")).toBeNull();
  });

  // Pace tests run on real timers with the panel's pace shortened (DOWN = the 15 s pace, SHOT = the few-seconds pace): faked
  // setInterval together with waitFor was flaky under CI load (it failed backend's runs on 3baeb3e and 355ecf4).
  const DOWN = 120, SHOT = 20;
  const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

  it("while the browser is down, screenshots are asked for at the slow pace instead of every few seconds", async () => {
    const noLive: LiveDeps = { loadRfb: () => Promise.reject(new Error("no")), openSocket: () => { throw new Error("unused"); } };
    setup({ liveDeps: noLive, downRetryMs: DOWN, shotEveryMs: SHOT }, view(), new ApiError(503, "browser_down"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser not running"));
    const src = () => screen.getByTestId("browser-shot").getAttribute("src");
    const first = await waitFor(() => src());
    await sleep(SHOT * 3);
    expect(src()).toBe(first);
    await waitFor(() => expect(src()).not.toBe(first), { timeout: DOWN * 5 });
  });

  it("a browser that comes back without a Restart here clears the down head on the next good screenshot", async () => {
    const noLive: LiveDeps = { loadRfb: () => Promise.reject(new Error("no")), openSocket: () => { throw new Error("unused"); } };
    const { api } = setup({ liveDeps: noLive, downRetryMs: 60_000, shotEveryMs: SHOT }, view(), new ApiError(503, "browser_down"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser not running"));
    const shot = await waitFor(() => screen.getByTestId("browser-shot"));
    const calls = api.browserView.mock.calls.length;
    fireEvent.load(shot);
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"));
    expect(api.browserView.mock.calls.length).toBe(calls + 1);
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
    // Back at the normal pace: a new screenshot soon, not at the slow pace.
    const src = screen.getByTestId("browser-shot").getAttribute("src");
    await waitFor(() => expect(screen.getByTestId("browser-shot").getAttribute("src")).not.toBe(src), { timeout: SHOT * 20 });
    // A good screenshot while not down fetches nothing more.
    fireEvent.load(screen.getByTestId("browser-shot"));
    await sleep(SHOT);
    expect(api.browserView.mock.calls.length).toBe(calls + 1);
  });

  it("down before any screenshot poll started: the view is asked for again at the slow pace until it answers, then no more", async () => {
    // Fake timers: the count can't drift with a loaded machine (release flake on 0e1ea49; QA's nit on cbd3832e).
    vi.useFakeTimers();
    try {
      const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      const { api } = setup({ downRetryMs: DOWN }, view(), new ApiError(503, "browser_down"));
      await tick(0);
      expect(screen.getByTestId("browser-holder").textContent).toBe("Browser not running");
      expect(screen.queryByTestId("browser-shot")).toBeNull();
      expect(api.browserView).toHaveBeenCalledTimes(1);
      await tick(DOWN - 1);
      expect(api.browserView).toHaveBeenCalledTimes(1); // not before the slow pace
      await tick(1);
      expect(api.browserView).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control");
      await tick(DOWN * 5);
      expect(api.browserView).toHaveBeenCalledTimes(2); // answered: the slow retry has stopped
    } finally { vi.useRealTimers(); }
  });

  it("a running browser that isn't answering says so with no Restart in the head, and clears itself when it answers again", async () => {
    const { api, log } = setup({ downRetryMs: DOWN }, view(), new ApiError(503, "browser_busy"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser isn't answering"));
    expect(screen.getByTestId("browser-mode").textContent).toBe("Off");
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
    expect(screen.getByTestId("browser-error").textContent).toBe("Ada's browser is running but isn't answering. It's left alone; this panel tries again by itself.");
    expect(api.browserView).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"), { timeout: DOWN * 10 });
    expect(screen.queryByTestId("browser-error")).toBeNull();
    expect(log).toEqual([]);
  });

  it("Take answered browser_busy shows the busy head, no head Restart, and leaves the owner holding nothing", async () => {
    const { api } = setup();
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Ada has control"));
    api.browserTake.mockRejectedValueOnce(new ApiError(503, "browser_busy"));
    fireEvent.click(screen.getByTestId("browser-take"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser isn't answering"));
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
    expect(screen.queryByTestId("browser-release")).toBeNull();
  });

  it("switching to another agent drops the first one's down head and error before the new view answers", async () => {
    const { api, r } = setup({}, view(), new ApiError(503, "browser_down"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser not running"));
    let answer: (v: BrowserView) => void = () => undefined;
    api.browserView.mockImplementationOnce(() => new Promise<BrowserView>((res) => { answer = res; }));
    r.rerender(<BrowserPanel api={api} agentId="a_2" agentName="Bo" onClose={() => undefined} onSignedOut={() => undefined} quietMs={50} liveDeps={LIVE} />);
    expect(screen.getByTestId("browser-holder").textContent).not.toBe("Browser not running");
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
    expect(screen.queryByTestId("browser-error")).toBeNull();
    expect(api.browserView).toHaveBeenLastCalledWith("a_2");
    act(() => { answer(view({ agentId: "a_2" })); });
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Bo has control"));
  });

  it("a browser that is off says so in the head, with no Restart there", async () => {
    setup({}, view(), new ApiError(409, "browser_off"));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("Browser is off"));
    expect(screen.queryByTestId("browser-head-restart")).toBeNull();
  });

  it("an idle session collapses to Browser session ended, and can be shown again; close closes", async () => {
    const { onClose } = setup({}, view({ active: false }));
    await waitFor(() => expect(screen.getByTestId("browser-ended").textContent).toContain("Browser session ended, example.com"));
    fireEvent.click(screen.getByText("Show again"));
    expect(screen.getByTestId("browser-holder")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("browser-close"));
    expect(onClose).toHaveBeenCalled();
  });

  it("never collapses while the owner holds control", async () => {
    setup({}, view({ active: false, holder: "owner" }));
    await waitFor(() => expect(screen.getByTestId("browser-holder").textContent).toBe("You have control"));
    await act(() => new Promise((r) => setTimeout(r, 120)));
    expect(screen.queryByTestId("browser-ended")).toBeNull();
  });
});

describe("browser routes in the api client (B3)", () => {
  it("screenshot and live paths are same-origin, with a checked id", () => {
    expect(Api.browserScreenshotPath("a_1", 3)).toBe("/api/agents/a_1/browser/screenshot?n=3");
    expect(Api.browserScreenshotPath("a_1", 3, 480)).toBe("/api/agents/a_1/browser/screenshot?n=3&w=480");
    expect([Api.thumbWidth(300), Api.thumbWidth(320), Api.thumbWidth(400), Api.thumbWidth(400, 2), Api.thumbWidth(2000), Api.thumbWidth(0)]).toEqual([320, 320, 480, 960, 960, 320]);
    expect(Api.browserLivePath("a_1")).toBe("/api/agents/a_1/browser/live");
    expect(() => Api.browserLivePath("../x")).toThrow();
  });
  it("release sends a trimmed note only when there is one; features.browser counts only when literally true", async () => {
    const calls: Array<[string, string | undefined]> = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      calls.push([String(u), i?.body as string | undefined]);
      if (String(u) === "/api/session") return new Response(JSON.stringify({ csrfToken: "t" }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(view()), { headers: { "Content-Type": "application/json" } });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.browserRelease("a_1", "  ");
    await api.browserRelease("a_1", " thanks ");
    expect(calls.slice(1)).toEqual([["/api/agents/a_1/browser/release", "{}"], ["/api/agents/a_1/browser/release", "{\"note\":\"thanks\"}"]]);
    expect(Api.features({ features: { browser: "true" } } as never).browser).toBe(false);
    expect(Api.features({ features: { browser: true } } as never).browser).toBe(true);
  });
});

describe("BrowserPanel hand-back failure (QA on #64)", () => {
  it("a failed hand-back leaves the owner in control, input passing again, with the error shown", async () => {
    const sent: number[] = []; let channel: { send(d: Uint8Array): void } | undefined;
    const sock = { binaryType: "", protocol: "binary", readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send: (d: Uint8Array) => sent.push(...d), close: () => undefined };
    const rfb = { viewOnly: true, scaleViewport: false, background: "", focusOnClick: false, disconnect: () => undefined, addEventListener: () => undefined };
    const live: LiveDeps = { loadRfb: async () => function (_t: HTMLElement, c: { send(d: Uint8Array): void }) { channel = c; return rfb; } as never, openSocket: () => sock as never };
    const api = {
      browserView: vi.fn(async () => view({ holder: "owner" })),
      browserTake: vi.fn(), browserRestart: vi.fn(), browserType: vi.fn(),
      browserDownloads: vi.fn(async () => ({ files: [] as { name: string; size: number; savedAt: string }[], maxMb: 100 })),
      browserClearDownloads: vi.fn(async () => undefined),
      setBrowserDownloadCap: vi.fn(async (n: number) => n),
      browserRelease: vi.fn(async () => { throw new ApiError(503, "browser_down"); }),
    };
    render(<BrowserPanel api={api as never} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined} liveDeps={live} />);
    await waitFor(() => expect(screen.getByTestId("browser-release")).toBeEnabled());
    await waitFor(() => expect(rfb.viewOnly).toBe(false));
    channel!.send(Uint8Array.from([..."RFB 003.008\n"].map((c) => c.charCodeAt(0)).concat([1, 1])));
    fireEvent.click(screen.getByTestId("browser-release"));
    await waitFor(() => expect(screen.getByTestId("browser-error").textContent).toContain("isn't answering"));
    expect(screen.getByTestId("browser-holder").textContent).toBe("You have control");
    sent.length = 0;
    channel!.send(Uint8Array.of(4, 1, 0, 0, 0, 0, 0, 0x61));
    expect(sent[0]).toBe(4); // the gate is open again
  });
});

describe("BrowserPanel picture in picture (owner's choice)", () => {
  it("keeps the view on screen", async () => {
    const { clampSpot } = await import("../../src/browser/BrowserPanel");
    expect(clampSpot({ right: -50, bottom: 5000 }, 380, 300, 1280, 800)).toEqual({ right: 8, bottom: 492 });
    expect(clampSpot({ right: 5000, bottom: -3 }, 380, 300, 1280, 800)).toEqual({ right: 892, bottom: 8 });
    // D133: a view taller (or wider) than the window keeps its top, where the header is, inside the window.
    const tall = clampSpot({ right: 16, bottom: 300 }, 380, 1200, 1280, 600);
    expect(tall.bottom).toBe(8);
    expect(600 - tall.bottom - Math.min(1200, 600 - 16)).toBeGreaterThanOrEqual(8); // the top as CSS caps the height
    expect(clampSpot({ right: 5000, bottom: 8 }, 900, 300, 390, 844).right).toBe(8);
  });
  it("floats at a spot, moves with a drag of its top bar and with the arrow keys, and remembers the spot when reopened", async () => {
    const { resetPipSpot } = await import("../../src/browser/BrowserPanel");
    resetPipSpot();
    Object.assign(HTMLElement.prototype, { setPointerCapture: () => undefined });
    // jsdom has no PointerEvent: a MouseEvent with a pointerId stands in, so clientX/clientY arrive.
    if (typeof window.PointerEvent === "undefined") {
      class PE extends MouseEvent { pointerId: number; constructor(t: string, i: PointerEventInit = {}) { super(t, i); this.pointerId = i.pointerId ?? 0; } }
      vi.stubGlobal("PointerEvent", PE);
    }
    const { r } = setup();
    const panel = screen.getByTestId("browser-panel");
    expect(panel.className).toContain("pip");
    await waitFor(() => expect(panel.style.right).not.toBe(""));
    const at = () => ({ right: parseInt(panel.style.right, 10), bottom: parseInt(panel.style.bottom, 10) });
    const start = at();
    const head = screen.getByTestId("browser-head");
    // Dragged right 60 and up 60: 60 nearer the right edge, 60 further from the bottom.
    fireEvent.pointerDown(head, { pointerId: 1, button: 0, clientX: 100, clientY: 500 });
    fireEvent.pointerMove(head, { pointerId: 1, clientX: 160, clientY: 440 });
    fireEvent.pointerUp(head, { pointerId: 1 });
    expect(at()).toEqual({ right: start.right - 60, bottom: start.bottom + 60 });
    fireEvent.pointerMove(head, { pointerId: 1, clientX: 400, clientY: 100 }); // released: no more moving
    expect(at()).toEqual({ right: start.right - 60, bottom: start.bottom + 60 });
    fireEvent.keyDown(screen.getByTestId("browser-move"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByTestId("browser-move"), { key: "ArrowUp" });
    const after = { right: start.right - 36, bottom: start.bottom + 84 };
    expect(at()).toEqual(after);
    // A press on a button in the bar is that button's, not a drag.
    fireEvent.pointerDown(screen.getByTestId("browser-close"), { pointerId: 2, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(head, { pointerId: 2, clientX: 300, clientY: 300 });
    expect(at()).toEqual(after);
    r.unmount();
    setup();
    await waitFor(() => expect(screen.getByTestId("browser-panel").style.right).toBe(`${after.right}px`));
  });
  it("expanded, it fills the window and doesn't float", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Expand the browser view" }));
    const panel = screen.getByTestId("browser-panel");
    expect(panel.className).toContain("max");
    expect(panel.className).not.toContain("pip");
    expect(panel.style.right).toBe("");
  });
});

describe("BrowserPanel picture in picture: size and memory", () => {
  it("the corner resizes it with the arrow keys within its limits, and the place and width are remembered in this browser", async () => {
    const { resetPipSpot, clampWidth, PIP_WIDTH } = await import("../../src/browser/BrowserPanel");
    resetPipSpot();
    expect(clampWidth(50, 1280)).toBe(PIP_WIDTH.min);
    expect(clampWidth(5000, 1280)).toBe(PIP_WIDTH.max);
    expect(clampWidth(5000, 700)).toBe(684);
    setup();
    const panel = screen.getByTestId("browser-panel");
    await waitFor(() => expect(panel.style.right).not.toBe(""));
    const handle = screen.getByTestId("browser-resize");
    fireEvent.keyDown(handle, { key: "ArrowLeft" }); // jsdom measures 0 wide: the first step lands on the minimum
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(panel.style.width).toBe(`${PIP_WIDTH.min + PIP_WIDTH.step}px`);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(panel.style.width).toBe(`${PIP_WIDTH.min}px`);
    const saved = JSON.parse(window.localStorage.getItem("orcie.browserPip") ?? "{}");
    expect(saved).toEqual({ right: parseInt(panel.style.right, 10), bottom: parseInt(panel.style.bottom, 10), width: PIP_WIDTH.min });
    expect(Object.keys(saved).sort()).toEqual(["bottom", "right", "width"]); // a place on screen only
  });
  it("a reload reads the remembered place back, and ignores a bad one", async () => {
    vi.resetModules();
    window.localStorage.setItem("orcie.browserPip", JSON.stringify({ right: 40, bottom: 120, width: 520 }));
    const fresh = await import("../../src/browser/BrowserPanel");
    render(<fresh.BrowserPanel api={{ browserView: vi.fn(async () => view()), browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })) } as never} agentId="a_1" agentName="Ada" onClose={() => undefined} onSignedOut={() => undefined} liveDeps={LIVE} />);
    const panel = await screen.findByTestId("browser-panel");
    expect([panel.style.right, panel.style.bottom, panel.style.width]).toEqual(["40px", "120px", "520px"]);
    vi.resetModules();
    for (const bad of ["{\"right\":\"x\",\"bottom\":1}", "not json", "{\"right\":-5,\"bottom\":1}", "null"]) {
      window.localStorage.setItem("orcie.browserPip", bad);
      expect(fresh.readSpot(), bad).toBeUndefined();
    }
    fresh.resetPipSpot();
    window.localStorage.removeItem("orcie.browserPip");
  });
});
