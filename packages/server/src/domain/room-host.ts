// C4 release 1, host side (the lead's flow, Dec 7): the owner shares one of their rooms with a paired Orcie, and can take that Orcie,
// or any one of its agents, out again. The other Orcie adds its own agents (room-receiver.ts checks those frames). A removal is final.
// The routes in server.ts call these after their owner, 2FA and CSRF checks; every refusal that could tell whether a room, pairing or
// agent exists is the same 404.
import { ROOM_LIMITS, type RemoteMemberView, type RoomRouteRefusal, type SharedWithView } from "@orcie/contract";
import { ORG_REF, type NetRoomStore } from "../adapters/sqlite-netrooms.js";
import type { RoomActivityStore } from "./room-activity.js";

/** Long enough that a share the other owner has answered never lapses (the 7-day TTL is for one nobody answered). */
const ACCEPTED_MS = 100 * 365 * 24 * 60 * 60_000;

export interface RoomHostDeps {
  store: NetRoomStore;
  /** The room as the owner sees it, if it is a room of this Orcie (not a DM, agent chat or mirror). */
  room(conversationId: string): { name: string; archived: boolean } | undefined;
  peer(id: string): { state: string; name: string } | undefined;
  send(peerId: string, type: string, body: Record<string, unknown>): boolean;
  audit(kind: string, detail: string): void;
  /** The room changed (a peer or agent was removed); the owner's pages refetch. */
  changed?(conversationId: string): void;
  /** The room was shared with the pairing (the invite is out): an open application of that Orcie for it is answered by this. */
  shared?(conversationId: string, peerId: string): void;
  now(): Date;
  /** C3 #359: received live states of the remote agents (in memory; expired or absent reads idle). */
  activity?: RoomActivityStore;
}

export type HostResult = { ok: true } | { ok: false; status: 404 | 409; code: "not_found" | RoomRouteRefusal };
const NOT_FOUND: HostResult = { ok: false, status: 404, code: "not_found" };
const refusal = (code: RoomRouteRefusal): HostResult => ({ ok: false, status: 409, code });

export interface RoomHost {
  share(conversationId: string, peerId: string): HostResult;
  removePeer(conversationId: string, peerId: string): HostResult;
  removeAgent(conversationId: string, peerId: string, agentId: string): HostResult;
  /** The host archived the room: every Orcie it is shared with is told the room ended (final there), with an audit entry. */
  endRoom(conversationId: string): void;
  /** The other Orcie accepted (its room.answer) or added its first agent: its share no longer lapses. Wire to the receiver's `joined` hook.
   *  True only the first time (the share was still the unanswered 7-day invite), so "<org> joined" is posted once [automapal-orcie-be-2]. */
  accepted(conversationId: string, peerId: string): boolean;
  /** The owner's view fields; never put them in a member's or viewer's view. */
  view(conversationId: string): { sharedWith: SharedWithView[]; remoteMembers: RemoteMemberView[] };
}

