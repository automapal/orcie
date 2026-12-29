// C4: the room frames on the peer link. One place registers every room frame type, because the link takes one handler per type and
// `room.leave` travels both ways: a leave for a room hosted here is a guest leaving (the receiver), a leave for a mirror here is the host
// removing an agent or this Orcie (the guest hook). Everything a frame says about who sent it is ignored: the pairing it arrived on is the
// sender and the org label is that pairing's own record.
import { labelKey, parseRoomFrame, ROOM_LIMITS, type RoomFileRef, type RoomFrame, type RoomPostResult, type RoomRosterEntry, type RoomSender } from "@orcie/contract";
import type { PeerFrameContext, PeerLink } from "../adapters/peer-link.js";
import { ORG_REF, type NetRoomStore } from "../adapters/sqlite-netrooms.js";
import { createRoomReceiver, type RoomReceiver, type RoomReceiverDeps } from "./room-receiver.js";
import type { RoomActivityStore } from "./room-activity.js";

/** What this instance does as the guest of a room another Orcie hosts. All of them get frames that passed the strict parse on an active pairing. */
export interface GuestHooks {
  /** The host shared a room: create the mirror and the notice. Nothing runs. */
  invited(r: { peerId: string; org: string; roomId: string; roomName: string; orgs: readonly string[] }): void | Promise<void>;
  /** A room message from the host (already refused if the room is not a mirror here or the sender claims this Orcie's own org). */
  msg(r: { peerId: string; org: string; roomId: string; roomSeq: number; sender: RoomSender; text: string; parentSeq?: number; wake: readonly string[]; hop?: number; files?: readonly RoomFileRef[] }): void | Promise<void>;
  /** The host removed one agent (agentId) or this whole Orcie from the room. */
  ended(r: { peerId: string; org: string; roomId: string; agentId?: string; ended?: true }): void | Promise<void>;
  /** D105: the host's answer to our owner's room.post (already refused if the room is not a mirror of this pairing). */
  postResult(r: { peerId: string; roomId: string; postId: string; result: RoomPostResult }): void;
  /** The host shared the room with one more Orcie (step 33): the full list of the other orgs in it, in the host's words. */
  orgs(r: { peerId: string; org: string; roomId: string; orgs: readonly string[] }): void | Promise<void>;
  /** #357: the host's roster of the room: its owner (kind "person") and its agents in the room (kind "agent"). */
  roster(r: { peerId: string; org: string; roomId: string; roster: readonly RoomRosterEntry[] }): void | Promise<void>;
  /** C3 #359: the host's own agents' live status in a mirror (refused if the mirror is not active or the agent is ours). */
  activity(r: { peerId: string; org: string; roomId: string; agentId: string; state: "working" | "browsing" | "idle"; tool?: string; displayName?: string }): void;
  /** byo-agents §9.6: the host owner accepted or refused our bring-your-own agent's ask (refused if the room is not a mirror of this pairing). */
  agentAnswer(r: { peerId: string; org: string; roomId: string; agentId: string; accept: boolean }): void;
}

