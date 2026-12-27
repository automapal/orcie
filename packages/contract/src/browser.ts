// The owner's view of an agent's browser (agent-browser B3 and B4). Every route is owner only; writes need CSRF and a session
// that passed 2FA, and are audited. Members never see a browser. 404 for an unknown agent, 409 `browser_off` when the agent has
// no browser on, 503 `browser_down` when its sidecar does not answer.
//
// GET  /api/agents/:id/browser                -> BrowserView.
// POST /api/agents/:id/browser/take      {}   -> BrowserView. The owner holds control: the sidecar refuses the agent everything
//                                                but reads (screenshots, DOM and accessibility trees); input, navigation, tabs
//                                                and page scripts are refused. Audited browser.take.
// POST /api/agents/:id/browser/release {note?} -> BrowserView. Control goes back to the agent; `note` (at most
//                                                BROWSER_LIMITS.noteMax, plain text) reaches the agent with the hand-back.
//                                                Audited browser.release (without the note's text).
// POST /api/agents/:id/browser/decline   {}  -> BrowserView. #955: the owner dismisses a pending help request. Help is no longer
//                                                pending and the agent keeps control; its request_browser_help is told the owner
//                                                declined (never that the work is done). Nothing pending: the view, unchanged.
//                                                Audited browser.decline. [automapal-orcie-fe-4]
// POST /api/agents/:id/browser/type {text, submit?} -> {ok: true}. Types into the focused field; only while the owner holds
//                                                control (409 `not_holding`). For a phone, where the live view has no keyboard.
// POST /api/agents/:id/browser/restart  {}    -> BrowserView. Restarts Chromium (the profile stays); control returns to the agent.
// GET  /api/agents/:id/browser/screenshot     -> image/png, `cache-control: no-store`. The fallback when the live view fails;
//                                                the page polls it every BROWSER_LIMITS.screenshotEveryMs.
//                                                `?w=320|480|960`: a JPEG (quality 70) that wide instead, kept 2 s per agent and
//                                                width on the server; any other w is 400 `bad_width`. No w: the full PNG.
// GET  /api/agents/:id/browser/live           -> WebSocket (same origin; the server checks the session cookie and Origin),
//                                                subprotocol "binary". Raw RFB (VNC) both ways, relayed by the server over
//                                                `docker exec`; no port is published and VNC has no password of its own.
//                                                **View-only unless the owner holds control:** the server drops the page's key,
//                                                pointer and clipboard messages (RFB client types 4, 5, 6) while the agent holds
//                                                control, so the page must not rely on its own state. At most one live view per
//                                                agent per session; a second closes the first (code 4001).
// GET  /api/agents/:id/browser/downloads     -> {files: [{name, size, sha256, savedAt, type, url?}], maxMb}. What the browser saved into the agent's
//                                                downloads/ folder. While there are any, the agent's file and shell turns are marked untrusted.
//                                                type is guessed from the extension (else application/octet-stream); url is the
//                                                http(s) address it came from, when known (never data: or blob:). Both come from the web page.
// POST /api/agents/:id/browser/downloads/clear {} -> {removed}. Deletes the files and the list; this (and only this) lifts that mark.
//   #636: {name} -> {removed:1} (404 when not listed) is "Allow agent to read" for one file: its row goes, the file stays.
// GET /api/notices also has {type:"browser.download", agentId, file} for each saved file until it is allowed or cleared.
//                                                Owner only; audited browser.downloads_cleared.
// GET/PUT /api/browser/download-cap {maxMb}   -> {maxMb, limitMb}. The per-file cap (default 100, 1..limitMb); audited browser.download_cap.
//                                                limitMb is the browser disk size (else the free space); over it is 400 `bad_cap`
//                                                with limitMb. Every file also counts against the agent's disk quota (507 stops it).
//                                                A file over the cap that came from an http(s) URL raises an owner approval
//                                                "Allow <name> (<size>) from <host>?" (action `download <url>`); approved, one file
//                                                from that URL may pass the cap, up to the quota (audited browser.download_allowed,
//                                                then browser.download_allowance_used) and the agent is told to retry.
//
// Owner stream: an event `browser` {agentId, state: BrowserState} whenever the state changes (polled about every 2 s while an
// owner stream is open, spec 07.1).
// Members get nothing.

