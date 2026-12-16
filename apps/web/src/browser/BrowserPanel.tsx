// The owner's live view of an agent's browser (spec 07.1, agent-browser B3): watch, take control, hand back with a note, type
// into the focused field (phones have no keyboard on the live view), restart. Live view first; screenshots when it fails.
// Owner only; the server checks everything again. Page title, host and help reason are untrusted text, shown as plain text.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Api, ApiError, SignedOutError } from "../api";
import { BROWSER_LIMITS, type BrowserState, type BrowserView } from "../contract";
import { Icon } from "../Icons";
import { startLive, defaultLiveDeps, type LiveDeps, type LiveHandle, type LiveStatus } from "./live";

export interface BrowserPanelProps {
  api: Pick<Api, "browserView" | "browserTake" | "browserRelease" | "browserRestart" | "browserType"> & { readonly publicAddress?: boolean };
  agentId: string;
  agentName: string;
  /** The latest state from the owner stream's `browser` event, if any. */
  streamState?: BrowserState | undefined;
  /** Two-step sign-in is on: the server refuses the live view, screenshots and control without it. */
  onClose: () => void;
  onSignedOut: () => void;
  liveDeps?: LiveDeps;
  /** Quiet time before an idle session collapses (two of the server's ~2 s checks). */
  quietMs?: number;
  /** The slow pace while the browser is down or busy, and the normal screenshot pace; tests run them fast on real timers. */
  downRetryMs?: number;
  shotEveryMs?: number;
}

/** Where the floating view sits: px from the viewport's right and bottom edges, and its width on a desktop (the owner can
 * resize it there). Remembered in this browser across reloads: a place on screen, nothing about the agent or the page. */
export interface PipSpot { readonly right: number; readonly bottom: number; readonly width?: number | undefined }
const PIP_KEY = "orcie.browserPip";
const EDGE = 8; // never closer than this to a viewport edge
const STEP = 24; // one arrow-key move
export const PIP_WIDTH = { min: 300, max: 960, step: 40 } as const;
export function readSpot(): PipSpot | undefined {
  try {
    const v = JSON.parse(window.localStorage.getItem(PIP_KEY) ?? "null") as { right?: unknown; bottom?: unknown; width?: unknown } | null;
    const n = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 100_000;
    if (!v || !n(v.right) || !n(v.bottom)) return undefined;
    return { right: v.right as number, bottom: v.bottom as number, ...(n(v.width) ? { width: v.width as number } : {}) };
  } catch { return undefined; }
}
function writeSpot(s: PipSpot): void {
  try { window.localStorage.setItem(PIP_KEY, JSON.stringify(s)); } catch { /* storage may be unavailable */ }
}
let lastSpot: PipSpot | undefined = typeof window === "undefined" ? undefined : readSpot();
export function resetPipSpot(): void { lastSpot = undefined; try { window.localStorage.removeItem(PIP_KEY); } catch { /* */ } }
/** A width the floating view may take in a viewport this wide. */
export function clampWidth(w: number, vw: number): number { return Math.round(Math.max(PIP_WIDTH.min, Math.min(w, PIP_WIDTH.max, vw - 2 * EDGE))); }
const wideScreen = () => window.innerWidth > 640;

/** Keeps the whole view on screen, and its header above all: a view taller than the window is placed as if it were the window's
 * height (CSS caps it there), so its top, where the header is, never goes above the window (D133). */
export function clampSpot(s: PipSpot, w: number, h: number, vw: number, vh: number): PipSpot {
  const right = Math.min(Math.max(EDGE, s.right), Math.max(EDGE, vw - Math.min(w, vw - 2 * EDGE) - EDGE));
  const bottom = Math.min(Math.max(EDGE, s.bottom), Math.max(EDGE, vh - Math.min(h, vh - 2 * EDGE) - EDGE));
  return { right: Math.round(right), bottom: Math.round(bottom), ...(s.width !== undefined ? { width: s.width } : {}) };
}

/** First place (the owner's choice): the bottom right of the conversation, just above the message box, so typing is never covered. */
function firstSpot(el: HTMLElement): PipSpot {
  const main = el.closest("main") ?? document.body;
  const box = main.querySelector(".mbox");
  const right = window.innerWidth - main.getBoundingClientRect().right + 16;
  const above = box ? box.getBoundingClientRect().top : window.innerHeight;
  return { right, bottom: window.innerHeight - above + 12 };
}

