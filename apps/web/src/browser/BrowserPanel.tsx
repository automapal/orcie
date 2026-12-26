// The owner's live view of an agent's browser (spec 07.1, agent-browser B3): watch, take control, hand back with a note, type
// into the focused field (phones have no keyboard on the live view), restart. Live view first; screenshots when it fails.
// Owner only; the server checks everything again. Page title, host and help reason are untrusted text, shown as plain text.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Api, ApiError, SignedOutError } from "../api";
import { BROWSER_LIMITS, type BrowserState, type BrowserView } from "../contract";
import { Icon } from "../Icons";
import { t, useT, type TKey } from "../i18n";
import { tryAgainText } from "../notEncrypted";
import { DownloadsSection } from "./DownloadsSection";
import { useFocusAfter } from "../focusAfter";
import { startLive, defaultLiveDeps, type LiveDeps, type LiveFallback, type LiveHandle, type LiveStatus } from "./live";

export interface BrowserPanelProps {
  api: Pick<Api, "browserView" | "browserTake" | "browserRelease" | "browserRestart" | "browserType" | "browserDownloads" | "browserClearDownloads" | "setBrowserDownloadCap"> & { readonly publicAddress?: boolean };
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
  /** #279 / PR 1328 [automapal-orcie-frontend]: a member (not the owner) watches: no downloads cap (an owner setting). */
  member?: boolean;
  /** A member who may not post (canSend=false) watches only: no Take, Restart, typing, hand-back or Clear (the server says 403). */
  readOnly?: boolean;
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

/** Keeps the whole view on screen. A view taller than the window sits at the bottom edge; CSS caps its height at the window's,
 * so its top, where the header is, stays on screen too (D133). */
export function clampSpot(s: PipSpot, w: number, h: number, vw: number, vh: number): PipSpot {
  const right = Math.min(Math.max(EDGE, s.right), Math.max(EDGE, vw - w - EDGE));
  const bottom = Math.min(Math.max(EDGE, s.bottom), Math.max(EDGE, vh - h - EDGE));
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
    if (e.code === "browser_off") return t("browser.err.off", { name });
    if (e.code === "browser_down") return t("browser.err.down", { name });
    if (e.code === "browser_busy") return t("browser.err.busy", { name });
    if (e.code === "not_holding") return t("browser.err.notHolding");
    if (e.code === "cannot_send") return t("browser.err.watchOnly", { name });
  }
  return tryAgainText(e);
}

/** The words for live.ts's fallback code, in the chosen language. */
const WHY_KEYS: Readonly<Record<LiveFallback, TKey>> = {
  load: "browser.why.load", connect: "browser.why.connect", start: "browser.why.start", noAnswer: "browser.why.noAnswer",
  noPicture: "browser.why.noPicture", refused: "browser.why.refused", closed: "browser.why.closed", dropped: "browser.why.dropped",
};
export function whyWords(why: LiveFallback): string { return t(WHY_KEYS[why]); }

/** Which down head a refusal shows, if any: from the view poll, Take or Restart. */
function downOf(e: unknown): "off" | "down" | "busy" | undefined {
  if (!(e instanceof ApiError)) return undefined;
  return e.code === "browser_off" ? "off" : e.code === "browser_down" ? "down" : e.code === "browser_busy" ? "busy" : undefined;
}

/** How often a panel whose browser is down tries again. */
export const DOWN_RETRY_MS = 15_000;

