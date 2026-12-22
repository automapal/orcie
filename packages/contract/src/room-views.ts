// C4 release 1 (D81, owner's "minimal C4 over today's pairing"): what the web sees of a network room, and the owner's routes that
// drive it. The frames themselves are room-frames.ts (orcie-backend-dev's); these routes only call the frame senders.
//
// Host (the Orcie whose room it is), owner only, 2FA + CSRF like every owner write:
//   POST   /api/conversations/:id/peers                        {peerId}  share the room with a paired Orcie: sends room.invite
//   DELETE /api/conversations/:id/peers/:peerId                          take that Orcie out of this room: room.leave (no agentId)
//   DELETE /api/conversations/:id/orcies/:peerId                         the same, final: the guest sees "Removed by" (c4-rooms §1, §8)
//   DELETE /api/conversations/:id/remote-members/:peerId/:agentId        take one of its agents out: room.leave {agentId}; final
// Guest (the Orcie it was shared with), owner only, 2FA + CSRF:
//   POST   /api/peers/rooms/apply                              {identifier, roomId}  C4 r2: ask the host of a room to let this Orcie in: room.apply
//        -> 200 {ok:true}, also for an unknown or not-offered room (design §3: no probing). 400 bad_identifier (before any fetch),
//        429 rate_limited (6th in a day per identifier), 429 pending_full (51st pending). Errors are {error, code}, the same value in both.
//   GET    /api/peers/rooms/pending                            -> {pending: RoomPendingItem[]}  expired left out; null fields are filled in 2b
//   POST   /api/peers/rooms/pending/:id/answer                 {accept:boolean} -> 200 {ok:true}; 404 pending_not_found; 409 room_exists | room_limit (accepting an invite makes no room; the item stays); 400 bad_body
//   POST   /api/conversations/:id/mirror/agents                {agentId} add one of the guest's own agents: room.agents {add}
//   DELETE /api/conversations/:id/mirror/agents/:agentId                 take it out again: room.agents {remove}
//   POST   /api/conversations/:id/mirror/leave                 {}        leave the room: room.leave (no agentId); final
//
// Refusals: 404 for anything a member or viewer asks, for a conversation that isn't a room (host) or a mirror (guest), for a peer
// that isn't an active pairing, and for an agent that isn't the caller's own (guest) or isn't in the room (host): the same 404 in
// every case, so nothing tells whether a room, peer or agent exists. 400 for a bad body. 409 with a RoomRouteRefusal code otherwise.
//
// A shared room arriving on the guest is also a Needs-you item: a platform `fyi` request (requests.ts) titled
// "Shared room from <host org>", with `conversationId` set to the mirror. There is no Approve step: adding an
// agent is the guest owner's consent, and Leave is always there.
//
// C4 #359: live status of the other Orcie's agents (`room.activity`). It is ephemeral display data only: held in memory for
// at most ROOM_LIMITS.activityTtlMs, never stored and never given to agents. The views below expose it; absent means idle.
import { parseOrcieIdentifier } from "./names.js";
import type { RoomActivityState, RoomRosterEntry } from "./room-frames.js";

/** C4 #359: one remote agent's live status in a shared room. */
export interface RoomAgentActivity {
  readonly agentId: string;
  /** The agent's display name, as its own Orcie sent it (host agents on a mirror; never an id the guest has to decode). */
  readonly name: string;
  readonly state: RoomActivityState;
  /** The activity row's tool label only, and only with "working" or "browsing". */
  readonly tool?: string;
}

/** Where a mirror stands. `ended` covers the host removing this Orcie, archiving or deleting the room, and the pairing being cut. */
export type MirrorState = "active" | "ended";
/** Why a mirror ended, for the line under its title. */
export type MirrorEnd = "left" | "removed" | "room_ended" | "pairing_cut";

/** On a ConversationView of kind "room" in the guest's own list, never on the host's: this room lives on another Orcie. */
export interface MirrorInfo {
  /** The host's org label, stamped from the pairing record, never from a frame. */
  readonly hostOrg: string;
  readonly state: MirrorState;
  /** Set when `state` is "ended". */
  readonly ended?: MirrorEnd;
  /** The guest's own agents in this room, by id and name. Only the guest's owner sees this (the mirror is owner-only). */
  readonly agents: readonly { readonly agentId: string; readonly name: string }[];
  /**
   * #357: the host's roster of the room (its owner as kind "person" and its agents as kind "agent"), from the last `room.roster`.
   * Absent until one arrives, and absent from an older host server that never sends one.
   */
  readonly roster?: readonly RoomRosterEntry[];
  /**
   * C4 #359: the host's own agents in this room, live status only. Empty when the mirror has ended; an entry whose state
   * expired falls back to idle (and carries no tool). Never persisted and never part of a turn's prompt.
   */
  readonly hostActivity?: readonly RoomAgentActivity[];
}

/** An invite of ours to an Orcie we are not paired with yet: waiting for the pairing, then it goes out (host owner's view only). */
export interface InvitePendingView {
  /** `<name>.user.orcie.automapal.com`. */
  readonly identifier: string;
  readonly name: string;
  /** ISO time the invite was made. It is dropped 7 days later, or when the name no longer belongs to that Orcie. */
  readonly since: string;
}

/** On the host owner's view of a room it has shared. Members and viewers never get it (they see remote agents only as message senders). */
export interface SharedWithView {
  readonly peerId: string;
  /** From the pairing record. */
  readonly org: string;
}

/** A remote agent in the host's room, owner's view only. `agentId` is the guest's own id for it, used only in the remove route. */
export interface RemoteMemberView {
  readonly peerId: string;
  readonly agentId: string;
  /** Cleaned like any display name (spec 04 section 5). */
  readonly name: string;
  readonly org: string;
  /** C4 #359: live state reported by the agent's own Orcie; idle when no fresh frame arrived (or absent: an older server). */
  readonly state?: RoomActivityState;
  /** The activity-row tool label while working or browsing; never arguments, message text or output. */
  readonly tool?: string;
}

