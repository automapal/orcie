// C3 #359 (docs/design/c4-rooms.md section 2, "Live activity"): the live status of the other Orcie's agents in a shared room.
// Never their work: a state ("working", "browsing" or "idle") and at most the activity row's tool label. Nothing here is stored
// in the database or read by a turn; received states live in memory with a 2-minute TTL, so a missed idle falls back to idle.
import { ROOM_LIMITS, type RoomActivityState } from "@orcie/contract";

/** Which side of a share the remote agent is on: a guest's agent in a room we host, or the host's own agent in a mirror we hold. */
export type ActivitySide = "host" | "guest";
export interface RoomAgentPresence { readonly state: RoomActivityState; readonly tool?: string }
export interface RoomAgentActivityView extends RoomAgentPresence { readonly agentId: string; readonly name: string }
export interface RoomActivityChange {
  readonly side: ActivitySide;
  readonly peerId: string;
  readonly roomId: string;
  readonly agentId: string;
  /** The agent's display name (the host's own record on the host; the frame's `displayName` on the guest). */
  readonly name: string;
  readonly state: RoomActivityState;
  readonly tool?: string;
}

export interface RoomActivityDeps {
  now(): Date;
  /** A remote agent's displayed state changed (for the owner's pages; never for members or agents). */
  changed?(r: RoomActivityChange): void;
}

export interface RoomActivityStore {
  /** The stored, unexpired state of one remote agent; undefined when none was received or it expired (display: idle). */
  get(side: ActivitySide, peerId: string, roomId: string, agentId: string): RoomAgentPresence | undefined;
  /** Every remote agent of one (side, peer, room) seen so far; an expired one reads idle and carries no tool. */
  list(side: ActivitySide, peerId: string, roomId: string): readonly RoomAgentActivityView[];
  /** Record one parsed frame that passed the receiver's checks. Emits `changed` only when the displayed state differs. */
  set(r: { side: ActivitySide; peerId: string; roomId: string; agentId: string; name?: string; state: RoomActivityState; tool?: string }): void;
  /** A state that reached its TTL turns idle and emits `changed` (once), so pages that already show it working are told. */
  sweep(): void;
  /** One `room.activity` a minute allowance per peer (ROOM_LIMITS.activityPerMinute); false: over the cap. */
  rateOk(peerId: string): boolean;
  /** An agent left / was removed (or the whole room with that peer when no agentId is given): its state goes. */
  forget(side: ActivitySide, peerId: string, roomId: string, agentId?: string): void;
  /** A pairing was cut: every state from or about it goes, with its rate count. */
  peerCut(peerId: string): void;
}
/** At most this many remembered remote agents in one room: far more than any room holds, so a peer cannot grow the map. */
const AGENTS_MAX = 100;

const SANE_TOOL = new RegExp(`^[A-Za-z0-9_.-]{1,${ROOM_LIMITS.activityToolMax}}$`);
const cleanName = (name: unknown): string | undefined =>
  typeof name === "string" && name.trim() === name && name.length >= 1 && name.length <= ROOM_LIMITS.labelMax && name.normalize("NFC") === name && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) ? name : undefined;
const clean = (state: RoomActivityState, tool: string | undefined): RoomAgentPresence =>
  tool !== undefined && state !== "idle" && SANE_TOOL.test(tool) ? { state, tool } : { state };

