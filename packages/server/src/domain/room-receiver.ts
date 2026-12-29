// C4 (docs/design/c4-rooms.md sections 2 and 7): what the host does with the frames a guest instance sends it. This file decides who may
// send which frame; it posts nothing itself (posting a reply into a room is the delivery part). Everything a frame says about who
// sent it is ignored: the pairing it arrived on is the sender, and the org label is that pairing's own record, never a name from a frame.
//
// Wired in server.ts where the peer link is built.
import { parseRoomFrame, ROOM_LIMITS, type RoomFrame, type RoomPostResult } from "@orcie/contract";
import type { PeerFrameContext, PeerFrameHandler } from "../adapters/peer-link.js";
import { ORG_REF, type NetRoomStore } from "../adapters/sqlite-netrooms.js";
import type { RoomActivityStore } from "./room-activity.js";

export interface RoomReceiverDeps {
  store: NetRoomStore;
  /** The pairing as the host's own record has it. Only an active pairing's frames are acted on. */
  peer(id: string): { state: string; name: string } | undefined;
  audit(kind: string, detail: string): void;
  now(): Date;
  /** D105: the host's answer to a `room.post` (room.post_result), sent on the pairing it came on. */
  answer?(peerId: string, r: { roomId: string; postId: string; result: RoomPostResult }): void;
  /** byo-agents §9.6: the owner's answer to a bring-your-own agent's ask, sent to the guest (room.answer with agentId), which adds it only on accept [automapal-orcie-be-2]. */
  agentAnswer?(peerId: string, r: { roomId: string; agentId: string; accept: boolean }): void;
  /** C3 #359: the other Orcie's agents' live status in this Orcie's shared rooms (in memory, 2-minute TTL). */
  activity?: RoomActivityStore;
  hooks?: {
    /** A reply from an agent that is in the room. `org` is the pairing's name. Delivery (posting) is the next part. */
    reply?(r: { peerId: string; org: string; roomId: string; agentRef: string; text: string; inReplyTo: number; parentSeq?: number }): void | Promise<void>;
    joined?(r: { peerId: string; org: string; roomId: string; agentRef: string; name: string }): void;
    left?(r: { peerId: string; org: string; roomId: string; agentRef: string; name: string }): void;
    /** The guest asks the host to slow down (its turn limit was reached). `org` is the pairing's name. */
    slow?(r: { peerId: string; org: string; roomId: string }): void;
    /** D128: this post id is already stored for this pairing; a resend of it is answered again but never counts against the rate. */
    seen?(r: { peerId: string; roomId: string; postId: string }): boolean;
    /** D105: the guest owner's own post. `org` is the pairing's name; the person is that org's, never a name from the frame. True: stored. */
    post?(r: { peerId: string; org: string; roomId: string; postId: string; text: string; parentSeq?: number; name?: string }): boolean | Promise<boolean>;
    /** C4 test 9: the guest has every room.msg of this room up to `upTo`; the host's resend queue drops them. */
    acked?(r: { peerId: string; roomId: string; upTo: number }): void;
    /** byo-agents §9.6: the guest asks to add a bring-your-own agent; it waits for this room's owner (externalAnswer) [automapal-orcie-be-2]. */
    externalAsk?(r: { peerId: string; org: string; roomId: string; agentRef: string; name: string }): void;
  };
}

export interface RoomReceiver {
  /** One handler per frame type a guest may send. */
  readonly handlers: Readonly<Record<"room.reply" | "room.post" | "room.leave" | "room.agents" | "room.ack" | "room.slow" | "room.activity", PeerFrameHandler>>;
  /** A pairing was cut: its memberships and pending invites go, and its reply count is forgotten. */
  peerCut(peerId: string): void;
  /** byo-agents §9.6: the bring-your-own agents of other Orcies waiting for the owner's accept in this room [automapal-orcie-be-2]. */
  externalPending(roomId: string): readonly ExternalAsk[];
  /** The owner's answer: accept adds it as a member (and runs `joined`), refuse drops the ask. False: no such ask or the add failed. */
  externalAnswer(roomId: string, peerId: string, agentRef: string, accept: boolean): { ok: true } | { ok: false; reason: string };
}

