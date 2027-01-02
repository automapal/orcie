// C4 release 1, guest side (the lead's flow, Dec 7): a room another Orcie shares with this one shows up as a read-only mirror and a
// Needs-you notice. Nothing runs until this Orcie's owner adds one of their own agents ("Add my agent" is the consent), and only an
// agent the owner added to that mirror can be woken by the host. Leave is always there and is final.
//
// Who sent a frame is the pairing it came on; the host's org label is the pairing record's name, never a name from a frame. A frame
// for a room this Orcie has no active mirror of is refused and audited, with the type and reason only (never the text or ids).
import type { NoticeReasonOf } from "../ports.js";
import { EXTERNAL_LIMITS, ROOM_LIMITS, DELIVERY_LIMITS, nextDelivery, acceptedEffect, type DeliveryEvent, type DeliveryState, type RoomRouteRefusal, type MirrorInfo, type RoomPostResult, type RoomRosterEntry, type RoomFileRef } from "@orcie/contract";
import { cleanPeerName } from "../adapters/peer-link.js";
import { roomLabel, type GuestHooks } from "./room-link.js";
import type { MirrorStore } from "../adapters/sqlite-mirrors.js";
import type { RoomActivityStore } from "./room-activity.js";

export interface RoomGuestDeps {
  store: MirrorStore;
  /** The pairing as this Orcie's own record has it. Only an active pairing's frames are acted on. */
  peer(id: string): { state: string; name: string } | undefined;
  /** This Orcie's own agent, if it is one that can work (not retired). */
  ownAgent(agentId: string): { name: string; external?: boolean } | undefined;
  /** Makes the local, owner-only conversation that shows the room; returns its id. */
  createMirrorConversation(title: string): string;
  /** The Needs-you item: a platform `fyi` request "Shared room from <org>", pointing at the mirror. */
  notify(r: { conversationId: string; hostOrg: string; roomName: string }): void;
  /** Shows a host message in the mirror (stored tainted: it is another Orcie's text). */
  show(r: { conversationId: string; peerId: string; roomSeq: number; sender: { org: string; displayName: string; kind: "person" | "agent" }; text: string; parentSeq?: number; roomId?: string; files?: readonly RoomFileRef[] }): void;
  /** Starts the guest turn for these of the owner's own agents (the gated, tainted turn). Left out until it ships: then nothing runs. */
  turn?(r: { conversationId: string; peerId: string; roomId: string; agentIds: readonly string[]; text: string; hostOrg: string; roomSeq: number; parentSeq?: number }): void;
  /** Step 33: the Needs-you notice that the host shared the room with one more org (Leave is on the mirror). */
  notifyOrgAdded(r: { conversationId: string; roomId: string; roomName: string; hostOrg: string; newOrg: string }): void;
  /** This Orcie's own org name, never listed as "added". */
  selfOrg(): string;
  /** A system line in the mirror ("<agent> was removed by <org>", "Removed by <org>", "Pairing cut"). */
  /** #183: `reason` is which sentence `text` is, with its words. */
  notice(conversationId: string, text: string, reason: NoticeReasonOf): void;
  /** The mirror changed (it ended: left, or the pairing was cut); the owner's pages refetch. */
  changed?(conversationId: string): void;
  /** byo-agents §9.6: the owner's local execute grants for this mirror (one agent, or all of them) end with the agent's place in it [automapal-orcie-be-2]. */
  dropGrants?(conversationId: string, agentId?: string): void;
  send(peerId: string, type: string, body: Record<string, unknown>): boolean;
  audit(kind: string, detail: string): void;
  now(): Date;
  /** D105: a new id for one room.post (the id alphabet). */
  newPostId?(): string;
  /** D128: how long the owner's post stays pending before it is failed (host_unreachable); default DELIVERY_LIMITS.windowMs. */
  postTimeoutMs?: number | (() => number);
  /** D128: when the same room.post is sent again while pending (ms after the first send); default DELIVERY_LIMITS.resendAfterMs. */
  resendAfterMs?: readonly number[];
  /** D128: the stored state of the owner's posts. `get` is "deleted" when the line is gone (the owner deleted it). */
  delivery?: { get(conversationId: string, seq: number): DeliveryState | "deleted"; set(conversationId: string, seq: number, st: DeliveryState): void };
  /** C3 #359: the host's own agents' live status in our mirrors (in memory, 2-minute TTL). */
  activity?: RoomActivityStore;
}