export function createRoomActivity(d: RoomActivityDeps): RoomActivityStore {
  interface Entry { readonly side: ActivitySide; readonly peerId: string; readonly roomId: string; readonly agentId: string; name?: string; state: RoomActivityState; tool?: string; at: number }
  const entries = new Map<string, Entry>();
  const rates = new Map<string, number[]>();
  const key = (side: ActivitySide, peerId: string, roomId: string, agentId: string) => `${side}\u0000${peerId}\u0000${roomId}\u0000${agentId}`;
  const groupKey = (side: ActivitySide, peerId: string, roomId: string) => `${side}\u0000${peerId}\u0000${roomId}`;
  /** What the owner sees for one entry now: the stored state, or idle when it expired. */
  const effective = (e: Entry, t: number): RoomAgentPresence => (t - e.at >= ROOM_LIMITS.activityTtlMs ? { state: "idle" } : clean(e.state, e.tool));
  const nameOf = (e: Entry): string => e.name ?? e.agentId;
  const same = (a: RoomAgentPresence | undefined, b: RoomAgentPresence) => (a?.state ?? "idle") === b.state && a?.tool === b.tool;
  return {
    get(side, peerId, roomId, agentId) {
      const e = entries.get(key(side, peerId, roomId, agentId));
      if (!e) return undefined;
      const t = d.now().getTime();
      return t - e.at >= ROOM_LIMITS.activityTtlMs ? undefined : clean(e.state, e.tool);
    },
    list(side, peerId, roomId) {
      const t = d.now().getTime();
      const out: RoomAgentActivityView[] = [];
      for (const e of entries.values()) if (e.side === side && e.peerId === peerId && e.roomId === roomId) out.push({ agentId: e.agentId, name: nameOf(e), ...effective(e, t) });
      return out;
    },
    set(r) {
      const now = d.now().getTime();
      const k = key(r.side, r.peerId, r.roomId, r.agentId);
      const prevEntry = entries.get(k);
      const prev = prevEntry ? effective(prevEntry, now) : undefined;
      const prevName = prevEntry ? nameOf(prevEntry) : undefined;
      const next = clean(r.state, r.tool);
      const name = cleanName(r.name) ?? prevEntry?.name;
      if (!prevEntry) {
        // Cap one room's remembered agents: drop the oldest entry of that room.
        let n = 0;
        for (const e of entries.values()) if (e.side === r.side && e.peerId === r.peerId && e.roomId === r.roomId) n++;
        if (n >= AGENTS_MAX) {
          for (const [ek, e] of entries) if (e.side === r.side && e.peerId === r.peerId && e.roomId === r.roomId) { entries.delete(ek); break; }
        }
      }
      const entry: Entry = { side: r.side, peerId: r.peerId, roomId: r.roomId, agentId: r.agentId, ...(name !== undefined ? { name } : {}), state: next.state, ...(next.tool !== undefined ? { tool: next.tool } : {}), at: now };
      entries.set(k, entry);
      if (!same(prev, next) || prevName !== nameOf(entry)) d.changed?.({ side: r.side, peerId: r.peerId, roomId: r.roomId, agentId: r.agentId, name: nameOf(entry), ...next });
    },
    sweep() {
      const now = d.now().getTime();
      for (const e of entries.values()) {
        if (e.state === "idle" && e.tool === undefined) continue;
        if (now - e.at < ROOM_LIMITS.activityTtlMs) continue;
        e.state = "idle";
        delete e.tool;
        e.at = now;
        d.changed?.({ side: e.side, peerId: e.peerId, roomId: e.roomId, agentId: e.agentId, name: nameOf(e), state: "idle" });
      }
    },
    rateOk(peerId) {
      const t = d.now().getTime(), from = t - 60_000;
      const list = (rates.get(peerId) ?? []).filter((x) => x > from);
      if (list.length >= ROOM_LIMITS.activityPerMinute) { rates.set(peerId, list); return false; }
      list.push(t); rates.set(peerId, list);
      return true;
    },
    forget(side, peerId, roomId, agentId) {
      if (agentId !== undefined) { entries.delete(key(side, peerId, roomId, agentId)); return; }
      const g = groupKey(side, peerId, roomId);
      for (const [k, e] of entries) if (key(e.side, e.peerId, e.roomId, e.agentId).startsWith(g + "\u0000")) entries.delete(k);
    },
    peerCut(peerId) {
      for (const [k, e] of entries) if (e.peerId === peerId) entries.delete(k);
      rates.delete(peerId);
    },
  };
}

/**
 * This Orcie's own agents' states for the rooms it shares (as host) and the mirrors it holds (as guest). The server feeds it
 * the events it already publishes for the owner's live activity (typing on/off and tool-call start/end) and gives it the peers
 * and room ids to tell; a state is sent only when what the other side would display changes.
 */