export function createRoomHost(d: RoomHostDeps): RoomHost {
  const activePeer = (id: string) => { const p = d.peer(id); return p && p.state === "active" ? p : undefined; };
  return {
    share(conversationId, peerId) {
      const room = d.room(conversationId);
      const p = activePeer(peerId);
      if (!room || !p) return NOT_FOUND;
      if (room.archived) return refusal("archived");
      const now = d.now();
      if (d.store.hasLeft(conversationId, peerId, ORG_REF)) return refusal("already_shared");
      if (d.store.sharedWith(conversationId, now).includes(peerId)) return refusal("already_shared");
      if (d.store.sharedWith(conversationId, now).length >= ROOM_LIMITS.orgsMax) return refusal("limit");
      const orgs = d.store.sharedWith(conversationId, now).map((id) => d.peer(id)?.name).filter((n): n is string => !!n).slice(0, ROOM_LIMITS.orgsMax);
      // Tell the other Orcie first: if it can't be told, nothing is recorded.
      if (!d.send(peerId, "room.invite", { roomId: conversationId, roomName: room.name.slice(0, ROOM_LIMITS.nameMax), orgs })) return refusal("peer_unreachable");
      d.store.addInvite({ roomId: conversationId, peerId, agentRef: ORG_REF, delivery: "all", createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + ROOM_LIMITS.inviteTtlMs).toISOString() });
      d.audit("room.shared", `room ${conversationId} shared with pairing ${peerId}`);
      // Step 33: every Orcie already in the room is told, before the new one's first line, that one more org can read it all.
      const existing = d.store.sharedWith(conversationId, now).filter((id) => id !== peerId);
      if (existing.length) {
        const all = d.store.sharedWith(conversationId, now);
        for (const id of existing) {
          const others = all.filter((o) => o !== id).map((o) => d.peer(o)?.name).filter((n): n is string => !!n).slice(0, ROOM_LIMITS.orgsMax);
          d.send(id, "room.orgs", { roomId: conversationId, orgs: others });
        }
      }
      d.shared?.(conversationId, peerId);
      return { ok: true };
    },
    removePeer(conversationId, peerId) {
      if (!d.room(conversationId)) return NOT_FOUND;
      const now = d.now();
      const shared = d.store.sharedWith(conversationId, now).includes(peerId) || d.store.members(conversationId).some((m) => m.peerId === peerId);
      if (!shared) return NOT_FOUND;
      // Final here at once, whether or not the other Orcie hears it now: every later frame of it for this room is refused.
      d.store.leaveOrg(conversationId, peerId, now);
      d.activity?.forget("host", peerId, conversationId);
      d.send(peerId, "room.leave", { roomId: conversationId });
      d.audit("room.peer_removed", `room ${conversationId}: pairing ${peerId} removed`);
      d.changed?.(conversationId);
      return { ok: true };
    },
    removeAgent(conversationId, peerId, agentId) {
      if (!d.room(conversationId) || !d.store.member(conversationId, peerId, agentId)) return NOT_FOUND;
      d.store.leave(conversationId, peerId, agentId, d.now());
      d.activity?.forget("host", peerId, conversationId, agentId);
      d.send(peerId, "room.leave", { roomId: conversationId, agentId });
      d.audit("room.agent_removed", `room ${conversationId}: an agent of pairing ${peerId} removed`);
      d.changed?.(conversationId);
      return { ok: true };
    },
    endRoom(conversationId) {
      if (!d.room(conversationId)) return;
      const now = d.now();
      const peers = new Set([...d.store.sharedWith(conversationId, now), ...d.store.members(conversationId).map((m) => m.peerId)]);
      for (const peerId of peers) {
        d.store.leaveOrg(conversationId, peerId, now);
        d.activity?.forget("host", peerId, conversationId);
        d.send(peerId, "room.leave", { roomId: conversationId, ended: true });
        d.audit("room.ended", `room ${conversationId}: ended for pairing ${peerId} (archived)`);
      }
      d.changed?.(conversationId);
    },
    accepted(conversationId, peerId) {
      const now = d.now();
      const inv = d.store.invite(conversationId, peerId, ORG_REF, now);
      if (!inv) return false;
      const first = Date.parse(inv.expiresAt) <= now.getTime() + ROOM_LIMITS.inviteTtlMs;
      d.store.addInvite({ roomId: conversationId, peerId, agentRef: ORG_REF, delivery: "all", createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + ACCEPTED_MS).toISOString() });
      return first;
    },
    view(conversationId) {
      const now = d.now();
      const org = (id: string) => d.peer(id)?.name ?? "Unnamed instance";
      return {
        sharedWith: d.store.sharedWith(conversationId, now).map((peerId) => ({ peerId, org: org(peerId) })),
        remoteMembers: d.store.members(conversationId).map((m) => {
          const p = d.activity?.get("host", m.peerId, conversationId, m.agentRef);
          return { peerId: m.peerId, agentId: m.agentRef, name: m.name, org: org(m.peerId), state: p?.state ?? "idle" as const, ...(p?.tool !== undefined ? { tool: p.tool } : {}) };
        }),
      };
    },
  };
}
