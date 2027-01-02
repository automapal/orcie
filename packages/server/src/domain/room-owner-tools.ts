// D3667 slice 6 (Q197) [automapal-orcie-be]: an agent's room-owner actions as tools (docs/design/d3667-workspace-permissions.md
// "What happens for agents"). An agent that created a room, or that a room owner promoted, adds and removes members, approves or
// rejects waiting invites and promotes or demotes room owners. Every check is the room-owner model's own (RoomOwnerActions,
// the Q193 domain): this file only parses the agent's arguments, names the agent as the actor and words the answer.
import type { AuditLog, Clock, ToolContext } from "../ports.js";

/** Who holds a room role: a person (by person id) or an agent (by agent id). */
export type RoomPrincipal = { readonly kind: "person" | "agent"; readonly id: string };
/** Why a room-owner action was refused, as the room-owner model words it. */
export type RoomOwnerCode = "not_room_owner" | "not_in_room" | "already_in_room" | "no_invite" | "last_owner" | "not_a_room";
export type RoomOwnerResult = { readonly ok: true } | { readonly ok: false; readonly code: RoomOwnerCode };
export type WaitingInvite = { readonly id: string; readonly invitee: RoomPrincipal; readonly invitedBy: RoomPrincipal };

/** The room-owner model the tools call (Q193). The actor is always the calling agent, set from the turn, never from an argument. */
export interface RoomOwnerActions {
  isRoomOwner(roomId: string, actor: RoomPrincipal): boolean;
  /** create_room: the creator becomes the room's first room owner (d3667 §7 D). */
  roomCreated(roomId: string, creator: RoomPrincipal): void;
  /** Everyone in the room with their room role; undefined when `roomId` is not a room. */
  members(roomId: string): ReadonlyArray<{ readonly who: RoomPrincipal; readonly owner: boolean }> | undefined;
  addMember(roomId: string, actor: RoomPrincipal, member: RoomPrincipal): RoomOwnerResult;
  removeMember(roomId: string, actor: RoomPrincipal, member: RoomPrincipal): RoomOwnerResult;
  setRoomOwner(roomId: string, actor: RoomPrincipal, member: RoomPrincipal, owner: boolean): RoomOwnerResult;
  waitingInvites(roomId: string, actor: RoomPrincipal): { readonly ok: true; readonly invites: readonly WaitingInvite[] } | { readonly ok: false; readonly code: RoomOwnerCode };
  decideInvite(roomId: string, actor: RoomPrincipal, inviteId: string, decision: "approve" | "reject"): RoomOwnerResult;
}

export type RoomOwnerToolName = "room_members" | "manage_room";
/** What agent-tools.ts calls, with the room already resolved among the agent's own rooms. */
export interface RoomOwnerTools { call(ctx: ToolContext, name: RoomOwnerToolName, roomId: string, args: Record<string, unknown>): string }

export const MANAGE_ROOM_ACTIONS = ["add", "remove", "promote", "demote", "approve", "reject"] as const;
export type ManageRoomAction = (typeof MANAGE_ROOM_ACTIONS)[number];

const REFUSED: Record<RoomOwnerCode, string> = {
  not_room_owner: "only a room owner of this room can do that",
  not_in_room: "they are not in this room",
  already_in_room: "they are already in this room",
  no_invite: "no waiting invite with that id in this room; room_members lists them",
  last_owner: "the room's first owner can't be removed or demoted",
  not_a_room: "that conversation is not a room",
};