export interface RoomLinkDeps {
  /** Tests only (ORCIE_TEST_ROOM_POST_DELAY_MS): hold each room.post_result this long before it is sent. */
  answerDelayMs?: number;
  peers: Pick<PeerLink, "register" | "sendFrame">;
  store: NetRoomStore;
  /** The pairing as this instance's own record has it. */
  peer: RoomReceiverDeps["peer"];
  audit: RoomReceiverDeps["audit"];
  /** C3 #359: the host receiver's store of the guest's agents' live states (shared with the host's room view). */
  activity?: RoomActivityStore;
  now: () => Date;
  /** This instance's own name as the others see it: a `room.msg` that claims it as the sender is refused. */
  selfOrg(): string;
  /** Whether `roomId` is a mirror of a room this pairing hosts. */
  isMirror(roomId: string, peerId: string): boolean;
  host: NonNullable<RoomReceiverDeps["hooks"]>;
  /** Design §3 step 4: the guest accepted a room hosted here and shared with it (its room.answer after it made its copy) [automapal-orcie-be-2]. */
  accepted?(r: { peerId: string; org: string; roomId: string }): void;
  guest: GuestHooks;
  /** #484: the file frames (host serving, guest fetching); absent while the feature is not wired. */
  files?: { get(peerId: string, f: { roomId: string; fileId: string }): Promise<void>; onFile(peerId: string, f: { roomId: string; fileId: string; result: "ok" | "not_found" | "too_large" | "rate"; size?: number; chunks?: number }): void; onChunk(peerId: string, f: { roomId: string; fileId: string; n: number; data: string }): void };
  /** Release 2 (2a): an application or an answer from an active pairing. Absent while the feature is not wired. */
  pending?: { peerCut?(peerId: string): void; dropInvite?(peerId: string, roomId: string): boolean; holdUpdate?(peerId: string, roomId: string, patch: { orgs?: readonly string[]; roster?: readonly unknown[] }): boolean; apply(peerId: string, roomId: string): void; answer(peerId: string, roomId: string, accept: boolean): void; invited?(peerId: string, inv: { org: string; roomId: string; roomName: string; orgs: readonly string[] }): "adopt" | "held" | "refused" };
}

export interface RoomLink {
  readonly receiver: RoomReceiver;
  sendOrgs(peerId: string, r: { roomId: string; orgs: readonly string[] }): boolean;
  /** #357: the host's roster of a room, so the guest lists and can @-mention the host owner and agents. */
  sendRoster(peerId: string, r: { roomId: string; roster: readonly RoomRosterEntry[] }): boolean;
  sendInvite(peerId: string, r: { roomId: string; roomName: string; orgs: readonly string[] }): boolean;
  sendAgents(peerId: string, roomId: string, r: { add?: readonly { agentId: string; displayName: string; external?: true }[]; remove?: readonly string[] }): boolean;
  sendLeave(peerId: string, roomId: string, agentId?: string): boolean;
  sendApply(peerId: string, roomId: string): boolean;
  sendAnswer(peerId: string, roomId: string, accept: boolean): boolean;
  sendReply(peerId: string, r: { roomId: string; agentId: string; text: string; inReplyTo: number; parentSeq?: number }): boolean;
  sendMsg(peerId: string, r: RoomMsg): boolean;
  /** A room.msg body made by `msgBody` (the resend queue's stored frame). */
  sendMsgBody(peerId: string, body: Record<string, unknown>): boolean;
  sendActivity(peerId: string, r: { roomId: string; agentId: string; state: "working" | "browsing" | "idle"; tool?: string; displayName?: string }): boolean;
  /** A pairing was cut: the host side forgets its memberships and shares; the guest side marks every mirror ended (the caller does that). */
  peerCut(peerId: string): void;
}

/** A label the strict parse accepts: NFC, no control, format or separator characters, at most 60 characters. Never empty. */
export const roomLabel = (raw: string, fallback = "Someone"): string => {
  const s = raw.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu, "").replace(/\s+/g, " ").trim().replace(/^\p{M}+/u, "").slice(0, 60).trim();
  return s || fallback;
};
/** Message text the strict parse accepts: control characters (but not newline or tab), line and paragraph separators, BOM, tag characters and bidi embeddings or overrides removed; at most 8000 characters. */
export const roomText = (raw: string): string => raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\ufeff\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu, "").slice(0, 8000);

export type RoomMsg = { roomId: string; roomSeq: number; sender: RoomSender; text: string; parentSeq?: number; wake: readonly string[]; hop?: number; files?: readonly RoomFileRef[] };
/** The room.msg frame body exactly as it is sent (cleaned labels and text), so the resend queue keeps the same frame [automapal-orcie-be-3]. */
export const msgBody = (r: RoomMsg): Record<string, unknown> => ({ roomId: r.roomId, roomSeq: r.roomSeq, sender: { org: roomLabel(r.sender.org, "Orcie"), displayName: roomLabel(r.sender.displayName), kind: r.sender.kind }, text: roomText(r.text) || "(empty)", wake: [...r.wake], ...(r.parentSeq !== undefined ? { parentSeq: r.parentSeq } : {}), ...(r.hop ? { hop: Math.min(r.hop, 255) } : {}), ...(r.files && r.files.length > 0 ? { files: r.files.slice(0, ROOM_LIMITS.filesPerMsg).map((x) => ({ fileId: x.fileId, name: roomLabel(x.name, "file").slice(0, 120), size: x.size, contentType: x.contentType })) } : {}) });