export type GuestResult = { ok: true } | { ok: false; status: 404 | 409; code: "not_found" | RoomRouteRefusal };

export interface RoomGuest {
  /** Whether a share of `roomId` from the pairing would be refused now (a mirror exists, or the pairing is at its room limit). */
  blocked(peerId: string, roomId: string): "room_exists" | "room_limit" | undefined;
  /** room-link.ts's guest hooks: they only get frames that passed the strict parse on an active pairing, with the org from it. */
  readonly hooks: GuestHooks;
  /** For room-link.ts: this (room, pairing) is a mirror here, active or ended, so its frames are the guest's to judge. */
  isMirror(roomId: string, peerId: string): boolean;
  /** The view field for a conversation, or undefined when it is not a mirror. */
  view(conversationId: string): MirrorInfo | undefined;
  addAgent(conversationId: string, agentId: string): GuestResult;
  removeAgent(conversationId: string, agentId: string): GuestResult;
  leave(conversationId: string): GuestResult;
  /** A cut pairing ends every mirror of it, with no frame needed. */
  peerCut(peerId: string): void;
  /**
   * C4 guest turns: one of our agents posted in a mirror. If the host woke it there, the text goes back as a room.reply answering the
   * host message that woke it last. False (nothing sent) for anything else: not a mirror, an ended one, an agent not added or never
   * woken there, or the host can't be reached.
   */
  agentPosted(conversationId: string, agentId: string, text: string): boolean;
  /**
   * The router's turn in a mirror starts and ends. A host wake allows the answers of the turns that start after it, until one of them
   * ends; a wake that arrived during that turn stays for the next one (QA on dea83fdb: no stale wake lets a later turn answer).
   */
  turnStarted(conversationId: string, agentId: string): void;
  turnEnded(conversationId: string, agentId: string): void;
  /** Every agent the owner added to this mirror while it is active ([] otherwise): the agents a guest turn can run for. */
  activeAgents(conversationId: string): readonly string[];
  /**
   * D105 (lead: option a): this Orcie's owner posts in a mirror. The host is sent room.post and answers with room.post_result; only
   * when it stored the post (accepted) is the owner's line stored here (`storeLine`) and are the owner's own added agents woken, as
   * the host's message wakes them (the same guest turn); their answers go back as room.reply. Refused, unreachable or no answer in
   * time: nothing is stored here and nobody wakes.
   */
  post(conversationId: string, text: string, storeLine: () => number | undefined, postId?: string, name?: string): GuestResult;
  /** D128: sends a stored post again (Retry, or the restart sweep): the same post id, back to pending first when it had failed. */
  resend(r: { conversationId: string; seq: number; text: string; postId: string; name?: string; since?: number }): GuestResult;
}

const NOT_FOUND: GuestResult = { ok: false, status: 404, code: "not_found" };
const refusal = (code: RoomRouteRefusal): GuestResult => ({ ok: false, status: 409, code });

