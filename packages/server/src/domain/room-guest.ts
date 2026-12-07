// C4 release 1, guest side (the lead's flow, Dec 7): a room another Orcie shares with this one shows up as a read-only mirror and a
// Needs-you notice. Nothing runs until this Orcie's owner adds one of their own agents ("Add my agent" is the consent), and only an
// agent the owner added to that mirror can be woken by the host. Leave is always there and is final.
//
// Who sent a frame is the pairing it came on; the host's org label is the pairing record's name, never a name from a frame. A frame
// for a room this Orcie has no active mirror of is refused and audited, with the type and reason only (never the text or ids).
import { parseRoomFrame, ROOM_LIMITS, type RoomFrame, type RoomRouteRefusal, type MirrorInfo } from "@orcie/contract";
import { cleanPeerName, type PeerFrameContext, type PeerFrameHandler } from "../adapters/peer-link.js";
import type { MirrorStore } from "../adapters/sqlite-mirrors.js";

export interface RoomGuestDeps {
  store: MirrorStore;
  /** The pairing as this Orcie's own record has it. Only an active pairing's frames are acted on. */
  peer(id: string): { state: string; name: string } | undefined;
  /** This Orcie's own agent, if it is one that can work (not retired). */
  ownAgent(agentId: string): { name: string } | undefined;
  /** Makes the local, owner-only conversation that shows the room; returns its id. */
  createMirrorConversation(title: string): string;
  /** The Needs-you item: a platform `fyi` request "Shared room from <org>", pointing at the mirror. */
  notify(r: { conversationId: string; hostOrg: string; roomName: string }): void;
  /** Shows a host message in the mirror (stored tainted: it is another Orcie's text). */
  show(r: { conversationId: string; roomSeq: number; sender: { org: string; displayName: string; kind: "person" | "agent" }; text: string; parentSeq?: number }): void;
  /** Starts the guest turn for these of the owner's own agents (backend-dev-2's tool-less, tainted turn). */
  turn(r: { conversationId: string; peerId: string; roomId: string; agentIds: readonly string[]; text: string; hostOrg: string; roomSeq: number; parentSeq?: number }): void;
  /** A system line in the mirror ("<agent> was removed by <org>", "Removed by <org>", "Pairing cut"). */
  notice(conversationId: string, text: string): void;
  send(peerId: string, type: string, body: Record<string, unknown>): boolean;
  audit(kind: string, detail: string): void;
  now(): Date;
}

export type GuestResult = { ok: true } | { ok: false; status: 404 | 409; code: "not_found" | RoomRouteRefusal };

export interface RoomGuest {
  /** The frames a host sends. `room.leave` is shared with the host receiver: call `isMirror` first to pick the side. */
  readonly handlers: Readonly<Record<"room.invite" | "room.msg" | "room.leave", PeerFrameHandler>>;
  /** True when this (pairing, room) is a mirror here, so a `room.leave` for it is the host ending it, not a guest leaving ours. */
  isMirror(peerId: string, roomId: string): boolean;
  /** The view field for a conversation, or undefined when it is not a mirror. */
  view(conversationId: string): MirrorInfo | undefined;
  addAgent(conversationId: string, agentId: string): GuestResult;
  removeAgent(conversationId: string, agentId: string): GuestResult;
  leave(conversationId: string): GuestResult;
  /** A cut pairing ends every mirror of it, with no frame needed. */
  peerCut(peerId: string): void;
}

const NOT_FOUND: GuestResult = { ok: false, status: 404, code: "not_found" };
const refusal = (code: RoomRouteRefusal): GuestResult => ({ ok: false, status: 409, code });