/** Who drives the browser now. */
export type BrowserHolder = "agent" | "owner";

export interface BrowserState {
  /** A page command in the last 60 s, the owner holding control, or a pending help request (spec 07.1). */
  readonly active: boolean;
  readonly holder: BrowserHolder;
  /** When control last changed hands. */
  readonly since: string;
  /** B4: the agent asked for help (request_browser_help) and is waiting; `helpReason` is its reason, untrusted text. */
  readonly helpPending: boolean;
  readonly helpReason?: string;
  /** The current page's host and title only (never the URL: a query string can hold a token). Untrusted text. */
  readonly host?: string;
  readonly title?: string;
  /** Increases each time the browser becomes active after being idle; the inline view attaches to one session. */
  readonly session: number;
}

export interface BrowserView extends BrowserState {
  readonly agentId: string;
  /** False while the sidecar is starting or stopped. */
  readonly running: boolean;
}

export interface BrowserReleaseBody { readonly note?: string }
export interface BrowserTypeBody { readonly text: string; readonly submit?: boolean }

export const BROWSER_LIMITS = {
  noteMax: 1000,
  typeMax: 10_000,
  helpReasonMax: 500,
  /** Screenshot fallback refresh. */
  screenshotEveryMs: 3_000,
  /** A session collapses to "browser session ended" after two quiet checks (never while the owner holds control). */
  quietChecks: 2,
} as const;

/** WebSocket close code when a newer live view of the same agent replaces this one. */
export const BROWSER_LIVE_REPLACED = 4001;

/** browser_busy: the sidecar is running but not answering; Restart and Take leave it alone (never replaced from there). */
export type BrowserRefusal = "browser_off" | "browser_down" | "browser_busy" | "not_holding" | "bad_body";

// B4, the agent's side (platform tool, not an HTTP route): request_browser_help {reason} marks help pending, notifies the owner
// in the conversation of the agent's current turn, and waits until the owner hands back (the note is the tool's result).
// D45: allowed in a tainted turn, but then the reason is dropped everywhere (message, sidecar, `helpReason`, audit): the owner
// sees only "<agent> needs help in its browser on <host>". One pending request per agent; at most 6 a day reach the owner, then
// the tool error `help_limit`. Audited `browser.help`, detail "tainted" for a tainted turn.

/**
 * The live view's RFB allow-lists (lead's ruling on #71, QA's list): the server's RfbClientFilter and the page's RfbInputGate
 * both import these, so the two never drift apart.
 *
 * Encodings the page may ask for in SetEncodings; every other number is dropped, including ones not seen yet. None of these
 * decoders draws through a data: URL (CSP img-src 'self'): Tight, TightPNG, JPEG and H.264 are out, and so is every JPEG
 * quality level. ZRLE stands in for Tight. Pseudo-encodings that would make noVNC send a message type not in RFB_CLIENT_TYPES
 * (fence, XVP, QEMU keys and LEDs, extended clipboard, extended mouse buttons) are out too.
 * - Raw 0, CopyRect 1, RRE 2, Hextile 5, Zlib 6, ZRLE 16;
 * - DesktopSize -223, LastRect -224, Cursor -239, DesktopName -307, ExtendedDesktopSize -308 (its SetDesktopSize, type 251, is
 *   never sent: the page never asks noVNC to resize the remote screen), ContinuousUpdates -313, compression level 0-9 (-256..-247).
 */
export const RFB_ALLOWED_ENCODINGS: readonly number[] = [0, 1, 2, 5, 6, 16, -223, -224, -239, -307, -308, -313,
  -256, -255, -254, -253, -252, -251, -250, -249, -248, -247];
/** Kept when a SetEncodings would otherwise be empty, so the view always has one encoding. */
export const RFB_FALLBACK_ENCODING = 0;
/**
 * RFB client message types the page may send: SetPixelFormat 0, SetEncodings 2, FramebufferUpdateRequest 3, KeyEvent 4,
 * PointerEvent 5 (the plain 6-byte form only), ClientCutText 6 (non-negative length), EnableContinuousUpdates 150. RFB messages
 * carry no length, so any other type cannot be skipped: the view ends.
 */
export const RFB_CLIENT_TYPES: readonly number[] = [0, 2, 3, 4, 5, 6, 150];