export function createRoomOwnerTools(d: {
  owners: RoomOwnerActions;
  /** An agent (by name or id) or a person (by id) who may hold a room role; undefined when there is none. */
  resolve: (who: string) => RoomPrincipal | undefined;
  /** The display name of a principal, for the answer. */
  nameOf: (p: RoomPrincipal) => string;
  audit: AuditLog;
  clock: Clock;
  /** The room's members or invites changed: the sidebar and members panel refetch. */
  changed?: (roomId: string) => void;
}): RoomOwnerTools {
  const label = (p: RoomPrincipal) => `${d.nameOf(p)} (${p.kind} ${p.id})`;
  const refuse = (ctx: ToolContext, roomId: string, what: string, code: RoomOwnerCode): never => {
    d.audit.record({ kind: "room.owner_refused", agentId: ctx.agentId, conversationId: roomId, detail: `${what}: ${code}` }, d.clock.now());
    throw new Error(`${code}: ${REFUSED[code]}`);
  };
  return {
    call(ctx, name, roomId, args) {
      const me: RoomPrincipal = { kind: "agent", id: ctx.agentId };
      const members = d.owners.members(roomId);
      if (members === undefined) return refuse(ctx, roomId, name, "not_a_room");
      if (name === "room_members") {
        const lines = members.map((m) => `- ${label(m.who)}${m.owner ? ", room owner" : ""}`);
        const owner = d.owners.isRoomOwner(roomId, me);
        const out = [`${members.length} in this room${owner ? "; you are a room owner" : ""}:`, ...lines];
        if (owner) {
          const w = d.owners.waitingInvites(roomId, me);
          if (w.ok) out.push(w.invites.length === 0 ? "No invites are waiting." : `${w.invites.length} invites waiting for a room owner:`,
            ...w.invites.map((i) => `- invite ${i.id}: ${label(i.invitee)}, invited by ${label(i.invitedBy)}`));
        }
        return out.join("\n");
      }
      const action = args["action"];
      if (typeof action !== "string" || !(MANAGE_ROOM_ACTIONS as readonly string[]).includes(action)) throw new Error(`action must be one of ${MANAGE_ROOM_ACTIONS.join(", ")}`);
      const act = action as ManageRoomAction;
      if (act === "approve" || act === "reject") {
        if (args["who"] !== undefined) throw new Error(`${act} takes inviteId, not who`);
        const id = args["inviteId"];
        if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("inviteId must be the invite's id, from room_members");
        const r = d.owners.decideInvite(roomId, me, id, act);
        if (!r.ok) return refuse(ctx, roomId, `${act} ${id}`, r.code);
        d.audit.record({ kind: act === "approve" ? "room.invite_approved" : "room.invite_rejected", agentId: ctx.agentId, conversationId: roomId, detail: `invite ${id}` }, d.clock.now());
        d.changed?.(roomId);
        return `invite ${id} ${act === "approve" ? "approved: they are in the room" : "rejected"}`;
      }
      if (args["inviteId"] !== undefined) throw new Error(`${act} takes who, not inviteId`);
      const raw = args["who"];
      if (typeof raw !== "string" || raw.trim() === "" || raw.length > 80) throw new Error("who must be an agent's name or id, or a person's id, at most 80 characters");
      const who = d.resolve(raw.trim().replace(/^@/, ""));
      if (!who) throw new Error(`no agent or person "${raw.trim().slice(0, 40)}"`);
      const r = act === "add" ? d.owners.addMember(roomId, me, who)
        : act === "remove" ? d.owners.removeMember(roomId, me, who)
        : d.owners.setRoomOwner(roomId, me, who, act === "promote");
      if (!r.ok) return refuse(ctx, roomId, `${act} ${who.kind} ${who.id}`, r.code);
      d.audit.record({ kind: `room.member_${act === "add" ? "added" : act === "remove" ? "removed" : act === "promote" ? "promoted" : "demoted"}`, agentId: ctx.agentId, conversationId: roomId, detail: `${who.kind} ${who.id}` }, d.clock.now());
      d.changed?.(roomId);
      const done = act === "add" ? "added to the room" : act === "remove" ? "removed from the room" : act === "promote" ? "is now a room owner" : "is no longer a room owner";
      return `${label(who)} ${done}`;
    },
  };
}