export function BrowserPanel({ api, agentId, agentName, streamState, onClose, onSignedOut, liveDeps = defaultLiveDeps, quietMs = 4_000, downRetryMs = DOWN_RETRY_MS, shotEveryMs = BROWSER_LIMITS.screenshotEveryMs, member = false, readOnly = false }: BrowserPanelProps) {
  const tr = useT();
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
  // a11y pass [automapal-orcie-fe]: where focus goes after each action, never <body>. A busy control stays focusable
  // (aria-disabled) and this ref refuses a second press while one is under way.
  const focusAfter = useFocusAfter(box);
  const busyNow = useRef(false);
  const askId = useId();

  // The stream's state wins over an older fetched view (it is sent on every change).
  const state: BrowserState | undefined = streamState && view && streamState.since >= view.since ? streamState : view ?? streamState;
  const owner = !readOnly && state?.holder === "owner";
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
  // Focus inside the view when it collapses (or comes back) lands on what is shown then, not on <body>.
  const focusInside = () => { const a = document.activeElement; return !!a && a !== document.body && !!box.current?.contains(a); };
  useEffect(() => {
    if (!idle) return;
    const t = setTimeout(() => { if (focusInside()) focusAfter({ testid: "browser-show-again" }); setEnded(true); }, quietMs);
    return () => clearTimeout(t);
  }, [idle, quietMs, focusAfter]);
  const endedNow = useRef(ended); endedNow.current = ended;
  useEffect(() => {
    if (!state?.active) return;
    if (endedNow.current && focusInside()) focusAfter({ testid: "browser-expand" });
    setEnded(false);
  }, [state?.active, state?.session]); // eslint-disable-line react-hooks/exhaustive-deps

  // `marksDown`: only Take and Restart turn a refusal into the down head; a failed hand-back or typing keeps "You have control".
  const act = async (fn: () => Promise<BrowserView | void>, after?: () => void, marksDown = false) => {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(true); setError(undefined);
    try { const v = await fn(); if (v) setView(v); after?.(); }
    catch (e) { const d = marksDown ? downOf(e) : undefined; if (d) setDown(d); fail(e); }
    finally { busyNow.current = false; setBusy(false); }
  };
  // Take hides itself: focus goes to the typing field it brings. Hand back brings Take back.
  const take = () => act(() => api.browserTake(agentId), () => focusAfter({ testid: "browser-type-text" }), true);
  const release = (e?: FormEvent) => {
    e?.preventDefault();
    if (busyNow.current) return;
    handle.current?.setHolding(false); // key-ups first, then no more input, before the hand-back reaches the server
    return act(async () => {
      try { return await api.browserRelease(agentId, note); }
      catch (err) { handle.current?.setHolding(owner); throw err; } // still holding: let input through again (QA on #64)
    }, () => { setNote(""); focusAfter({ testid: "browser-take" }); });
  };
  const restart = () => act(() => api.browserRestart(agentId), () => {
    setConfirmRestart(false); setDown(undefined); setTimeout(() => setAttempt((n) => n + 1), 2_500);
    focusAfter({ testid: owner ? "browser-expand" : "browser-restart-ask" });
  }, true);
  // Typing empties the field (so Type turns disabled): focus stays in the field for the next words.
  const type = (e: FormEvent) => {
    e.preventDefault();
    if (!text) return;
    return act(() => api.browserType(agentId, text, enter), () => { setText(""); focusAfter({ testid: "browser-type-text" }); });
  };
  const askRestart = () => { if (busyNow.current) return; setConfirmRestart(true); focusAfter({ testid: "browser-restart-now" }); };
  const cancelRestart = () => { setConfirmRestart(false); focusAfter({ testid: "browser-restart-ask" }); };
  const reconnect = () => { setAttempt((n) => n + 1); focusAfter({ testid: "browser-expand" }); };
  // Escape closes the innermost thing: the restart question, else the expanded view. Keys meant for the page in the live view are its own.
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest(".bp-live")) return;
    if (confirmRestart && (e.target as HTMLElement).closest(".bp-restart-confirm")) { e.preventDefault(); e.stopPropagation(); if (!busyNow.current) cancelRestart(); return; }
    // Expand stays in the page, so focus moves now (focusAfter would leave focus that sits on a control still shown, e.g. Clear).
    if (expanded) { e.preventDefault(); e.stopPropagation(); setExpanded(false); box.current?.querySelector<HTMLElement>('[data-testid="browser-expand"]')?.focus(); }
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
      onKeyDown={resizeKey} aria-label={tr("browser.resize")} title={tr("browser.resizeTitle")} />
  );
  const grip = (
    <button type="button" className="bp-icon bp-grip" data-testid="browser-move" onKeyDown={nudge} aria-label={tr("browser.move")} title={tr("browser.moveTitle")}>
      <span aria-hidden="true">{"\u283F"}</span></button>
  );

  const page = [state?.title, state?.host].filter(Boolean).join(" · ");
  // Without two-step sign-in the view never connects: say what's wrong instead of "Connecting" (commander on #116).
  const holderText = tr(down === "off" ? "browser.holder.off" : down === "busy" ? "browser.holder.busy" : down ? "browser.holder.down" : !state ? "browser.holder.connecting"
    : owner ? "browser.holder.you" : state.helpPending ? "browser.holder.help" : "browser.holder.agent", { name: agentName });
  const mode = tr(down ? "browser.mode.off" : live.kind === "live" ? "browser.mode.live" : live.kind === "shots" ? "browser.mode.shots" : live.kind === "replaced" ? "browser.mode.paused" : "browser.mode.connecting");

  if (ended) {
    return (
      <section ref={box} className="browser-panel pip ended" style={floatStyle} data-testid="browser-panel" aria-label={tr("browser.label", { name: agentName })}>
        <p className="bp-ended" data-testid="browser-ended" onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
          {grip}
          <Icon name="browser" /> <span>{state?.host ? tr("browser.endedAt", { host: state.host }) : tr("browser.ended")}</span>
          <button type="button" className="link" data-testid="browser-show-again" onClick={() => { setEnded(false); focusAfter({ testid: "browser-expand" }); }}>{tr("browser.showAgain")}</button>
          <button type="button" className="bp-icon" data-testid="browser-close" onClick={onClose} aria-label={tr("browser.close")} title={tr("browser.closeTitle")}><Icon name="close" /></button>
        </p>
      </section>
    );
  }

  return (
    <section ref={box} className={`browser-panel${expanded ? " max" : " pip"}${owner ? " owner" : ""}`} style={floatStyle} data-testid="browser-panel" aria-label={tr("browser.label", { name: agentName })} onKeyDown={onKey}>
      {resizer}
      <header className="bp-head" data-testid="browser-head" onPointerDown={grab} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
        {expanded ? null : grip}
        {expanded ? null : <button type="button" className="bp-icon" data-testid="browser-reset-spot" onClick={resetSpot} aria-label={tr("browser.resetSpot")} title={tr("browser.resetSpotTitle")}><Icon name="home" /></button>}
        {/* Owner (12-22, #2857): the status, page and mode sit on the right, beside Expand and Close; on a narrow window they
           stack in that right-hand column instead of taking a second row from the picture, and never push Expand out. */}
        <div className="bp-meta" data-testid="browser-meta">
          <span className={`bp-holder${down ? " down" : owner ? " owner" : state?.helpPending ? " help" : ""}`} data-testid="browser-holder" role="status">{holderText}</span>
          <span className="bp-page" data-testid="browser-page" title={page}>{page || (running ? "" : tr("browser.starting"))}</span>
          {/* #392 [automapal-orcie-fe-3]: the mode is a status too, so a fall back to screenshots (or a pause) is announced. */}
          <span className={`bp-mode mode-${!down ? live.kind : "off"}`} data-testid="browser-mode" title={mode} role="status">{mode}</span>
        </div>
        {down === "down" && !readOnly ? <button type="button" className="bp-head-restart" data-testid="browser-head-restart" onClick={() => void restart()} aria-disabled={busy || undefined}>{tr("browser.restart")}</button> : null}
        <button type="button" className="bp-icon" data-testid="browser-expand" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded} aria-label={tr(expanded ? "browser.shrink" : "browser.expand")} title={tr(expanded ? "browser.shrinkTitle" : "browser.expandTitle")}>
          <Icon name={expanded ? "shrink" : "expand"} /></button>
        <button type="button" className="bp-icon" data-testid="browser-close" onClick={onClose} aria-label={tr("browser.close")} title={tr("browser.closeKeeps", { name: agentName })}><Icon name="close" /></button>
      </header>
      {/* Owner (#669): on a wide window the expanded view puts the controls (type, Press Enter, Type, the note, Hand back and
         Downloads) in a column about 320px wide on the right, so the picture keeps the full height. bp-body and bp-main are
         display: contents everywhere else, so the floating view and a phone keep the stacked layout. */}
      <div className="bp-body">
        <div className="bp-main">
          {state?.helpPending && !owner ? (
            <div className="bp-help" data-testid="browser-help" role="alert">
              <strong>{tr("browser.helpAsk", { name: agentName })}</strong>
              {state.helpReason ? <span className="bp-reason" data-testid="browser-help-reason">{state.helpReason}</span>
                : <span className="bp-reason admin-sub" data-testid="browser-help-hidden">{tr("browser.noReason")}</span>}
            </div>
          ) : null}
          <div className="bp-screen">
            <div className="bp-live" data-testid="browser-live" ref={target} hidden={live.kind === "shots" || live.kind === "replaced"} />
            {shots ? <img className="bp-shot" data-testid="browser-shot" src={Api.browserScreenshotPath(agentId, shotN, Api.thumbWidth(box.current?.clientWidth ?? 480, window.devicePixelRatio))} alt={tr("browser.shotAlt", { name: agentName })} onError={() => setCheck((n) => n + 1)} onLoad={() => { if (down) setCheck((n) => n + 1); }} /> : null}
            {!down && (live.kind === "connecting" || live.kind === "waiting") ? <p className="bp-overlay">{tr(live.kind === "connecting" ? "browser.connecting" : "browser.waiting")}</p> : null}
            {live.kind === "replaced" ? (
              <div className="bp-overlay" data-testid="browser-replaced">
                <p>{tr("browser.replaced")}</p>
                <button type="button" data-testid="browser-watch-here" onClick={reconnect}>{tr("browser.watchHere")}</button>
              </div>
            ) : null}
          </div>
          {live.kind === "shots" && live.why ? (
            <p className="bp-note" data-testid="browser-live-off"><span>{tr("browser.liveOff", { why: whyWords(live.why), seconds: BROWSER_LIMITS.screenshotEveryMs / 1000 })}</span>
              <button type="button" className="link" data-testid="browser-reconnect" onClick={reconnect}>{tr("browser.reconnect")}</button></p>
          ) : null}
        </div>
        <div className="bp-side" data-testid="browser-side">
          {error ? <p className="bp-msg error" data-testid="browser-error" role="alert">{error}</p> : null}
          <div className="bp-controls">
            {readOnly ? <p className="bp-note" data-testid="browser-watch-only">{tr("browser.watchOnly", { name: agentName })}</p> : owner ? (
              <>
                <form className="bp-row" data-testid="browser-type" onSubmit={type}>
                  <input type="text" data-testid="browser-type-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={BROWSER_LIMITS.typeMax}
                    placeholder={tr("browser.typePh")} aria-label={tr("browser.typeLabel")} autoComplete="off" spellCheck={false} />
                  <label className="bp-check"><input type="checkbox" data-testid="browser-type-enter" checked={enter} onChange={(e) => setEnter(e.target.checked)} /> {tr("browser.pressEnter")}</label>
                  <button type="submit" data-testid="browser-type-send" disabled={!text} aria-disabled={busy || undefined}>{tr("browser.type")}</button>
                </form>
                <form className="bp-row" onSubmit={(e) => void release(e)}>
                  <label className="bp-field" data-testid="browser-release-note-label">
                    <span>{tr("browser.note", { name: agentName })}</span>
                    <input type="text" data-testid="browser-release-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={BROWSER_LIMITS.noteMax} />
                  </label>
                  <button type="submit" className="primary" data-testid="browser-release" aria-disabled={busy || undefined}>{tr("browser.handBack")}</button>
                </form>
              </>
            ) : (
              <div className="bp-row">
                <button type="button" className="primary" data-testid="browser-take" onClick={() => void take()} disabled={!running} aria-disabled={busy || undefined}>{tr("browser.take")}</button>
                {confirmRestart ? (
                  <span className="bp-confirm bp-restart-confirm" role="group" aria-labelledby={askId} data-testid="browser-restart-confirm">
                    {/* #392 [automapal-orcie-fe-3]: the question names the group, so Restart and Cancel are heard with what they answer. */}
                    <span id={askId}>{tr("browser.restartAsk")}</span>
                    <button type="button" data-testid="browser-restart-now" onClick={() => void restart()} aria-disabled={busy || undefined}>{tr("browser.restart")}</button>
                    <button type="button" data-testid="browser-restart-cancel" onClick={() => { if (!busyNow.current) cancelRestart(); }} aria-disabled={busy || undefined}>{tr("common.cancel")}</button>
                  </span>
                ) : <button type="button" data-testid="browser-restart-ask" onClick={askRestart} aria-disabled={busy || undefined}>{tr("browser.restartBrowser")}</button>}
              </div>
            )}
          </div>
          <DownloadsSection member={member} readOnly={readOnly} compact={!expanded} leaveTo="browser-expand" api={api} agentId={agentId} agentName={agentName} onSignedOut={onSignedOut} />
        </div>
      </div>
    </section>
  );
}