export interface OwnActivityDeps {
  /** The peers and room ids this (conversation, agent) is published to right now; [] when it is in no shared room or mirror. */
  targets(conversationId: string, agentId: string): readonly { readonly peerId: string; readonly roomId: string }[];
  send(peerId: string, r: { readonly roomId: string; readonly agentId: string; readonly state: RoomActivityState; readonly tool?: string }): void;
}
export interface OwnActivity {
  /** A turn started (on) or ended. */
  typing(conversationId: string, agentId: string, on: boolean): void;
  /** A tool call started: `tool` is the activity row's label and `web` is whether it is a browser or web tool (`browsing`). */
  toolStarted(conversationId: string, agentId: string, itemId: string, tool: string, web: boolean): void;
  /** That tool call ended. */
  toolEnded(conversationId: string, agentId: string, itemId: string): void;
  /** #359: the agent's browser became active (a page command, the owner holding it or a help request) or went idle; while it is active every conversation the agent works in shows `browsing`. [automapal-orcie-be-2] */
  browser(agentId: string, active: boolean): void;
  /** The room, mirror or membership changed: forget what was sent, so the next state change tells the new targets. */
  forget(conversationId: string, agentId?: string): void;
  /** Tell every target again about each agent still working: the other side's state falls back to idle after its TTL, so a long tool call needs this heartbeat. */
  refresh(): void;
}

export function createOwnActivity(d: OwnActivityDeps): OwnActivity {
  interface S { working: boolean; open: Map<string, { tool: string; web: boolean }>; sent: Map<string, string> }
  const states = new Map<string, S>(); // conversation + agent
  const browsing = new Set<string>(); // agents whose browser is active now
  const sk = (conversationId: string, agentId: string) => `${conversationId}\u0000${agentId}`;
  const label = (tool: string): string | undefined => {
    const t = tool.slice(0, ROOM_LIMITS.activityToolMax);
    return /^[A-Za-z0-9_.-]+$/.test(t) ? t : undefined;
  };
  const of = (conversationId: string, agentId: string): S => {
    const k = sk(conversationId, agentId);
    let s = states.get(k);
    if (!s) { s = { working: false, open: new Map(), sent: new Map() }; states.set(k, s); }
    return s;
  };
  const current = (s: S, agentId: string): { state: RoomActivityState; tool?: string } => {
    if (!s.working) return { state: "idle" };
    const last = [...s.open.values()].at(-1);
    const web = last?.web === true || browsing.has(agentId);
    const tool = last ? label(last.tool) : undefined;
    return { state: web ? "browsing" : "working", ...(tool !== undefined ? { tool } : {}) };
  };
  const publish = (conversationId: string, agentId: string, s: S) => {
    const cur = current(s, agentId);
    const targets = d.targets(conversationId, agentId);
    const live = new Set<string>();
    for (const t of targets) {
      const key = `${t.peerId}\u0000${t.roomId}`;
      live.add(key);
      const shown = `${cur.state}\u0000${cur.tool ?? ""}`;
      const had = s.sent.get(key);
      if (had === shown) continue;
      // Never announce idle to a place that was never told anything: its display already defaults to idle.
      if (had === undefined && cur.state === "idle") continue;
      s.sent.set(key, shown);
      d.send(t.peerId, { roomId: t.roomId, agentId, state: cur.state, ...(cur.tool !== undefined ? { tool: cur.tool } : {}) });
    }
    for (const key of s.sent.keys()) if (!live.has(key)) s.sent.delete(key);
  };
  return {
    typing(conversationId, agentId, on) {
      const s = of(conversationId, agentId);
      s.working = on;
      if (!on) s.open.clear();
      publish(conversationId, agentId, s);
    },
    toolStarted(conversationId, agentId, itemId, tool, web) {
      const s = of(conversationId, agentId);
      s.working = true;
      s.open.delete(itemId);
      s.open.set(itemId, { tool, web });
      publish(conversationId, agentId, s);
    },
    toolEnded(conversationId, agentId, itemId) {
      const s = states.get(sk(conversationId, agentId));
      if (!s) return;
      s.open.delete(itemId);
      publish(conversationId, agentId, s);
    },
    browser(agentId, active) {
      if (browsing.has(agentId) === active) return;
      if (active) browsing.add(agentId); else browsing.delete(agentId);
      const suffix = "\u0000" + agentId;
      for (const [k, s] of states) if (k.endsWith(suffix)) publish(k.slice(0, -suffix.length), agentId, s);
    },
    refresh() {
      for (const [k, s] of states) {
        if (!s.working) continue;
        const [conversationId, agentId] = k.split("\u0000") as [string, string];
        s.sent.clear(); // the next publish treats every target as untold and sends the current state again
        publish(conversationId, agentId, s);
      }
    },
    forget(conversationId, agentId) {
      if (agentId !== undefined) { states.delete(sk(conversationId, agentId)); return; }
      const prefix = conversationId + "\u0000";
      for (const k of states.keys()) if (k.startsWith(prefix)) states.delete(k);
    },
  };
}