export function createRoomLink(d: RoomLinkDeps): RoomLink {
  const receiver = createRoomReceiver({ store: d.store, peer: d.peer, audit: d.audit, now: d.now, hooks: d.host, ...(d.activity ? { activity: d.activity } : {}),
    answer: (peerId, r) => {
      const send = () => { d.peers.sendFrame(peerId, "room.post_result", { roomId: r.roomId, postId: r.postId, result: r.result }); };
      if (d.answerDelayMs) setTimeout(send, d.answerDelayMs).unref(); else send();
    },
    agentAnswer: (peerId, r) => { d.peers.sendFrame(peerId, "room.answer", { roomId: r.roomId, accept: r.accept, agentId: r.agentId }); } });
  const refuse = (ctx: PeerFrameContext, type: string, reason: string) => d.audit("room.refused", `pairing ${ctx.peerId}: ${type} refused: ${reason}`);
  const take = <T extends RoomFrame["t"]>(ctx: PeerFrameContext, type: T): { frame: Extract<RoomFrame, { t: T }>; org: string } | undefined => {
    const p = d.peer(ctx.peerId);
    if (!p || p.state !== "active") { refuse(ctx, type, "pairing_not_active"); return undefined; }
    const frame = parseRoomFrame(ctx.frame);
    if (!frame || frame.t !== type) { refuse(ctx, type, "bad_frame"); return undefined; }
    return { frame: frame as Extract<RoomFrame, { t: T }>, org: p.name };
  };
  const send = (peerId: string, type: RoomFrame["t"], body: Record<string, unknown>) => d.peers.sendFrame(peerId, type, body);

  d.peers.register("room.reply", receiver.handlers["room.reply"]);
  d.peers.register("room.post", receiver.handlers["room.post"]);
  d.peers.register("room.post_result", (ctx) => {
    const got = take(ctx, "room.post_result"); if (!got) return;
    if (!d.isMirror(got.frame.roomId, ctx.peerId)) return refuse(ctx, "room.post_result", "not_a_mirror");
    d.guest.postResult({ peerId: ctx.peerId, roomId: got.frame.roomId, postId: got.frame.postId, result: got.frame.result });
  });
  d.peers.register("room.agents", receiver.handlers["room.agents"]);
  d.peers.register("room.ack", receiver.handlers["room.ack"]);
  d.peers.register("room.slow", receiver.handlers["room.slow"]);
  d.peers.register("room.leave", async (ctx) => {
    const got = take(ctx, "room.leave"); if (!got) return;
    if (d.isMirror(got.frame.roomId, ctx.peerId)) {
      await d.guest.ended({ peerId: ctx.peerId, org: got.org, roomId: got.frame.roomId, ...(got.frame.agentId !== undefined ? { agentId: got.frame.agentId } : {}), ...(got.frame.ended ? { ended: true as const } : {}) });
      return;
    }
    if (d.pending?.dropInvite?.(ctx.peerId, got.frame.roomId)) return;
    await receiver.handlers["room.leave"](ctx);
  });
  d.peers.register("room.invite", async (ctx) => {
    const got = take(ctx, "room.invite"); if (!got) return;
    const f = got.frame;
    // A room already known here (hosted or mirrored) is never created again from a frame.
    if (d.isMirror(f.roomId, ctx.peerId)) return refuse(ctx, "room.invite", "already_known");
    const inv = { peerId: ctx.peerId, org: got.org, roomId: f.roomId, roomName: f.roomName, orgs: f.orgs };
    // Design §3.1: an invite nobody asked for creates nothing until the owner accepts; one we applied for is the answer to that.
    if (!d.pending?.invited) return refuse(ctx, "room.invite", "not_offered");
    const verdict = d.pending.invited(ctx.peerId, inv);
    if (verdict === "adopt") {
      await d.guest.invited(inv);
      // §3 step 4: the approved application is accepted once the copy exists, so the host can post "<org> joined" [automapal-orcie-be-2].
      if (d.isMirror(f.roomId, ctx.peerId)) send(ctx.peerId, "room.answer", { roomId: f.roomId, accept: true });
    }
  });
  d.peers.register("room.apply", (ctx) => {
    const got = take(ctx, "room.apply"); if (!got) return;
    if (!d.pending) return refuse(ctx, "room.apply", "not_offered");
    d.pending.apply(ctx.peerId, got.frame.roomId);
  });
  d.peers.register("room.answer", (ctx) => {
    const got = take(ctx, "room.answer"); if (!got) return;
    // §3 step 4: the guest's answer to a share of a room hosted here (not the host's answer to our application) [automapal-orcie-be-2].
    const roomId = got.frame.roomId;
    // byo-agents §9.6: the host owner's answer to one of our bring-your-own agents asking to join a mirror [automapal-orcie-be-2].
    if (got.frame.agentId !== undefined) {
      if (!d.isMirror(roomId, ctx.peerId)) return refuse(ctx, "room.answer", "not_a_mirror");
      d.guest.agentAnswer({ peerId: ctx.peerId, org: got.org, roomId, agentId: got.frame.agentId, accept: got.frame.accept });
      return;
    }
    if (d.accepted && !d.isMirror(roomId, ctx.peerId) && d.store.sharedWith(roomId, d.now()).includes(ctx.peerId)) {
      if (got.frame.accept && !d.store.hasLeft(roomId, ctx.peerId, ORG_REF)) d.accepted({ peerId: ctx.peerId, org: got.org, roomId });
      return;
    }
    if (!d.pending) return refuse(ctx, "room.answer", "not_expected");
    d.pending.answer(ctx.peerId, got.frame.roomId, got.frame.accept);
  });
  d.peers.register("room.orgs", async (ctx) => {
    const got = take(ctx, "room.orgs"); if (!got) return;
    if (!d.isMirror(got.frame.roomId, ctx.peerId)) { if (d.pending?.holdUpdate?.(ctx.peerId, got.frame.roomId, { orgs: got.frame.orgs })) return; return refuse(ctx, "room.orgs", "not_a_mirror"); }
    await d.guest.orgs({ peerId: ctx.peerId, org: got.org, roomId: got.frame.roomId, orgs: got.frame.orgs });
  });
  d.peers.register("room.roster", async (ctx) => {
    const got = take(ctx, "room.roster"); if (!got) return;
    if (!d.isMirror(got.frame.roomId, ctx.peerId)) { if (d.pending?.holdUpdate?.(ctx.peerId, got.frame.roomId, { roster: got.frame.roster })) return; return refuse(ctx, "room.roster", "not_a_mirror"); }
    await d.guest.roster({ peerId: ctx.peerId, org: got.org, roomId: got.frame.roomId, roster: got.frame.roster });
  });
  d.peers.register("room.msg", async (ctx) => {
    const got = take(ctx, "room.msg"); if (!got) return;
    const f = got.frame;
    if (!d.isMirror(f.roomId, ctx.peerId)) return refuse(ctx, "room.msg", "not_a_mirror");
    // The host never echoes this Orcie's own posts back, and a sender claiming this Orcie's own org is a spoof (design test 15).
    if (labelKey(f.sender.org) === labelKey(d.selfOrg())) return refuse(ctx, "room.msg", "own_org");
    await d.guest.msg({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, roomSeq: f.roomSeq, sender: f.sender, text: f.text, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}), wake: f.wake, ...(f.hop !== undefined ? { hop: f.hop } : {}), ...(f.files ? { files: f.files } : {}) });
  });
  // #484: a guest asks the host for a file; the host answers and streams it. The reverse frames are accepted only for a mirror of this pairing.
  d.peers.register("room.file_get", async (ctx) => {
    const got = take(ctx, "room.file_get"); if (!got) return;
    if (d.isMirror(got.frame.roomId, ctx.peerId) || !d.files) return refuse(ctx, "room.file_get", "not_a_host_room");
    await d.files.get(ctx.peerId, { roomId: got.frame.roomId, fileId: got.frame.fileId });
  });
  d.peers.register("room.file", async (ctx) => {
    const got = take(ctx, "room.file"); if (!got) return;
    const f = got.frame;
    if (!d.isMirror(f.roomId, ctx.peerId) || !d.files) return refuse(ctx, "room.file", "not_a_mirror");
    d.files.onFile(ctx.peerId, { roomId: f.roomId, fileId: f.fileId, result: f.result, ...(f.size !== undefined ? { size: f.size } : {}), ...(f.chunks !== undefined ? { chunks: f.chunks } : {}) });
  });
  d.peers.register("room.file_chunk", async (ctx) => {
    const got = take(ctx, "room.file_chunk"); if (!got) return;
    const f = got.frame;
    if (!d.isMirror(f.roomId, ctx.peerId) || !d.files) return refuse(ctx, "room.file_chunk", "not_a_mirror");
    d.files.onChunk(ctx.peerId, { roomId: f.roomId, fileId: f.fileId, n: f.n, data: f.data });
  });
  // `room.activity` travels both ways like `room.leave`: for a mirror here it is the host's own agents (the guest hook), for a
  // room hosted here it is the guest's agents (the receiver).
  d.peers.register("room.activity", async (ctx) => {
    const got = take(ctx, "room.activity"); if (!got) return;
    const f = got.frame;
    if (d.isMirror(f.roomId, ctx.peerId)) {
      d.guest.activity({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentId: f.agentId, state: f.state, ...(f.tool !== undefined ? { tool: f.tool } : {}), ...(f.displayName !== undefined ? { displayName: f.displayName } : {}) });
      return;
    }
    await receiver.handlers["room.activity"](ctx);
  });

  return {
    receiver,
    sendOrgs: (peerId, r) => send(peerId, "room.orgs", { roomId: r.roomId, orgs: [...r.orgs] }),
    sendRoster: (peerId, r) => send(peerId, "room.roster", { roomId: r.roomId, roster: r.roster.map((e) => ({ org: roomLabel(e.org, "Orcie"), kind: e.kind, name: roomLabel(e.name, "Agent") })) }),
    sendInvite: (peerId, r) => send(peerId, "room.invite", { roomId: r.roomId, roomName: r.roomName, orgs: [...r.orgs] }),
    sendAgents: (peerId, roomId, r) => send(peerId, "room.agents", { roomId, ...(r.add ? { add: [...r.add] } : {}), ...(r.remove ? { remove: [...r.remove] } : {}) }),
    sendLeave: (peerId, roomId, agentId) => send(peerId, "room.leave", { roomId, ...(agentId !== undefined ? { agentId } : {}) }),
    sendApply: (peerId, roomId) => send(peerId, "room.apply", { roomId }),
    sendAnswer: (peerId, roomId, accept) => send(peerId, "room.answer", { roomId, accept }),
    sendReply: (peerId, r) => send(peerId, "room.reply", { ...r }),
    sendMsg: (peerId, r) => send(peerId, "room.msg", msgBody(r)),
    sendMsgBody: (peerId, body) => send(peerId, "room.msg", body),
    sendActivity: (peerId, r) => send(peerId, "room.activity", { roomId: r.roomId, agentId: r.agentId, state: r.state, ...(r.tool !== undefined ? { tool: r.tool } : {}), ...(r.displayName !== undefined ? { displayName: roomLabel(r.displayName) } : {}) }),
    peerCut: (peerId) => { receiver.peerCut(peerId); d.pending?.peerCut?.(peerId); },
  };
}