export interface SharePeerBody { readonly peerId: string }
export interface MirrorAddAgentBody { readonly agentId: string }
export type MirrorLeaveBody = Record<string, never>;

/** 409 codes. Everything that would reveal existence is a 404 instead (see the header). */
export type RoomRouteRefusal =
  /** POST …/peers for an Orcie already in the room. */
  | "already_shared"
  /** Over ROOM_LIMITS: Orcies per room, rooms per peer, or remote agents per room. */
  | "limit"
  /** The room is archived; nothing new is shared from it. */
  | "archived"
  /** A mirror that has ended takes no more adds. */
  | "mirror_ended"
  /** The agent is already in that mirror. */
  | "already_added"
  /** The host removed this agent from that room, which is final; the guest's own remove is not. */
  | "agent_removed"
  /** The other Orcie can't be reached right now; nothing was changed on either side. */
  | "peer_unreachable"
  /** D105, the guest owner's post: the host didn't answer (unreachable, or no answer in time); nothing was stored here. */
  | "host_unreachable"
  /** D105: the host refused the post: over its 20 a minute for this Orcie. Nothing was stored here. */
  | "room_post_rate"
  /** D105: the host refused the post: the room is no longer shared with this Orcie. Nothing was stored here. */
  | "not_shared"
  /** C4 r2, POST …/orcies: no active pairing holds that identifier (pair first). */
  | "not_paired"
  /** C4 r2, POST …/orcies: the name now belongs to a different Orcie than the pairing's pinned key; nothing was sent. */
  | "name_changed"
  /** C4 r2, POST …/orcies: the name statement could not be checked right now; nothing was sent, the pairing is unchanged. */
  | "name_unchecked"
  /** D119: the agent is set to "Don't add to shared rooms" (or, for POST …/peers, one of the room's agents is); see AgentNotShareable. */
  | "agent_not_shareable"
  /** #229: the agent is a connected agent (or, for POST …/peers, one of the room's agents is): its service never gets another Orcie's messages. */
  | "connected_not_shareable";

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const exactly = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k) => k in v);

/** Strict body checks: exactly these keys, ids in the contract's id alphabet. Anything else is a 400. */
export function parseSharePeerBody(v: unknown): SharePeerBody | undefined {
  return isObj(v) && exactly(v, ["peerId"]) && typeof v["peerId"] === "string" && ID.test(v["peerId"]) ? { peerId: v["peerId"] } : undefined;
}
/** C4 r2: `POST /api/conversations/:id/orcies`, the host invites a paired Orcie by identifier. `name` is the identifier's label, already checked. */
export interface InviteByIdentifierBody { identifier: string; name: string }
export function parseInviteByIdentifierBody(v: unknown): InviteByIdentifierBody | undefined {
  if (!isObj(v) || !exactly(v, ["identifier"])) return undefined;
  const name = parseOrcieIdentifier(v["identifier"]);
  return name === undefined ? undefined : { identifier: v["identifier"] as string, name };
}
/** C4 r2: `POST /api/peers/rooms/apply`. `name` is the identifier's label, already checked (400 `bad_identifier` otherwise, before any fetch). */
export interface ApplyBody { identifier: string; name: string; roomId: string }
export function parseApplyBody(v: unknown): ApplyBody | undefined {
  if (!isObj(v) || !exactly(v, ["identifier", "roomId"])) return undefined;
  const name = parseOrcieIdentifier(v["identifier"]);
  return name === undefined || typeof v["roomId"] !== "string" || !ID.test(v["roomId"]) ? undefined : { identifier: v["identifier"] as string, name, roomId: v["roomId"] };
}
export function parseMirrorAddAgentBody(v: unknown): MirrorAddAgentBody | undefined {
  return isObj(v) && exactly(v, ["agentId"]) && typeof v["agentId"] === "string" && ID.test(v["agentId"]) ? { agentId: v["agentId"] } : undefined;
}
export function parseMirrorLeaveBody(v: unknown): MirrorLeaveBody | undefined {
  return isObj(v) && Object.keys(v).length === 0 ? {} : undefined;
}

/** C4 r2: the refusal codes of POST /api/peers/rooms/apply and of the answer route. */
export const ROOM_PENDING_ERRORS = ["bad_identifier", "rate_limited", "pending_full", "pending_not_found", "bad_body", "room_exists", "room_limit"] as const;
export type RoomPendingError = (typeof ROOM_PENDING_ERRORS)[number];
/** C4 r2: one open application or invite, oldest first. title, org and fingerprint are null until slice 2b fills them. */
export interface RoomPendingItem {
  id: number;
  kind: "invite" | "apply";
  identifier: string;
  roomId: string;
  title: string | null;
  org: string | null;
  fingerprint: string | null;
  /** Invites: the orgs the host listed for the room (c4-rooms §3 consent text). Absent for applications and when none were sent. */
  orgs?: string[];
  /** Whether a pairing with the sender's identifier already exists; false means accepting also pairs ("This also pairs your Orcie with <org>"). */
  paired?: boolean;
  createdAt: string;
  expiresAt: string;
}
export interface RoomPendingList { pending: RoomPendingItem[] }
/** C4 r2: `POST /api/peers/rooms/pending/:id/answer`. */
export interface RoomAnswerBody { accept: boolean }
export function parseRoomAnswerBody(v: unknown): RoomAnswerBody | undefined {
  return isObj(v) && exactly(v, ["accept"]) && typeof v["accept"] === "boolean" ? { accept: v["accept"] } : undefined;
}
