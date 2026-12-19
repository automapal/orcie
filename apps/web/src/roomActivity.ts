// C4 #359: the live status of the other Orcie's agents in a shared room, guest mirror side. The host's own agents in the
// room arrive as `MirrorInfo.hostActivity` (a snapshot with the lists) and as owner-only `room_activity` events (live);
// only a state and at most a tool label (letters, digits, `_`, `.`, `-`, at most 40 characters) ever travel, never
// arguments, message text or output. Everything here is display text only; the UI escapes it.
// The shape is spelled locally so this builds before the #359 contract (`MirrorInfo.hostActivity`) is on main.
import { isValidId } from "./contract";

type ActivityState = "working" | "browsing" | "idle";

/** One remote agent's state and optional tool label; no answer at all means idle. */
export interface RoomActivity {
  readonly state: ActivityState;
  /** The activity row's tool label only, while working or browsing. */
  readonly tool?: string;
}

/** A live event may also carry the agent's display name (the guest has no other way to name a host agent). */
export interface LiveRoomActivity extends RoomActivity {
  readonly name?: string;
}

/** The mirror fields read here; `MirrorInfo` on main gains `hostActivity` with the #359 contract. */
export interface MirrorHostActivityView {
  readonly state?: string;
  readonly hostActivity?: readonly unknown[];
}

export const IDLE_ACTIVITY: RoomActivity = { state: "idle" };

const STATES: readonly ActivityState[] = ["working", "browsing", "idle"];
/** The contract's tool-label alphabet (ROOM_LIMITS.activityToolMax). */
const TOOL_LABEL = /^[A-Za-z0-9_.-]{1,40}$/;

/** Whatever the server sent: only a known state, and a tool label only while working or browsing; anything else is idle. */
export function cleanActivity(state: unknown, tool: unknown): RoomActivity {
  if (typeof state !== "string" || !(STATES as readonly string[]).includes(state)) return IDLE_ACTIVITY;
  const s = state as ActivityState;
  if (s === "idle") return IDLE_ACTIVITY;
  return typeof tool === "string" && TOOL_LABEL.test(tool) ? { state: s, tool } : { state: s };
}

/**
 * A live `room_activity` event wins over the snapshot the lists carry (MirrorInfo.hostActivity); an idle event hides an
 * older snapshot that still says working, and no answer at all means idle.
 */
export function effectiveActivity(live: { readonly state?: unknown; readonly tool?: unknown } | undefined, snapshot: { readonly state?: unknown; readonly tool?: unknown } | undefined): RoomActivity {
  const a = live ?? snapshot;
  return a ? cleanActivity(a.state, a.tool) : IDLE_ACTIVITY;
}

export interface HostAgentActivity {
  /** The host agent's id on the host. */
  readonly agentId: string;
  /** The host agent's display name; absent from an older server (the UI falls back to a generic label). */
  readonly name?: string;
  readonly activity: RoomActivity;
}

const nameOf = (h: unknown): string | undefined => {
  const n = (h as { name?: unknown }).name;
  return typeof n === "string" && n.trim() !== "" && n.length <= 80 ? n : undefined;
};

/**
 * The host agents in a guest's mirror: the list's hostActivity snapshot (the host's own agents in the room, with their
 * last reported state) overlaid with live `room_activity` events. An ended mirror shows none.
 */
export function mirrorHostAgents(mirror: MirrorHostActivityView | undefined, live: Readonly<Record<string, LiveRoomActivity>> | undefined): readonly HostAgentActivity[] {
  if (!mirror || mirror.state === "ended") return [];
  const out: HostAgentActivity[] = [];
  const seen = new Set<string>();
  for (const entry of mirror.hostActivity ?? []) {
    if (!entry || typeof entry !== "object") continue;
    const h = entry as { readonly agentId?: unknown; readonly state?: unknown; readonly tool?: unknown; readonly name?: unknown };
    if (!isValidId(h.agentId) || seen.has(h.agentId)) continue;
    seen.add(h.agentId);
    const l = live?.[h.agentId];
    const name = nameOf(h) ?? (l ? nameOf(l) : undefined);
    out.push({ agentId: h.agentId, ...(name ? { name } : {}), activity: effectiveActivity(l, cleanActivity(h.state, h.tool)) });
  }
  // A live event for a host agent the list didn't carry yet (just added, or a list fetched before it was).
  for (const [agentId, a] of Object.entries(live ?? {})) {
    if (!isValidId(agentId) || seen.has(agentId)) continue;
    const activity = effectiveActivity(a, undefined);
    if (activity.state === "idle") continue;
    const name = nameOf(a);
    out.push({ agentId, ...(name ? { name } : {}), activity });
  }
  return out;
}