/** A bring-your-own agent the guest asked to add, held in memory until the host owner answers (a restart drops it; the guest asks again). */
export interface ExternalAsk { peerId: string; org: string; roomId: string; agentRef: string; name: string; at: string }
/** How the host shows a bring-your-own agent of another Orcie in the join request and the joined notice. */
export const externalLabel = (name: string): string => `${name} (external, bring-your-own)`;
const EXTERNAL_ASKS_MAX = 200;

export function createRoomReceiver(d: RoomReceiverDeps): RoomReceiver {
  // Reply times per peer within the last minute. In memory: a restart only gives a peer a fresh minute.
  const replies = new Map<string, number[]>();
  const refusedAt = new Map<string, number>();
  // byo-agents §9.6: bring-your-own agents waiting for the host owner's accept, keyed room, pairing, agent [automapal-orcie-be-2].
  const asks = new Map<string, ExternalAsk>();
  const askKey = (roomId: string, peerId: string, agentRef: string) => `${roomId}\n${peerId}\n${agentRef}`;
  const refuse = (ctx: PeerFrameContext, type: string, reason: string) => {
    // The type and the reason only: never the frame's text, ids or names.
    // #122: one audit row per pairing, frame type and reason a minute, so a flood of refused frames cannot grow the audit table.
    const key = `${ctx.peerId}\n${type}\n${reason}`, t = d.now().getTime();
    const last = refusedAt.get(key);
    if (last !== undefined && t - last < 60_000) return;
    if (refusedAt.size >= 4096) for (const [k, v] of refusedAt) if (t - v >= 60_000) refusedAt.delete(k);
    if (refusedAt.size >= 4096) return; // still full of fresh keys: stay silent rather than grow
    refusedAt.set(key, t);
    d.audit("room.refused", `pairing ${ctx.peerId}: ${type} refused: ${reason}`);
  };
  /** The parsed frame of the expected type from an active pairing, or undefined (refused and audited). */
  const take = <T extends RoomFrame["t"]>(ctx: PeerFrameContext, type: T): { frame: Extract<RoomFrame, { t: T }>; org: string } | undefined => {
    const p = d.peer(ctx.peerId);
    if (!p || p.state !== "active") { refuse(ctx, type, "pairing_not_active"); return undefined; }
    const frame = parseRoomFrame(ctx.frame);
    if (!frame || frame.t !== type) { refuse(ctx, type, "bad_frame"); return undefined; }
    return { frame: frame as Extract<RoomFrame, { t: T }>, org: p.name };
  };
  const rateOk = (peerId: string): boolean => {
    const t = d.now().getTime(), from = t - 60_000;
    const list = (replies.get(peerId) ?? []).filter((x) => x > from);
    if (list.length >= ROOM_LIMITS.repliesPerMinute) { replies.set(peerId, list); return false; }
    list.push(t); replies.set(peerId, list);
    return true;
  };
  // D105: the guest owner's posts per peer per minute, a bucket of their own so agent replies can't crowd out the person.
  const posts = new Map<string, number[]>();
  const postOk = (peerId: string): boolean => {
    const t = d.now().getTime(), from = t - 60_000;
    const list = (posts.get(peerId) ?? []).filter((x) => x > from);
    if (list.length >= ROOM_LIMITS.postsPerMinute) { posts.set(peerId, list); return false; }
    list.push(t); posts.set(peerId, list);
    return true;
  };
  // #122: resends of an already stored post id skip `posts`, but not without limit: a looser bucket of their own, and over it no answer is sent.
  const RESENDS_PER_MINUTE = 120;
  const resends = new Map<string, number[]>();
  const resendOk = (peerId: string): boolean => {
    const t = d.now().getTime(), from = t - 60_000;
    const list = (resends.get(peerId) ?? []).filter((x) => x > from);
    if (list.length >= RESENDS_PER_MINUTE) { resends.set(peerId, list); return false; }
    list.push(t); resends.set(peerId, list);
    return true;
  };
  // room.slow: one line per peer and room a minute, so a repeating guest can't fill the room or the audit.
  const slowAt = new Map<string, number>();
  const slowOk = (peerId: string, roomId: string): boolean => {
    const t = d.now().getTime(), k = `${peerId}\n${roomId}`, last = slowAt.get(k);
    if (last !== undefined && t - last < 60_000) return false;
    slowAt.set(k, t);
    return true;
  };
  // Agent changes per peer per hour: a flood of adds and removes cannot fill the room's notices.
  const changes = new Map<string, number[]>();
  const changeOk = (peerId: string, n: number): boolean => {
    const t = d.now().getTime(), from = t - 3_600_000;
    const list = (changes.get(peerId) ?? []).filter((x) => x > from);
    if (list.length + n > ROOM_LIMITS.agentChangesPerHour) { changes.set(peerId, list); return false; }
    for (let i = 0; i < n; i++) list.push(t);
    changes.set(peerId, list);
    return true;
  };
  const limits = { agentsPerRoom: ROOM_LIMITS.remoteAgentsPerRoom, roomsPerPeer: ROOM_LIMITS.roomsPerPeer };
  return {
    handlers: {
      "room.reply": async (ctx) => {
        const got = take(ctx, "room.reply"); if (!got) return;
        const f = got.frame;
        if (d.store.hasLeft(f.roomId, ctx.peerId, f.agentId) || d.store.hasLeft(f.roomId, ctx.peerId, ORG_REF)) return refuse(ctx, "room.reply", "left");
        if (!d.store.member(f.roomId, ctx.peerId, f.agentId)) return refuse(ctx, "room.reply", "not_in_room");
        if (!rateOk(ctx.peerId)) return refuse(ctx, "room.reply", "rate");
        await d.hooks?.reply?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: f.agentId, text: f.text, inReplyTo: f.inReplyTo, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
      },
      "room.post": async (ctx) => {
        const got = take(ctx, "room.post"); if (!got) return; // a bad frame or a pairing not active gets no answer: the guest times out
        const f = got.frame;
        // Every parsed post is answered (lead, D105 option a): the guest stores its line only when the host has stored it.
        const answer = (result: RoomPostResult) => d.answer?.(ctx.peerId, { roomId: f.roomId, postId: f.postId, result });
        // Only from an Orcie the room is shared with (the host's own act) that has not left it.
        if (d.store.hasLeft(f.roomId, ctx.peerId, ORG_REF)) { refuse(ctx, "room.post", "left"); return answer("not_shared"); }
        if (!d.store.invite(f.roomId, ctx.peerId, ORG_REF, d.now())) { refuse(ctx, "room.post", "not_shared"); return answer("not_shared"); }
        if (d.hooks?.seen?.({ peerId: ctx.peerId, roomId: f.roomId, postId: f.postId })) { if (!resendOk(ctx.peerId)) return void refuse(ctx, "room.post", "resend_rate"); } // over the resend bucket: no answer, the guest times out
        else if (!postOk(ctx.peerId)) { refuse(ctx, "room.post", "rate"); return answer("room_post_rate"); }
        const stored = await d.hooks?.post?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, postId: f.postId, text: f.text, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}), ...(f.name !== undefined ? { name: f.name } : {}) });
        answer(stored === true ? "accepted" : "not_shared");
      },
      "room.agents": (ctx) => {
        const got = take(ctx, "room.agents"); if (!got) return;
        const f = got.frame;
        // The room must be shared with this pairing (the host's own act), and the pairing must not have left it.
        if (d.store.hasLeft(f.roomId, ctx.peerId, ORG_REF)) return refuse(ctx, "room.agents", "left");
        if (!d.store.invite(f.roomId, ctx.peerId, ORG_REF, d.now())) return refuse(ctx, "room.agents", "not_shared");
        if (!changeOk(ctx.peerId, (f.add?.length ?? 0) + (f.remove?.length ?? 0))) return refuse(ctx, "room.agents", "rate");
        // These are the pairing's own agents only: every id is checked against what this pairing has in this room, never against the frame.
        for (const a of f.add ?? []) {
          // byo-agents §9.6: consent on both sides. A bring-your-own agent is held until this room's owner accepts it.
          if (a.external) {
            const k = askKey(f.roomId, ctx.peerId, a.agentId);
            if (d.store.member(f.roomId, ctx.peerId, a.agentId)) { refuse(ctx, "room.agents", "already_in_room"); continue; }
            if (!asks.has(k) && asks.size >= EXTERNAL_ASKS_MAX) { refuse(ctx, "room.agents", "too_many_asks"); continue; }
            asks.set(k, { peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: a.agentId, name: a.displayName, at: d.now().toISOString() });
            d.hooks?.externalAsk?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: a.agentId, name: a.displayName });
            continue;
          }
          const r = d.store.addMember({ roomId: f.roomId, peerId: ctx.peerId, agentRef: a.agentId, name: a.displayName, delivery: "all", joinedAt: d.now().toISOString() }, limits);
          if (!r.ok) { refuse(ctx, "room.agents", r.reason); continue; }
          d.hooks?.joined?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: a.agentId, name: a.displayName });
        }
        for (const id of f.remove ?? []) {
          if (asks.delete(askKey(f.roomId, ctx.peerId, id))) continue;
          const m = d.store.member(f.roomId, ctx.peerId, id);
          if (!m) { refuse(ctx, "room.agents", "not_in_room"); continue; }
          // The guest owner took out their own agent: not final, they may add it back (only the host's removal is final).
          d.store.drop(f.roomId, ctx.peerId, id);
          d.activity?.forget("host", ctx.peerId, f.roomId, id);
          d.hooks?.left?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: id, name: m.name });
        }
      },
      "room.leave": (ctx) => {
        const got = take(ctx, "room.leave"); if (!got) return;
        const f = got.frame;
        if (d.store.hasLeft(f.roomId, ctx.peerId, ORG_REF)) return refuse(ctx, "room.leave", "left");
        if (f.agentId === undefined) {
          // The whole Orcie leaves this room (only this room: its other rooms and the pairing stay).
          const mine = d.store.members(f.roomId).filter((m) => m.peerId === ctx.peerId);
          if (mine.length === 0 && !d.store.invite(f.roomId, ctx.peerId, ORG_REF, d.now())) return refuse(ctx, "room.leave", "not_in_room");
          for (const k of [...asks.keys()]) if (k.startsWith(askKey(f.roomId, ctx.peerId, ""))) asks.delete(k);
          d.store.leaveOrg(f.roomId, ctx.peerId, d.now());
          d.activity?.forget("host", ctx.peerId, f.roomId);
          for (const m of mine) d.hooks?.left?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: m.agentRef, name: m.name });
          return;
        }
        if (asks.delete(askKey(f.roomId, ctx.peerId, f.agentId))) return;
        if (d.store.hasLeft(f.roomId, ctx.peerId, f.agentId)) return refuse(ctx, "room.leave", "left");
        const one = d.store.member(f.roomId, ctx.peerId, f.agentId);
        if (!one) return refuse(ctx, "room.leave", "not_in_room");
        d.store.leave(f.roomId, ctx.peerId, f.agentId, d.now());
        d.activity?.forget("host", ctx.peerId, f.roomId, f.agentId);
        d.hooks?.left?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId, agentRef: f.agentId, name: one.name });
      },
      "room.activity": (ctx) => {
        const got = take(ctx, "room.activity"); if (!got) return;
        const f = got.frame;
        // A live status only for this Orcie's own agent that is in a room shared with it (design test 23).
        if (d.store.hasLeft(f.roomId, ctx.peerId, ORG_REF)) return refuse(ctx, "room.activity", "left");
        if (!d.store.invite(f.roomId, ctx.peerId, ORG_REF, d.now())) return refuse(ctx, "room.activity", "not_shared");
        const member = d.store.member(f.roomId, ctx.peerId, f.agentId);
        if (!member) return refuse(ctx, "room.activity", "not_in_room");
        if (!(d.activity?.rateOk(ctx.peerId) ?? true)) return refuse(ctx, "room.activity", "rate");
        // The name is this Orcie's own membership record, never the frame's `displayName`.
        d.activity?.set({ side: "host", peerId: ctx.peerId, roomId: f.roomId, agentId: f.agentId, name: member.name, state: f.state, ...(f.tool !== undefined ? { tool: f.tool } : {}) });
      },
      "room.slow": (ctx) => {
        const got = take(ctx, "room.slow"); if (!got) return;
        const f = got.frame;
        if (!d.store.members(f.roomId).some((m) => m.peerId === ctx.peerId)) return refuse(ctx, "room.slow", "not_in_room");
        if (!slowOk(ctx.peerId, f.roomId)) return refuse(ctx, "room.slow", "rate");
        d.hooks?.slow?.({ peerId: ctx.peerId, org: got.org, roomId: f.roomId });
      },
      "room.ack": (ctx) => {
        const got = take(ctx, "room.ack"); if (!got) return;
        const f = got.frame;
        // An ack names a room, not an agent: it counts for every agent of this peer in that room.
        const mine = d.store.members(f.roomId).filter((m) => m.peerId === ctx.peerId);
        // [automapal-orcie-be-3] C4 test 9: a guest the room is shared with acks too, before any of its agents is in it.
        if (mine.length === 0 && !d.store.invite(f.roomId, ctx.peerId, ORG_REF, d.now())) return refuse(ctx, "room.ack", "not_in_room");
        for (const m of mine) d.store.ack(f.roomId, ctx.peerId, m.agentRef, f.upTo);
        d.hooks?.acked?.({ peerId: ctx.peerId, roomId: f.roomId, upTo: f.upTo });
      },
    },
    externalPending: (roomId) => [...asks.values()].filter((a) => a.roomId === roomId),
    externalAnswer(roomId, peerId, agentRef, accept) {
      const k = askKey(roomId, peerId, agentRef), a = asks.get(k);
      if (!a) return { ok: false, reason: "not_found" };
      asks.delete(k);
      // The guest holds the agent out of its copy of the room until this answer, so it hears either way.
      const tell = (yes: boolean) => d.agentAnswer?.(peerId, { roomId, agentId: agentRef, accept: yes });
      if (!accept) { d.audit("room.external_refused", `pairing ${peerId}: ${agentRef} in ${roomId}`); tell(false); return { ok: true }; }
      const p = d.peer(peerId);
      // A cut pairing can't carry the answer. The guest drops its waiting ask in its own peerCut, which ends the mirror (§9.6).
      if (!p || p.state !== "active") return { ok: false, reason: "pairing_not_active" };
      if (d.store.hasLeft(roomId, peerId, ORG_REF) || !d.store.invite(roomId, peerId, ORG_REF, d.now())) { tell(false); return { ok: false, reason: "not_shared" }; }
      const r = d.store.addMember({ roomId, peerId, agentRef, name: a.name, delivery: "all", joinedAt: d.now().toISOString() }, limits);
      if (!r.ok) { tell(false); return { ok: false, reason: r.reason }; }
      tell(true);
      d.hooks?.joined?.({ peerId, org: p.name, roomId, agentRef, name: externalLabel(a.name) });
      return { ok: true };
    },
    peerCut(peerId) { for (const [k, a] of asks) if (a.peerId === peerId) asks.delete(k); d.store.removePeer(peerId); replies.delete(peerId); posts.delete(peerId); resends.delete(peerId); changes.delete(peerId); for (const k of slowAt.keys()) if (k.startsWith(`${peerId}\n`)) slowAt.delete(k); d.activity?.peerCut(peerId); },
  };
}