export function createRoomGuest(d: RoomGuestDeps): RoomGuest {
  const orgAudited = new Set<string>(); // one sender_org audit per peer and room
  const refuse = (peerId: string, type: string, reason: string) => d.audit("room.refused", `pairing ${peerId}: ${type} refused: ${reason}`);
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
  // The host is told once a minute per room that it is going too fast (room.slow); a notice only.
  const slowAt = new Map<string, number>();
  const askSlow = (peerId: string, roomId: string): void => {
    const k = `${peerId}/${roomId}`, t = d.now().getTime();
    if (t - (slowAt.get(k) ?? -Infinity) < 60_000) return;
    slowAt.set(k, t);
    d.send(peerId, "room.slow", { roomId });
  };
  // D105: the owner's posts waiting for the host's answer, by post id.
  const pending = new Map<string, { peerId: string; roomId: string; done: (r: RoomPostResult | "timeout") => void }>();
  // The latest host room message seen in each mirror: an answer to the owner's own post says it follows that one (room.reply needs one).
  const lastSeq = new Map<string, number>();
  // The host message that last woke each agent in each mirror (conversation, agent -> its roomSeq), so a reply says what it answers.
  const wokenBy = new Map<string, { roomSeq: number; parentSeq?: number; gen: number }>();
  const startedAt = new Map<string, number>(); // the wake generation each running turn started under
  let gen = 0;
  // byo-agents §9.6 loop guard, for a bring-your-own agent only: the turns each pair (our agent, their agent) started in a mirror in the
  // last c4PairWindowMs, and the pairs that were sent their one room.slow. A person's post in the mirror clears both.
  const pairTurns = new Map<string, number[]>();
  const pairSlowed = new Set<string>();
  const pkey = (conversationId: string, agentId: string, s: { org: string; displayName: string }) => `${conversationId}\u0000${agentId}\u0000${s.org}\n${s.displayName}`;
  const pairReset = (conversationId: string) => { for (const m of [pairTurns, pairSlowed]) for (const k of m.keys()) if (k.startsWith(`${conversationId}\u0000`)) m.delete(k); };
  const wkey = (conversationId: string, agentId: string) => `${conversationId}\u0000${agentId}`;
  // byo-agents §9.6: a bring-your-own agent the owner added is only asked for until the host's owner accepts it (room.answer with its
  // agentId); till then it is not a member, so nothing wakes it. In memory: a restart drops the ask on both sides, and the owner adds again.
  const awaiting = new Set<string>();
  const dropAwaiting = (conversationId: string) => { for (const k of awaiting) if (k.startsWith(`${conversationId}\u0000`)) awaiting.delete(k); };
  const active = (conversationId: string) => {
    const m = d.store.byConversation(conversationId);
    return m && m.state === "active" ? m : undefined;
  };
  // D128: the owner's posts that are pending or may still be answered late, by post id. An entry goes when the post is delivered, its
  // line deleted, the mirror ends, or an hour after it failed.
  interface Out { conversationId: string; seq: number; peerId: string; roomId: string; text: string; name?: string; postId: string; timers: ReturnType<typeof setTimeout>[]; sentAt: number }
  const outs = new Map<string, Out>();
  const outOf = (r: { conversationId: string; seq: number; postId: string }): Out => outs.get(r.postId) ?? { conversationId: r.conversationId, seq: r.seq, peerId: "", roomId: "", text: "", postId: r.postId, timers: [], sentAt: 0 };
  const clearTimers = (o: Out) => { for (const t of o.timers.splice(0)) clearTimeout(t); };
  const sendPost = (o: Out): boolean => d.send(o.peerId, "room.post", { roomId: o.roomId, postId: o.postId, text: o.text, ...(o.name ? { name: o.name } : {}) });
  /** One event for a post: the state machine decides, the stored state follows, and a delivery wakes the owner's agents once. */
  const onPostEvent = (o: Out, ev: DeliveryEvent): void => {
    const cur = d.delivery?.get(o.conversationId, o.seq);
    if (cur === undefined) return;
    if (cur === "deleted") {
      if (ev.kind === "answer" && ev.result === "accepted") d.audit("mirror.late_accept_after_delete", `mirror ${o.conversationId}: the host stored a post the owner had deleted here; it stays gone and nobody was woken`);
      clearTimers(o); outs.delete(o.postId);
      return;
    }
    const effect = ev.kind === "answer" && ev.result === "accepted" ? acceptedEffect(cur) : "none";
    const next = nextDelivery(cur, ev);
    if (next.delivery !== cur.delivery || next.failure !== cur.failure) d.delivery?.set(o.conversationId, o.seq, next);
    if (next.delivery === "delivered") { clearTimers(o); outs.delete(o.postId); }
    else if (next.delivery === "failed") {
      clearTimers(o);
      if (ev.kind === "window") o.timers.push(setTimeout(() => outs.delete(o.postId), 3_600_000)); // a late answer still counts for an hour
      if (ev.kind === "answer" || ev.kind === "mirror_ended") outs.delete(o.postId);
    }
    d.audit(next.delivery === "delivered" ? "room.post_sent" : "room.post_refused", `mirror ${o.conversationId}: the owner's post ${next.delivery === "delivered" ? "was stored by the host" : next.delivery === "failed" ? `failed: ${next.failure}` : "is pending"}`);
    if (effect === "deliver_and_wake") {
      const m = active(o.conversationId);
      const agents = d.store.agents(o.conversationId);
      if (m && agents.length > 0 && d.turn && turnOk(m.peerId, agents.length)) {
        const roomSeq = lastSeq.get(o.conversationId) ?? 1;
        for (const a of agents) wokenBy.set(wkey(o.conversationId, a), { roomSeq, gen: ++gen });
        // The woken turn carries the post in its own text: it may sit below the agents' read cursor (a late delivery keeps its seq).
        d.turn({ conversationId: o.conversationId, peerId: m.peerId, roomId: m.roomId, agentIds: agents, text: o.text, hostOrg: m.hostOrg, roomSeq });
      }
    }
  };
  const start = (r: { conversationId: string; seq: number; text: string; postId: string; name?: string; since?: number }): GuestResult => {
    const m = active(r.conversationId);
    if (!m) return refusal("mirror_ended");
    const prev = outs.get(r.postId); if (prev) clearTimers(prev);
    const o: Out = { conversationId: r.conversationId, seq: r.seq, peerId: m.peerId, roomId: m.roomId, text: r.text, postId: r.postId, timers: [], sentAt: d.now().getTime(), ...(r.name ? { name: r.name } : {}) };
    outs.set(r.postId, o);
    sendPost(o); // a failed send is not an error: the resends below try again until the window ends
    const windowMs = (typeof d.postTimeoutMs === "function" ? d.postTimeoutMs() : d.postTimeoutMs) ?? DELIVERY_LIMITS.windowMs;
    const left = Math.max(0, windowMs - (r.since !== undefined ? d.now().getTime() - r.since : 0));
    for (const after of d.resendAfterMs ?? DELIVERY_LIMITS.resendAfterMs) if (after < left) o.timers.push(setTimeout(() => { if (outs.get(o.postId) === o) sendPost(o); }, after));
    o.timers.push(setTimeout(() => { if (outs.get(o.postId) === o) onPostEvent(o, { kind: "window" }); }, left));
    return { ok: true };
  };
  const endPosts = (conversationId: string): void => { for (const o of [...outs.values()]) if (o.conversationId === conversationId) onPostEvent(o, { kind: "mirror_ended" }); };
  return {
    /** Whether a share of `roomId` from the pairing would be refused now. */
    blocked(peerId: string, roomId: string): "room_exists" | "room_limit" | undefined {
      if (d.store.byRoom(peerId, roomId)) return "room_exists";
      return d.store.count(peerId) >= ROOM_LIMITS.roomsPerPeer ? "room_limit" : undefined;
    },
    hooks: {
      invited(f) {
        // One mirror per room, ever: a share after Leave or a removal is refused (final), and so is a second share.
        if (d.store.byRoom(f.peerId, f.roomId)) return refuse(f.peerId, "room.invite", "exists");
        if (d.store.count(f.peerId) >= ROOM_LIMITS.roomsPerPeer) return refuse(f.peerId, "room.invite", "limit");
        const roomName = cleanPeerName(f.roomName);
        const conversationId = d.createMirrorConversation(roomName);
        const m = d.store.create({ conversationId, peerId: f.peerId, roomId: f.roomId, roomName, hostOrg: f.org, createdAt: d.now().toISOString() });
        if (!m) return refuse(f.peerId, "room.invite", "exists");
        d.store.setOrgs(conversationId, f.orgs);
        d.audit("room.shared_with_us", `pairing ${f.peerId} shared a room; mirror ${conversationId}`);
        d.notify({ conversationId, hostOrg: f.org, roomName });
      },
      msg(f) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        // [automapal-orcie-be-3] An ended mirror is final, so its frames are acked (or the host resends them on every reconnect until
        // they expire). No mirror row yet is left unacked: the room.invite may still be on its way (the join race), and the host's
        // replay then delivers it. Mirror rows are never deleted, so "ended" is the only gone state.
        if (!m) return refuse(f.peerId, "room.msg", "no_mirror");
        if (m.state !== "active") { d.send(f.peerId, "room.ack", { roomId: f.roomId, upTo: f.roomSeq }); return refuse(f.peerId, "room.msg", "no_mirror"); }
        // C4 §4 / design test 9 [automapal-orcie-be-3]: the host resends what it has no ack for, in order, so a roomSeq at or below the
        // highest one taken here is a duplicate: dropped, and acked again so the host's queue clears.
        const ack = () => { d.store.setLastSeq(m.conversationId, f.roomSeq); d.send(f.peerId, "room.ack", { roomId: f.roomId, upTo: f.roomSeq }); };
        const taken = d.store.lastSeq(m.conversationId);
        if (f.roomSeq <= taken) { d.send(f.peerId, "room.ack", { roomId: f.roomId, upTo: taken }); return; } // not audited: every reconnect resends some
        // Every agent to wake must be one this Orcie's owner added to this mirror; otherwise nothing is shown and nobody runs.
        const added = new Set(d.store.agents(m.conversationId));
        // A refused frame is acked too: sending it again would be refused the same way.
        if (f.wake.some((a) => !added.has(a))) { ack(); return refuse(f.peerId, "room.msg", "not_added"); }
        lastSeq.set(m.conversationId, Math.max(lastSeq.get(m.conversationId) ?? 0, f.roomSeq));
        // D81 release 2: a sender org is shown only if it is the host's own or one the host listed for this room; any other is blanked.
        const so = cleanPeerName(f.sender.org).toLowerCase();
        const listed = so === "" || so === m.hostOrg.toLowerCase() || d.store.orgs(m.conversationId).some((o) => cleanPeerName(o).toLowerCase() === so);
        if (!listed && so !== "" && !orgAudited.has(`${f.peerId}|${f.roomId}`)) { orgAudited.add(`${f.peerId}|${f.roomId}`); d.audit("room.sender_org", `pairing ${f.peerId}: room.msg sender org not listed for room ${f.roomId}; shown without an org`); }
        d.show({ conversationId: m.conversationId, peerId: f.peerId, roomSeq: f.roomSeq, sender: listed ? f.sender : { ...f.sender, org: "" }, text: f.text, roomId: f.roomId, ...(f.files ? { files: f.files } : {}), ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
        ack();
        if (f.sender.kind === "person") pairReset(m.conversationId);
        if (f.wake.length === 0 || !d.turn) return;
        // byo-agents §9.6: a bring-your-own agent is not woken by a message at hop c4HopMax or more, nor past c4PairTurns turns per
        // pair in c4PairWindowMs (then the host is sent one room.slow until a person posts). Other agents keep the C4 rules only.
        const hop = f.hop ?? 0, t = d.now().getTime();
        const wake = [...new Set(f.wake)].filter((a) => {
          if (!d.ownAgent(a)?.external) return true;
          if (hop >= EXTERNAL_LIMITS.c4HopMax) { refuse(f.peerId, "room.msg", "hop_limit"); return false; }
          if (f.sender.kind !== "agent") return true;
          const k = pkey(m.conversationId, a, f.sender);
          const list = (pairTurns.get(k) ?? []).filter((x) => x > t - EXTERNAL_LIMITS.c4PairWindowMs);
          if (list.length >= EXTERNAL_LIMITS.c4PairTurns) {
            pairTurns.set(k, list);
            if (!pairSlowed.has(k)) { pairSlowed.add(k); d.send(f.peerId, "room.slow", { roomId: f.roomId }); }
            refuse(f.peerId, "room.msg", "pair_rate");
            return false;
          }
          list.push(t); pairTurns.set(k, list);
          return true;
        });
        if (wake.length === 0) return;
        if (!turnOk(f.peerId, wake.length)) { askSlow(f.peerId, f.roomId); return refuse(f.peerId, "room.msg", "rate"); }
        for (const a of wake) {
          const k = wkey(m.conversationId, a), g = ++gen;
          wokenBy.set(k, { roomSeq: f.roomSeq, gen: g, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
          // A bring-your-own agent's turn runs on its owner's machine, not in the router, so its answer is allowed from the wake on.
          if (d.ownAgent(a)?.external) startedAt.set(k, g);
        }
        d.turn({ conversationId: m.conversationId, peerId: f.peerId, roomId: f.roomId, agentIds: wake, text: f.text, hostOrg: m.hostOrg, roomSeq: f.roomSeq, ...(f.parentSeq !== undefined ? { parentSeq: f.parentSeq } : {}) });
      },
      orgs(f) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(f.peerId, "room.orgs", "no_mirror");
        const known = new Set(d.store.orgs(m.conversationId).map((o) => o.toLowerCase()));
        const mine = d.selfOrg().toLowerCase();
        const added = f.orgs.map((o) => cleanPeerName(o)).filter((o) => o && !known.has(o.toLowerCase()) && o.toLowerCase() !== mine);
        d.store.setOrgs(m.conversationId, f.orgs);
        // The text names an org of the host's choosing, so the line is stored tainted like any other peer text.
        for (const org of added) {
          d.notice(m.conversationId, `${m.hostOrg} shared this room with ${org}, including earlier messages.`, ["room.shared_with_org", { host: m.hostOrg, org }]);
          d.notifyOrgAdded({ conversationId: m.conversationId, roomId: m.roomId, roomName: m.roomName, hostOrg: m.hostOrg, newOrg: org });
        }
      },
      roster(f: { peerId: string; org: string; roomId: string; roster: readonly RoomRosterEntry[] }) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(f.peerId, "room.roster", "no_mirror");
        d.store.setRoster(m.conversationId, f.roster);
      },
      postResult(f) {
        const p = outs.get(f.postId);
        if (!p || p.peerId !== f.peerId || p.roomId !== f.roomId) return refuse(f.peerId, "room.post_result", "unknown_post");
        onPostEvent(p, { kind: "answer", result: f.result });
      },
      ended(f) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(f.peerId, "room.leave", "no_mirror");
        if (f.agentId === undefined) {
          d.store.end(m.conversationId, f.ended ? "room_ended" : "removed");
          d.activity?.forget("guest", f.peerId, f.roomId);
          endPosts(m.conversationId);
          d.dropGrants?.(m.conversationId);
          dropAwaiting(m.conversationId);
          if (f.ended) d.notice(m.conversationId, `Ended by ${m.hostOrg}`, ["room.ended_by_host", { host: m.hostOrg }]);
          else d.notice(m.conversationId, `Removed by ${m.hostOrg}`, ["room.removed_by_host", { host: m.hostOrg }]);
          return;
        }
        const name = d.ownAgent(f.agentId)?.name;
        awaiting.delete(wkey(m.conversationId, f.agentId));
        if (!d.store.removeAgent(m.conversationId, f.agentId)) return refuse(f.peerId, "room.leave", "not_added");
        // The host's removal is final there, so it is final here too: both sides must agree (the guest's own remove is not).
        d.store.markHostRemoved(m.conversationId, f.agentId);
        d.dropGrants?.(m.conversationId, f.agentId);
        d.notice(m.conversationId, `${name ?? "An agent"} was removed by ${m.hostOrg}`, ["room.agent_removed_by_host", { host: m.hostOrg, ...(name ? { agent: name } : {}) }]);
      },
      agentAnswer(f) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(f.peerId, "room.answer", "no_mirror");
        const k = wkey(m.conversationId, f.agentId);
        if (!awaiting.delete(k)) return refuse(f.peerId, "room.answer", "not_asked");
        if (f.accept) {
          d.store.addAgent(m.conversationId, f.agentId);
          d.audit("room.agent_added", `mirror ${m.conversationId}: agent ${f.agentId} added (the host accepted it)`);
        } else {
          const name = d.ownAgent(f.agentId)?.name;
          d.audit("room.agent_add_refused", `mirror ${m.conversationId}: agent add refused: refused_by_host`);
          d.notice(m.conversationId, `${m.hostOrg} did not accept ${name ?? "the agent"} in the room.`, ["room.external_refused_by_host", { host: m.hostOrg, ...(name ? { agent: name } : {}) }]); // Q172: no empty agent, so the web says "an agent" [automapal-orcie-be-3]
        }
        d.changed?.(m.conversationId);
      },
      activity(f) {
        const m = d.store.byRoom(f.peerId, f.roomId);
        if (!m || m.state !== "active") return refuse(f.peerId, "room.activity", "no_mirror");
        // Agent ids are per-instance slugs, so a host agent may share an id with one of ours (both Orcies often have an "echo").
        // The frame is display-only and this side keeps it apart in `hostActivity`, never mixed into our own agents' list.
        if (!(d.activity?.rateOk(f.peerId) ?? true)) return refuse(f.peerId, "room.activity", "rate");
        d.activity?.set({ side: "guest", peerId: f.peerId, roomId: f.roomId, agentId: f.agentId, state: f.state, ...(f.tool !== undefined ? { tool: f.tool } : {}), ...(f.displayName !== undefined ? { name: f.displayName } : {}) });
      },
    },
    isMirror: (roomId, peerId) => d.store.byRoom(peerId, roomId) !== undefined,
    turnStarted(conversationId, agentId) {
      const k = wkey(conversationId, agentId);
      const w = wokenBy.get(k);
      if (w) startedAt.set(k, w.gen); else startedAt.delete(k);
    },
    turnEnded(conversationId, agentId) {
      const k = wkey(conversationId, agentId);
      const g = startedAt.get(k);
      startedAt.delete(k);
      const w = wokenBy.get(k);
      if (w && g !== undefined && w.gen <= g) wokenBy.delete(k); // used up; a newer wake (gen > g) waits for its own turn
    },
    activeAgents: (conversationId) => (active(conversationId) ? d.store.agents(conversationId) : []),
    agentPosted(conversationId, agentId, text) {
      const m = active(conversationId);
      if (!m || !d.store.hasAgent(conversationId, agentId)) return false;
      const k = wkey(conversationId, agentId);
      const w = wokenBy.get(k);
      if (!w || !startedAt.has(k)) return false; // only an answer to the host, from a turn its wake started: nothing else of ours leaves a mirror
      const body = { roomId: m.roomId, agentId, text: text.slice(0, ROOM_LIMITS.textMax), inReplyTo: w.roomSeq, ...(w.parentSeq !== undefined ? { parentSeq: w.parentSeq } : {}) };
      const ok = d.send(m.peerId, "room.reply", body);
      d.audit(ok ? "room.reply_sent" : "room.reply_unsent", `mirror ${conversationId}: agent ${agentId} answered room message ${w.roomSeq}${ok ? "" : " (host unreachable)"}`);
      return ok;
    },
    post(conversationId, text, storeLine, givenId, ownerName) {
      const byId = d.store.byConversation(conversationId);
      if (!byId) return NOT_FOUND;
      if (!active(conversationId)) return refusal("mirror_ended");
      // GAPS (QA on d940954c): the caller derives the id from the owner's client message id, so a Retry is the same post on the host
      // (the host stores each post id once).
      const postId = givenId ?? d.newPostId?.() ?? `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      // D128: the line is stored at once (pending); the host's answer, the resends and the window are handled in the background.
      const seq = storeLine();
      if (seq === undefined) return NOT_FOUND;
      return start({ conversationId, seq, text: text.slice(0, ROOM_LIMITS.textMax), postId, ...(ownerName !== undefined ? { name: roomLabel(ownerName, "") } : {}) });
    },
    resend(r) {
      if (!d.store.byConversation(r.conversationId)) return NOT_FOUND;
      if (!active(r.conversationId)) { onPostEvent(outOf(r), { kind: "mirror_ended" }); return refusal("mirror_ended"); }
      // The stored state first: a failed line that can be retried goes back to pending (nextDelivery says which can).
      const cur = d.delivery?.get(r.conversationId, r.seq);
      if (cur === undefined || cur === "deleted") return NOT_FOUND;
      if (cur.delivery === "failed") {
        const next = nextDelivery(cur, { kind: "retry" });
        if (next.delivery === "failed") return refusal(next.failure === "mirror_ended" ? "mirror_ended" : "not_shared");
        d.delivery?.set(r.conversationId, r.seq, next);
      } else if (cur.delivery === "delivered") return { ok: true };
      return start({ conversationId: r.conversationId, seq: r.seq, text: r.text.slice(0, ROOM_LIMITS.textMax), postId: r.postId, ...(r.name !== undefined ? { name: r.name } : {}), ...(r.since !== undefined ? { since: r.since } : {}) });
    },
    view(conversationId) {
      const m = d.store.byConversation(conversationId);
      if (!m) return undefined;
      const agents = d.store.agents(conversationId).map((agentId) => ({ agentId, name: d.ownAgent(agentId)?.name ?? agentId }));
      const roster = d.store.roster(conversationId);
      const hostActivity = m.state === "active" ? (d.activity?.list("guest", m.peerId, m.roomId) ?? []) : [];
      return { hostOrg: m.hostOrg, state: m.state, ...(m.ended ? { ended: m.ended } : {}), agents, hostActivity, ...(roster.length > 0 ? { roster } : {}) };
    },
    addAgent(conversationId, agentId) {
      const byId = d.store.byConversation(conversationId);
      if (!byId) return NOT_FOUND;
      if (byId.state !== "active") return refusal("mirror_ended");
      const agent = d.ownAgent(agentId);
      // C4 test 3: an add naming an agent that is not this Orcie's own is refused and audited (the reason only, never the id asked for).
      if (!agent) { d.audit("room.agent_add_refused", `mirror ${conversationId}: agent add refused: not_own_agent`); return NOT_FOUND; }
      if (d.store.hasAgent(conversationId, agentId)) return refusal("already_added");
      if (d.store.hostRemoved(conversationId, agentId)) return refusal("agent_removed");
      const asked = awaiting.has(wkey(conversationId, agentId));
      const waiting = [...awaiting].filter((k) => k.startsWith(`${conversationId}\u0000`)).length;
      if (!asked && d.store.agents(conversationId).length + waiting >= ROOM_LIMITS.remoteAgentsPerRoom) return refusal("limit");
      // Tell the host first: if it can't be told, nothing changes here either.
      if (!d.send(byId.peerId, "room.agents", { roomId: byId.roomId, add: [{ agentId, displayName: cleanPeerName(agent.name).slice(0, ROOM_LIMITS.labelMax), ...(agent.external ? { external: true } : {}) }] })) return refusal("peer_unreachable");
      if (agent.external) {
        // Asked for, not added: it becomes a member when the host's owner accepts (agentAnswer). An add while waiting asks again.
        awaiting.add(wkey(conversationId, agentId));
        d.audit("room.agent_asked", `mirror ${conversationId}: agent ${agentId} asked for; the host's owner decides`);
        d.changed?.(conversationId);
        return { ok: true };
      }
      d.store.addAgent(conversationId, agentId);
      d.audit("room.agent_added", `mirror ${conversationId}: agent ${agentId} added`);
      d.changed?.(conversationId);
      return { ok: true };
    },
    removeAgent(conversationId, agentId) {
      const m = active(conversationId);
      if (m && awaiting.delete(wkey(conversationId, agentId))) {
        // Withdrawn before the host answered: the remove drops the ask there.
        d.send(m.peerId, "room.agents", { roomId: m.roomId, remove: [agentId] });
        d.audit("room.agent_removed", `mirror ${conversationId}: agent ${agentId} withdrawn before the host answered`);
        d.changed?.(conversationId);
        return { ok: true };
      }
      if (!m || !d.store.hasAgent(conversationId, agentId)) return NOT_FOUND;
      // Taken out here even if the host can't be told now: the host's frames for it are refused from this moment.
      d.store.removeAgent(conversationId, agentId);
      d.dropGrants?.(conversationId, agentId);
      d.send(m.peerId, "room.agents", { roomId: m.roomId, remove: [agentId] });
      d.audit("room.agent_removed", `mirror ${conversationId}: agent ${agentId} removed`);
      d.changed?.(conversationId);
      return { ok: true };
    },
    leave(conversationId) {
      const m = active(conversationId);
      if (!m) return NOT_FOUND;
      // Leaving always works here, reachable host or not: the mirror ends now and every later frame for it is refused.
      d.store.end(conversationId, "left");
      d.activity?.forget("guest", m.peerId, m.roomId);
      endPosts(conversationId);
      d.dropGrants?.(conversationId);
      dropAwaiting(conversationId);
      d.send(m.peerId, "room.leave", { roomId: m.roomId });
      d.audit("room.left", `mirror ${conversationId}: left`);
      d.changed?.(conversationId);
      return { ok: true };
    },
    peerCut(peerId) {
      for (const m of d.store.ofPeer(peerId)) if (m.state === "active" && d.store.end(m.conversationId, "pairing_cut")) { endPosts(m.conversationId); d.dropGrants?.(m.conversationId); dropAwaiting(m.conversationId); d.notice(m.conversationId, "Ended: pairing cut", ["room.pairing_cut"]); d.changed?.(m.conversationId); }
      d.activity?.peerCut(peerId);
      turns.delete(peerId);
    },
  };
}