function errorText(e: unknown, name: string): string {
  if (e instanceof ApiError) {
    if (e.code === "browser_off") return `${name}'s browser is off. Turn it on in ${name}'s profile.`;
    if (e.code === "browser_down") return `${name}'s browser isn't answering. Try again, or restart it.`;
    if (e.code === "browser_busy") return `${name}'s browser is running but isn't answering. It's left alone; this panel tries again by itself.`;
    if (e.code === "not_holding") return "Take control first.";
  }
  return "That didn't work. Try again.";
}

/** Which down head a refusal shows, if any: from the view poll, Take or Restart. */
function downOf(e: unknown): "off" | "down" | "busy" | undefined {
  if (!(e instanceof ApiError)) return undefined;
  return e.code === "browser_off" ? "off" : e.code === "browser_down" ? "down" : e.code === "browser_busy" ? "busy" : undefined;
}

/** How often a panel whose browser is down tries again. */
export const DOWN_RETRY_MS = 15_000;

export function BrowserPanel({ api, agentId, agentName, streamState, onClose, onSignedOut, liveDeps = defaultLiveDeps, quietMs = 4_000, downRetryMs = DOWN_RETRY_MS, shotEveryMs = BROWSER_LIMITS.screenshotEveryMs }: BrowserPanelProps) {
  const [view, setView] = useState<BrowserView | undefined>();
  const [live, setLive] = useState<LiveStatus>({ kind: "connecting" });
  const [attempt, setAttempt] = useState(0); // bump to reconnect
  const [shotN, setShotN] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [text, setText] = useState("");
  const [enter, setEnter] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [ended, setEnded] = useState(false);
  const [spot, setSpot] = useState<PipSpot | undefined>(lastSpot);
  // The browser isn't there (off, or its container is gone): say so in the head instead of "Connecting" forever (commander, 2026-12-06).
  // busy: the container runs but the browser doesn't answer; it's never restarted from here (backend 285d0f5).
  const [down, setDown] = useState<"off" | "down" | "busy" | undefined>();
  const [check, setCheck] = useState(0); // bump to fetch the view again
  const box = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; from: PipSpot; w?: number } | undefined>(undefined);
  const target = useRef<HTMLDivElement>(null);
  const handle = useRef<LiveHandle | undefined>(undefined);

  // The stream's state wins over an older fetched view (it is sent on every change).
  const state: BrowserState | undefined = streamState && view && streamState.since >= view.since ? streamState : view ?? streamState;
  const owner = state?.holder === "owner";
  const running = view ? view.running : true;
  const fail = useCallback((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setError(errorText(e, agentName)); }, [agentName, onSignedOut]);

  // Another agent's panel starts clean: an earlier agent's down state or error isn't this one's (QA on 9048f66).
  useEffect(() => { setDown(undefined); setError(undefined); }, [agentId]);

  useEffect(() => {
    let alive = true;
    api.browserView(agentId).then((v) => {
      if (!alive) return;
      setView(v);
      setDown(undefined); setError(undefined);
    }).catch((e) => {
      if (!alive) return;
      const d = downOf(e); if (d) setDown(d);
      fail(e);
    });
    return () => { alive = false; };
  }, [api, agentId, fail, check, attempt]);

  // The live view: one per open panel; reconnects on `attempt`.
  useEffect(() => {
    if (ended || !target.current) return;
    const h = startLive(target.current, Api.browserLivePath(agentId), false, setLive, liveDeps, api.publicAddress === true);
    handle.current = h;
    return () => { h.stop(); if (handle.current === h) handle.current = undefined; };
  }, [agentId, ended, attempt, liveDeps]);

  // Input goes out only while the owner holds control (the server enforces it too).
  useEffect(() => { handle.current?.setHolding(owner); }, [owner, live.kind]);

  // Screenshot fallback: a fresh same-origin image every few seconds (no blob or data URLs).
  const shots = live.kind === "shots" && !ended;
  useEffect(() => {
    if (!shots) return;
    // While the browser is down, ask less often (QA on e556a9e); the next good answer brings the normal pace back.
    const t = setInterval(() => setShotN((n) => n + 1), down ? downRetryMs : shotEveryMs);
    return () => clearInterval(t);
  }, [shots, down, downRetryMs, shotEveryMs]);

  // Down with no screenshot poll running (the live view never fell back to screenshots): ask for the view again at the
  // slow pace, so a browser restarted from elsewhere is noticed without a reload (QA on de07d32).
  useEffect(() => {
    if ((down !== "down" && down !== "busy") || shots) return;
    const t = setInterval(() => setCheck((n) => n + 1), downRetryMs);
    return () => clearInterval(t);
  }, [down, shots, downRetryMs]);

  // An idle session collapses to "Browser session ended" after two quiet checks, never while the owner holds control.
  const idle = state !== undefined && !state.active && !owner && !state.helpPending;
  useEffect(() => {
    if (!idle) return;
    const t = setTimeout(() => setEnded(true), quietMs);
    return () => clearTimeout(t);
  }, [idle, quietMs]);
  useEffect(() => { if (state?.active) setEnded(false); }, [state?.active, state?.session]);

  // `marksDown`: only Take and Restart turn a refusal into the down head; a failed hand-back or typing keeps "You have control".
  const act = async (fn: () => Promise<BrowserView | void>, after?: () => void, marksDown = false) => {
    setBusy(true); setError(undefined);
    try { const v = await fn(); if (v) setView(v); after?.(); }
    catch (e) { const d = marksDown ? downOf(e) : undefined; if (d) setDown(d); fail(e); }
    finally { setBusy(false); }
  };
  const take = () => act(() => api.browserTake(agentId), undefined, true);
  const release = (e?: FormEvent) => {
    e?.preventDefault();
    handle.current?.setHolding(false); // key-ups first, then no more input, before the hand-back reaches the server
    return act(async () => {
      try { return await api.browserRelease(agentId, note); }
      catch (err) { handle.current?.setHolding(owner); throw err; } // still holding: let input through again (QA on #64)
    }, () => setNote(""));
  };
  const restart = () => act(() => api.browserRestart(agentId), () => { setConfirmRestart(false); setDown(undefined); setTimeout(() => setAttempt((n) => n + 1), 2_500); }, true);
  const type = (e: FormEvent) => {
    e.preventDefault();
    if (!text) return;
    return act(() => api.browserType(agentId, text, enter), () => setText(""));
  };

  // Picture in picture (the owner's choice): the view floats over the conversation and can be dragged by its header.
  const place = useCallback((s: PipSpot) => {
    const el = box.current;
    const r = el?.getBoundingClientRect();
    const width = s.width !== undefined ? clampWidth(s.width, window.innerWidth) : undefined;
    // A new width changes the height too (the picture keeps its shape): scale the measured height with it. A phone keeps the
    // saved width for the next wide window but doesn't show it (CSS sets the width), so it measures the view as shown (D133).
    const shown = wideScreen() ? width : undefined;
    const h = r && shown !== undefined && r.width > 0 ? r.height * (shown / r.width) : r?.height ?? 0;
    const next = clampSpot({ ...s, ...(width !== undefined ? { width } : {}) }, shown ?? r?.width ?? 0, h, window.innerWidth, window.innerHeight);
    lastSpot = next; setSpot(next); writeSpot(next);
  }, []);
  // First open: the first place. A spot saved in another window size (or on another screen) is clamped to this one at once,
  // not only on the next resize (D133).
  useLayoutEffect(() => { if (box.current) place(spot ?? firstSpot(box.current)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The view grows when the owner takes control (more rows) or the picture loads; it is anchored at the bottom, so it grows
  // upwards: place it again whenever its size changes, so the header can't end up above the window (D133).
  useEffect(() => {
    const el = box.current;
    if (!el || expanded || typeof ResizeObserver === "undefined") return; // expanded fills the window: nothing to place
    const ro = new ResizeObserver(() => { if (lastSpot) place(lastSpot); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [place, expanded, ended]);
  const resetSpot = () => { resetPipSpot(); if (box.current) place(firstSpot(box.current)); };
  useEffect(() => {
    const onResize = () => { if (lastSpot) place(lastSpot); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [place]);
  const grab = (e: PointerEvent<HTMLElement>) => {
    if (expanded || !spot || e.button !== 0 || (e.target as HTMLElement).closest("button:not(.bp-grip), a, input")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: spot };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.w !== undefined) place({ ...d.from, width: d.w - (e.clientX - d.x) }); // the handle is on the left: drag left to widen
    else place({ ...d.from, right: d.from.right - (e.clientX - d.x), bottom: d.from.bottom - (e.clientY - d.y) });
  };
  // Desktop only: the corner handle at the top left (the view is anchored bottom right, so that corner is the free one).
  const grabResize = (e: PointerEvent<HTMLElement>) => {
    if (expanded || !spot || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: spot, w: spot.width ?? box.current?.getBoundingClientRect().width ?? 380 };
  };
  const resizeKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!spot) return;
    const d = { ArrowLeft: PIP_WIDTH.step, ArrowRight: -PIP_WIDTH.step }[e.key];
    if (!d) return;
    e.preventDefault();
    place({ ...spot, width: (spot.width ?? box.current?.getBoundingClientRect().width ?? 380) + d });
  };
  const drop = (e: PointerEvent<HTMLElement>) => { if (drag.current?.id === e.pointerId) drag.current = undefined; };
  const nudge = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!spot) return;
    const d = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, STEP], ArrowDown: [0, -STEP] }[e.key];
    if (!d) return;
    e.preventDefault();
    place({ ...spot, right: spot.right - d[0]!, bottom: spot.bottom + d[1]! });
  };
  const wide = wideScreen();
  const floatStyle = expanded || !spot ? undefined : { right: `${spot.right}px`, bottom: `${spot.bottom}px`, ...(wide && spot.width !== undefined ? { width: `${spot.width}px` } : {}) };
  const resizer = expanded || !wide ? null : (
    <button type="button" className="bp-resize" data-testid="browser-resize" onPointerDown={grabResize} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}
      onKeyDown={resizeKey} aria-label="Resize the browser view: Left arrow makes it wider, Right arrow narrower, or drag this corner" title="Drag to resize" />
  );
  const grip = (
    <button type="button" className="bp-icon bp-grip" data-testid="browser-move" onKeyDown={nudge} aria-label="Move the browser view: arrow keys, or drag its top bar" title="Drag to move">
      <span aria-hidden="true">{"\u283F"}</span></button>
  );

  const page = [state?.title, state?.host].filter(Boolean).join(" · ");
  // Without two-step sign-in the view never connects: say what's wrong instead of "Connecting" (commander on #116).
  const holderText = down === "off" ? "Browser is off" : down === "busy" ? "Browser isn't answering" : down ? "Browser not running" : !state ? "Connecting" : owner ? "You have control" : state.helpPending ? `${agentName} needs your help` : `${agentName} has control`;
  const mode = down ? "Off" : live.kind === "live" ? "Live" : live.kind === "shots" ? "Screenshots" : live.kind === "replaced" ? "Paused" : "Connecting";

  if (ended) {
    return (
      <section ref={box} className="browser-panel pip ended" style={floatStyle} data-testid="browser-panel" aria-label={`${agentName}'s browser`}>
        <p className="bp-ended" data-testid="browser-ended" onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
          {grip}
          <Icon name="browser" /> <span>Browser session ended{state?.host ? `, ${state.host}` : ""}</span>
          <button type="button" className="link" onClick={() => setEnded(false)}>Show again</button>
          <button type="button" className="bp-icon" data-testid="browser-close" onClick={onClose} aria-label="Close the browser view" title="Close"><Icon name="close" /></button>
        </p>
      </section>
    );
  }

  return (
    <section ref={box} className={`browser-panel${expanded ? " max" : " pip"}${owner ? " owner" : ""}`} style={floatStyle} data-testid="browser-panel" aria-label={`${agentName}'s browser`}>
      {resizer}
      <header className="bp-head" data-testid="browser-head" onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
        {expanded ? null : grip}
        {expanded ? null : <button type="button" className="bp-icon" data-testid="browser-reset-spot" onClick={resetSpot} aria-label="Reset position: put the browser view back at the bottom right" title="Reset position"><Icon name="home" /></button>}
        <span className={`bp-holder${down ? " down" : owner ? " owner" : state?.helpPending ? " help" : ""}`} data-testid="browser-holder" role="status">{holderText}</span>
        <span className="bp-page" data-testid="browser-page" title={page}>{page || (running ? "" : "Starting…")}</span>
        <span className={`bp-mode mode-${!down ? live.kind : "off"}`} data-testid="browser-mode" title={mode}>{mode}</span>
        {down === "down" ? <button type="button" className="bp-head-restart" data-testid="browser-head-restart" onClick={() => void restart()} disabled={busy}>Restart</button> : null}
        <button type="button" className="bp-icon" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded} aria-label={expanded ? "Shrink the browser view" : "Expand the browser view"} title={expanded ? "Shrink" : "Expand"}>
          <Icon name={expanded ? "shrink" : "expand"} /></button>
        <button type="button" className="bp-icon" data-testid="browser-close" onClick={onClose} aria-label="Close the browser view" title={`Close (${agentName} keeps its browser)`}><Icon name="close" /></button>
      </header>
      {(
        <>
          {state?.helpPending && !owner ? (
            <div className="bp-help" data-testid="browser-help" role="alert">
              <strong>{agentName} asks for your help.</strong>
              {state.helpReason ? <span className="bp-reason" data-testid="browser-help-reason">{state.helpReason}</span>
                : <span className="bp-reason admin-sub" data-testid="browser-help-hidden">It gave no reason: it had already read a web page, so the reason could have come from that page.</span>}
            </div>
          ) : null}
          <div className="bp-screen">
            <div className="bp-live" data-testid="browser-live" ref={target} hidden={live.kind === "shots" || live.kind === "replaced"} />
            {shots ? <img className="bp-shot" data-testid="browser-shot" src={Api.browserScreenshotPath(agentId, shotN, Api.thumbWidth(box.current?.clientWidth ?? 480, window.devicePixelRatio))} alt={`Screenshot of ${agentName}'s browser`} onError={() => setCheck((n) => n + 1)} onLoad={() => { if (down) setCheck((n) => n + 1); }} /> : null}
            {!down && (live.kind === "connecting" || live.kind === "waiting") ? <p className="bp-overlay">{live.kind === "connecting" ? "Connecting…" : "Waiting for the first picture…"}</p> : null}
            {live.kind === "replaced" ? (
              <div className="bp-overlay" data-testid="browser-replaced">
                <p>This browser view opened in another window or tab.</p>
                <button type="button" onClick={() => setAttempt((n) => n + 1)}>Watch here</button>
              </div>
            ) : null}
          </div>
          {live.kind === "shots" && live.why ? (
            <p className="bp-note" data-testid="browser-live-off"><span>Live view unavailable ({live.why}). Showing a screenshot every {BROWSER_LIMITS.screenshotEveryMs / 1000} seconds.</span>
              <button type="button" className="link" onClick={() => setAttempt((n) => n + 1)}>Reconnect</button></p>
          ) : null}
          {error ? <p className="bp-msg error" data-testid="browser-error" role="alert">{error}</p> : null}
          <div className="bp-controls">
            {owner ? (
              <>
                <form className="bp-row" data-testid="browser-type" onSubmit={type}>
                  <input type="text" data-testid="browser-type-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={BROWSER_LIMITS.typeMax}
                    placeholder="Type into the focused field" aria-label="Text to type into the focused field" autoComplete="off" spellCheck={false} />
                  <label className="bp-check"><input type="checkbox" data-testid="browser-type-enter" checked={enter} onChange={(e) => setEnter(e.target.checked)} /> Press Enter</label>
                  <button type="submit" data-testid="browser-type-send" disabled={busy || !text}>Type</button>
                </form>
                <form className="bp-row" onSubmit={(e) => void release(e)}>
                  <label className="bp-field" data-testid="browser-release-note-label">
                    <span>Note for {agentName} (optional)</span>
                    <input type="text" data-testid="browser-release-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={BROWSER_LIMITS.noteMax} />
                  </label>
                  <button type="submit" className="primary" data-testid="browser-release" disabled={busy}>Hand back</button>
                </form>
              </>
            ) : (
              <div className="bp-row">
                <button type="button" className="primary" data-testid="browser-take" onClick={() => void take()} disabled={busy || !running}>Take control</button>
                {confirmRestart ? (
                  <span className="bp-confirm">
                    <span>Restart? Open pages close; logins stay.</span>
                    <button type="button" data-testid="browser-restart-now" onClick={() => void restart()} disabled={busy}>Restart</button>
                    <button type="button" onClick={() => setConfirmRestart(false)}>Cancel</button>
                  </span>
                ) : <button type="button" data-testid="browser-restart-ask" onClick={() => setConfirmRestart(true)} disabled={busy}>Restart browser</button>}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