export function createRoomGuest(d: RoomGuestDeps): RoomGuest {
  const refuse = (ctx: PeerFrameContext, type: string, reason: string) => d.audit("room.refused", `pairing ${ctx.peerId}: ${type} refused: ${reason}`);
  const take = <T extends RoomFrame["t"]>(ctx: PeerFrameContext, type: T): { frame: Extract<RoomFrame, { t: T }>; org: string } | undefined => {
    const p = d.peer(ctx.peerId);
    if (!p || p.state !== "active") { refuse(ctx, type, "pairing_not_active"); return undefined; }
    const frame = parseRoomFrame(ctx.frame);
    if (!frame || frame.t !== type) { refuse(ctx, type, "bad_frame"); return undefined; }
    return { frame: frame as Extract<RoomFrame, { t: T }>, org: p.name };
  };
  // Turns a host may start here, per pairing per minute: past it the message is still shown, but nobody is woken.
  const turns = new Map<string, number[]>();
  const turnOk = (peerId: string, n: number): boolean => {
    const t = d.now().getTime(), from = t - 60_000;
    const list = (turns.get(peerId) ?? []).filter((x) => x > from);
    if (list.length + n > ROOM_LIMITS.repliesPerMinute) { turns.set(peerId, list); return false; }
    for (let i = 0; i < n; i++) list.push(t);
    turns.set(peerId, list);
    return true;
  };
  const active = (conversationId: string) => {
    const m = d.store.byConversation(conversationId);
    return m && m.state === "active" ? m : undefined;
  };
  return {
    handlers: {
      "room.invite": (ctx) => {
        const got = take(ctx, "room.invite"); if (!got) return;
        const f = got.frame;
        // One mirror per room, ever: a share after Leave or a removal is refused (final), and so is a second share.
        if (d.store.byRoom(ctx.peerId, f.roomId)) return refuse(ctx, "room.invite", "exists");
        if (d.store.count(ctx.peerId) >= ROOM_LIMITS.roomsPerPeer) return refuse(ctx, "room.invite", "limit");
        const roomName = cleanPeerName(f.roomName);
        const conversationId = d.createMirrorConversation(roomName);
        const m = d.store.create({ conversationId, peerId: ctx.peerId, roomId: f.roomId, roomName, hostOrg: got.org, createdAt: d.now().toISOString() });
        if (!m) return refuse(ctx, "room.invite", "exists");
        d.audit("room.shared_with_us", `pairing ${ctx.peerId} shared a room; mirror ${conversationId}`);
        d.notify({ conversationId, hostOrg: got.org, roomName });
      },
      "room.msg": (ctx) => {
        const got = take(ctx, "room.msg"); if (!got) return;
        const f = got.frame;
        const m = d.store.byRoom(ctx.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(ctx, "room.msg", "no_mirror");
        // Every agent to wake must be one this Orcie's owner added to this mirror; otherwise nothing is shown and nobody runs.
        const added = new Set(d.store.agents(m.conversationId));
        if (f.wake.some((a) => !added.has(a))) return refuse(ctx, "room.msg", "not_added");
        d.show({ conversationId: m.conversationId, roomSeq: f.roomSeq, sender: f.sender, text: f.text, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
        if (f.wake.length === 0) return;
        if (!turnOk(ctx.peerId, f.wake.length)) return refuse(ctx, "room.msg", "rate");
        d.turn({ conversationId: m.conversationId, peerId: ctx.peerId, roomId: f.roomId, agentIds: [...new Set(f.wake)], text: f.text, hostOrg: m.hostOrg, roomSeq: f.roomSeq, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
      },
      "room.leave": (ctx) => {
        const got = take(ctx, "room.leave"); if (!got) return;
        const f = got.frame;
        const m = d.store.byRoom(ctx.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(ctx, "room.leave", "no_mirror");
        if (f.agentId === undefined) {
          d.store.end(m.conversationId, "removed");
          d.notice(m.conversationId, `Removed by ${m.hostOrg}`);
          return;
        }
        const name = d.ownAgent(f.agentId)?.name;
        if (!d.store.removeAgent(m.conversationId, f.agentId)) return refuse(ctx, "room.leave", "not_added");
        d.notice(m.conversationId, `${name ?? "An agent"} was removed by ${m.hostOrg}`);
      },
    },
    isMirror: (peerId, roomId) => d.store.byRoom(peerId, roomId) !== undefined,
    view(conversationId) {
      const m = d.store.byConversation(conversationId);
      if (!m) return undefined;
      const agents = d.store.agents(conversationId).map((agentId) => ({ agentId, name: d.ownAgent(agentId)?.name ?? agentId }));
      return { hostOrg: m.hostOrg, state: m.state, ...(m.ended ? { ended: m.ended } : {}), agents };
    },
    addAgent(conversationId, agentId) {
      const byId = d.store.byConversation(conversationId);
      if (!byId) return NOT_FOUND;
      if (byId.state !== "active") return refusal("mirror_ended");
      const agent = d.ownAgent(agentId);
      if (!agent) return NOT_FOUND;
      if (d.store.hasAgent(conversationId, agentId)) return refusal("already_added");
      if (d.store.agents(conversationId).length >= ROOM_LIMITS.remoteAgentsPerRoom) return refusal("limit");
      // Tell the host first: if it can't be told, nothing changes here either.
      if (!d.send(byId.peerId, "room.agents", { roomId: byId.roomId, add: [{ agentId, displayName: cleanPeerName(agent.name).slice(0, ROOM_LIMITS.labelMax) }] })) return refusal("peer_unreachable");
      d.store.addAgent(conversationId, agentId);
      d.audit("room.agent_added", `mirror ${conversationId}: agent ${agentId} added`);
      return { ok: true };
    },
    removeAgent(conversationId, agentId) {
      const m = active(conversationId);
      if (!m || !d.store.hasAgent(conversationId, agentId)) return NOT_FOUND;
      // Taken out here even if the host can't be told now: the host's frames for it are refused from this moment.
      d.store.removeAgent(conversationId, agentId);
      d.send(m.peerId, "room.agents", { roomId: m.roomId, remove: [agentId] });
      d.audit("room.agent_removed", `mirror ${conversationId}: agent ${agentId} removed`);
      return { ok: true };
    },
    leave(conversationId) {
      const m = active(conversationId);
      if (!m) return NOT_FOUND;
      // Leaving always works here, reachable host or not: the mirror ends now and every later frame for it is refused.
      d.store.end(conversationId, "left");
      d.send(m.peerId, "room.leave", { roomId: m.roomId });
      d.audit("room.left", `mirror ${conversationId}: left`);
      return { ok: true };
    },
    peerCut(peerId) {
      for (const m of d.store.ofPeer(peerId)) if (m.state === "active" && d.store.end(m.conversationId, "pairing_cut")) d.notice(m.conversationId, "Ended: pairing cut");
      turns.delete(peerId);
    },
  };
}
