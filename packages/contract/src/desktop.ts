// D127: an agent's Linux desktop (computer use). Design: docs/design/d127-agent-desktop.md. Author: automapal-backend-dev-2.
// A desktop sidecar per agent (Xvfb + Xfce) that the agent drives with screenshot, mouse and keyboard tools. Off by default per
// agent; the owner switches it on. It mirrors the browser's sidecar, egress, taint and live view (browser.ts), so the RFB
// allow-lists (RFB_ALLOWED_ENCODINGS, RFB_CLIENT_TYPES, RFB_FALLBACK_ENCODING) are shared, not copied.
//
// Owner routes (not in M1_ROUTES until the server side lands; owner only; writes need CSRF and a session that passed 2FA, and are audited). Members never see a desktop.
// 404 unknown agent, 409 `desktop_off`, 503 `desktop_down`.
//
// GET  /api/agents/:id/desktop                -> DesktopView.
// POST /api/agents/:id/desktop/take      {}   -> DesktopView. The owner holds control: the agent gets screenshots only. Audited desktop.take.
// POST /api/agents/:id/desktop/release {note?} -> DesktopView. `note` (plain text, at most DESKTOP_LIMITS.noteMax) reaches the
//                                                agent with the hand-back. Audited desktop.release (never the note's text).
// POST /api/agents/:id/desktop/type {text, submit?} -> {ok: true}. Types into the focused window; only while the owner holds
//                                                control (409 `not_holding`). For a phone, where the live view has no keyboard.
// POST /api/agents/:id/desktop/restart  {}    -> DesktopView. Restarts the session (the home folder stays). Audited desktop.restart.
// GET  /api/agents/:id/desktop/screenshot     -> image/png, `cache-control: no-store`; `?w=320|480|960` a JPEG that wide
//                                                (any other w is 400 `bad_width`). The fallback when the live view fails.
// GET  /api/agents/:id/desktop/live           -> WebSocket, subprotocol "binary": raw RFB, view-only unless the owner holds
//                                                control (the server drops client types 4, 5, 6 otherwise). One per agent per
//                                                session; a second closes the first with DESKTOP_LIVE_REPLACED.
// The switch is a field of the agent's settings, owner only: `desktop: boolean` (default false) on PATCH /api/agents/:id.
// Turning it on needs `web` on (the egress path) and is audited agent.desktop_on / agent.desktop_off; off stops the sidecar.
//
// Owner stream: an event `desktop` {agentId, state: DesktopState} on change. Members get nothing.

export type DesktopHolder = "agent" | "owner";

export interface DesktopState {
  readonly active: boolean;
  readonly holder: DesktopHolder;
  readonly since: string;
  /** The agent asked for help (request_desktop_help) and waits; `helpReason` is untrusted text. */
  readonly helpPending: boolean;
  readonly helpReason?: string;
  /** The focused window's title only. Untrusted text, cut to DESKTOP_LIMITS.titleMax. */
  readonly title?: string;
  readonly session: number;
}

export interface DesktopView extends DesktopState {
  readonly agentId: string;
  readonly running: boolean;
}

export interface DesktopReleaseBody { readonly note?: string }
export interface DesktopTypeBody { readonly text: string; readonly submit?: boolean }

export const DESKTOP_LIMITS = {
  noteMax: 1000,
  typeMax: 10_000,
  helpReasonMax: 500,
  titleMax: 200,
  /** One desktop_type call. */
  agentTypeMax: 2_000,
  /** One desktop_key call: a chord such as "ctrl+shift+t", or at most this many keys in a row. */
  keysMax: 8,
  /** desktop_scroll: wheel clicks per call, each way. */
  scrollMax: 30,
  /** desktop_wait: milliseconds. */
  waitMaxMs: 10_000,
  /** Input tool calls an agent may make per minute; the next is the tool error `desktop_rate`. */
  callsPerMinute: 120,
  helpPerDay: 6,
  screenshotEveryMs: 3_000,
  /** The screen the agent sees, fixed so coordinates are stable. */
  width: 1280,
  height: 800,
  /** The sidecar's limits (design, "Memory and CPU"). */
  memoryMb: 3072,
  shmMb: 1024,
  tmpMb: 512,
  pids: 512,
  /** The sidecar stops after this long with no tool call and no owner view; the home folder stays. */
  idleStopMinutes: 30,
  /** Disk for the home folder, in MB (needs the same quota as the browser's, D127 open question 2). */
  homeQuotaMb: 2048,
} as const;

/** The agent's tools, by name (never a prefix). Every one taints the rest of the turn. */
export const DESKTOP_SERVER = "mcp__desktop";
export const DESKTOP_TOOL_NAMES = ["desktop_screenshot", "desktop_click", "desktop_move", "desktop_drag", "desktop_type",
  "desktop_key", "desktop_scroll", "desktop_wait"] as const;
export type DesktopToolName = (typeof DESKTOP_TOOL_NAMES)[number];
/** Reads: allowed while the owner holds control. The rest are refused then (`not_holding` for the agent: owner_has_control). */
export const DESKTOP_READ_TOOLS: readonly DesktopToolName[] = ["desktop_screenshot", "desktop_wait"];
/** The platform tool, like request_browser_help: allowed in a tainted turn, but then the reason is dropped everywhere. */
export const DESKTOP_HELP_TOOL = "request_desktop_help";

/** Tool errors the agent sees. `vault_locked`: a vault_get came earlier in the turn (or the desktop was used before it). */
export type DesktopToolError = "desktop_off" | "desktop_down" | "owner_has_control" | "vault_locked" | "desktop_rate"
  | "bad_args" | "out_of_screen" | "help_limit";
/** Route refusals. */
export type DesktopRefusal = "desktop_off" | "desktop_down" | "desktop_busy" | "not_holding" | "bad_body" | "bad_width"
  | "needs_web";

export const DESKTOP_LIVE_REPLACED = 4001;

export type MouseButton = "left" | "middle" | "right";
export interface Point { readonly x: number; readonly y: number }

/** Arguments, checked by the service before the sidecar sees them. Every number is an integer; points lie inside the screen. */
export interface DesktopClickArgs extends Point { readonly button?: MouseButton; readonly count?: 1 | 2 | 3 }
export interface DesktopDragArgs { readonly from: Point; readonly to: Point }
export interface DesktopScrollArgs extends Point { readonly dx?: number; readonly dy?: number }

export const pointInScreen = (p: Point): boolean =>
  Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < DESKTOP_LIMITS.width && p.y < DESKTOP_LIMITS.height;

/** A key chord as xdotool names it: letters, digits, F1-F12 and the usual names, joined by "+"; at most DESKTOP_LIMITS.keysMax. */
const KEY = /^(?:[A-Za-z0-9]|F(?:[1-9]|1[0-2])|ctrl|alt|shift|super|Return|Escape|Tab|space|BackSpace|Delete|Home|End|Up|Down|Left|Right|Page_Up|Page_Down)$/;
export const validKeys = (keys: unknown): keys is string => {
  if (typeof keys !== "string" || keys.length === 0 || keys.length > 100) return false;
  const words = keys.split(" ");
  if (words.length > DESKTOP_LIMITS.keysMax) return false;
  return words.every((w) => { const parts = w.split("+"); return parts.length <= 5 && parts.every((p) => KEY.test(p)); });
};
