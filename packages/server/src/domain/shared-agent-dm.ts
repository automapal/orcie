// C3 (D82) part 3, owner side of the DM flow (docs/design/c3-shared-agents.md §7, §9): an `agent.dm` from a pairing becomes a message
// in that pairing's `peerdm` conversation with the agent, and one restricted, tainted turn answers it; the agent's first post in that
// turn goes back as `agent.reply` (cut to replyMaxBytes), and a turn that ends without one is `agent.refused unavailable`.
// One turn at a time per pairing and agent, at most queuedTurnsPerPeerAgent waiting; dmPerMinutePerPeer for one pairing's DMs together.
// An unknown and an unshared ref are refused alike, so refs can't be probed. The `dmId` is only echoed, never a key here.
// All timing comes from the injected clock. Author: automapal-orcie-be.
import { capReply, isDmId, parseSharedAgentFrame, SHARED_AGENT_LIMITS, type SharedAgentRefusal } from "@orcie/contract";
import type { PeerFrameContext } from "../adapters/peer-link.js";

export interface PeerDmDeskDeps {
  readonly register: (type: string, handler: (ctx: PeerFrameContext) => void | Promise<void>) => void;
  readonly send: (peerId: string, type: string, body: Record<string, unknown>) => boolean;
  readonly peerState: (peerId: string) => string | undefined;
  /** The agent behind a ref shared with this pairing; undefined for an unknown or unshared ref. */
  readonly agentOf: (peerId: string, ref: string) => string | undefined;
  /** False when the agent can't take a turn for this pairing now (paused, or a budget cap reached); the peer gets `unavailable` and no turn starts. */
  readonly available: (agentId: string, peerId: string) => boolean;
  /** Stores the pairing's message in its peerdm conversation with the agent and wakes the agent there. The conversation id, or undefined. */
  readonly deliver: (peerId: string, agentId: string, text: string) => string | undefined;
  readonly audit: (kind: string, detail: string) => void;
  /** Milliseconds, from the injected clock. */
  readonly now: () => number;
  /** A turn that never ends (or never starts) is given up after this long, so the queue moves on. Default 15 minutes. */
  readonly turnGiveUpMs?: number;
}

export interface PeerDmDesk {
  /** Our agent posted in a conversation (deferred out of the append). */
  agentPosted(conversationId: string, agentId: string, text: string): void;
  /** A turn of `agentId` in `conversationId` ended (deferred, after its posts). */
  turnEnded(conversationId: string, agentId: string): void;
  /** Whether a conversation is one this desk is running a DM in. */
  busy(conversationId: string): boolean;
  /** Ends everything for a pairing (cut) or for one pairing and agent (unshare): nothing more is sent for them. Returns the conversations that had a DM running. */
  drop(peerId: string, agentId?: string): string[];
}

type Dm = { dmId: string; text: string };
type Line = { peerId: string; agentId: string; current?: Dm & { conversationId?: string; answered: boolean; since: number }; queue: Dm[] };

const utf8Len = (s: string) => new TextEncoder().encode(s).length;

export function createPeerDmDesk(d: PeerDmDeskDeps): PeerDmDesk {
  const lines = new Map<string, Line>(); // peerId \n agentId
  const byConversation = new Map<string, string>(); // conversationId -> line key, while a DM runs there
  const recent = new Map<string, number[]>(); // peerId -> accepted DM times in the last minute
  const giveUp = d.turnGiveUpMs ?? 15 * 60_000;
  const key = (peerId: string, agentId: string) => `${peerId}\n${agentId}`;
  const refusals = new Map<string, number[]>(); // peerId -> refusal times in the last minute
  const abuseAt = new Map<string, number>(); // peerId -> when peer.abuse was last audited
  const refuse = (peerId: string, dmId: string, reason: SharedAgentRefusal) => {
    d.send(peerId, "agent.refused", { dmId, reason });
    d.audit("peer.dm_refused", `pairing ${peerId}: a message was refused (${reason})`);
    // Q5: ten refusals in a minute are audited once (at most once a minute while it goes on: the next audit is 60 s after the last one); the link stays up, the owner decides.
    const now = d.now(), ts = (refusals.get(peerId) ?? []).filter((t) => now - t < 60_000);
    ts.push(now);
    refusals.set(peerId, ts);
    const last = abuseAt.get(peerId);
    if (ts.length >= SHARED_AGENT_LIMITS.abuseRefusalsPerMinute && (last === undefined || now - last >= 60_000)) {
      abuseAt.set(peerId, now);
      d.audit("peer.abuse", `pairing ${peerId}: ${ts.length} messages refused in a minute`);
    }
  };

  const start = (k: string, l: Line, dm: Dm): void => {
    l.current = { ...dm, answered: false, since: d.now() };
    const cid = d.deliver(l.peerId, l.agentId, dm.text);
    if (cid === undefined) { l.current = undefined; refuse(l.peerId, dm.dmId, "unavailable"); return next(k, l); }
    l.current.conversationId = cid;
    byConversation.set(cid, k);
  };
  const next = (k: string, l: Line): void => {
    const dm = l.queue.shift();
    if (dm) return start(k, l, dm);
    if (!l.current) lines.delete(k);
  };
  const finish = (k: string, l: Line) => {
    const c = l.current;
    if (!c) return;
    if (c.conversationId !== undefined) byConversation.delete(c.conversationId);
    l.current = undefined;
    if (!c.answered) refuse(l.peerId, c.dmId, "unavailable");
    next(k, l);
  };
  // A stuck turn (the router never ran it, or never ended it) must not hold the line for ever.
  const unstick = (k: string, l: Line) => { if (l.current && d.now() - l.current.since >= giveUp) finish(k, l); };

  d.register("agent.dm", (ctx) => {
    const peerId = ctx.peerId, raw = ctx.frame;
    if (d.peerState(peerId) !== "active") { d.audit("peer.refused", `pairing ${peerId}: agent.dm refused: pairing_not_active`); return; }
    const dmId = raw["dmId"];
    const f = parseSharedAgentFrame(raw);
    if (!f || f.t !== "agent.dm") {
      if (!isDmId(dmId)) { d.audit("peer.refused", `pairing ${peerId}: agent.dm refused: bad_frame (no dmId to answer)`); return; }
      const text = raw["text"];
      let size = Infinity;
      try { size = utf8Len(JSON.stringify(raw)); } catch { /* unserialisable: bad frame */ }
      const big = size > SHARED_AGENT_LIMITS.frameMaxBytes || (typeof text === "string" && utf8Len(text) > SHARED_AGENT_LIMITS.textMaxBytes);
      return refuse(peerId, dmId, big ? "too_big" : "bad_frame");
    }
    const now = d.now();
    const times = (recent.get(peerId) ?? []).filter((t) => now - t < 60_000);
    recent.set(peerId, times);
    if (times.length >= SHARED_AGENT_LIMITS.dmPerMinutePerPeer) return refuse(peerId, f.dmId, "slow_down");
    const agentId = d.agentOf(peerId, f.ref);
    if (agentId === undefined) return refuse(peerId, f.dmId, "not_shared");
    if (!d.available(agentId, peerId)) return refuse(peerId, f.dmId, "unavailable");
    const k = key(peerId, agentId);
    const l = lines.get(k) ?? { peerId, agentId, queue: [] };
    unstick(k, l);
    lines.set(k, l); // after unstick: giving up an idle line forgets it, and this DM runs on it
    if (l.current) {
      if (l.queue.length >= SHARED_AGENT_LIMITS.queuedTurnsPerPeerAgent) return refuse(peerId, f.dmId, "slow_down");
      times.push(now);
      d.audit("peer.dm", `pairing ${peerId}: a message for an agent, queued`);
      l.queue.push({ dmId: f.dmId, text: f.text });
      return;
    }
    times.push(now);
    d.audit("peer.dm", `pairing ${peerId}: a message for an agent`);
    start(k, l, { dmId: f.dmId, text: f.text });
  });

  return {
    agentPosted(conversationId, agentId, text) {
      const k = byConversation.get(conversationId);
      const l = k !== undefined ? lines.get(k) : undefined;
      if (!l?.current || l.agentId !== agentId || l.current.answered) return; // one reply per DM; later posts stay here for the owner
      l.current.answered = true;
      if (d.send(l.peerId, "agent.reply", { dmId: l.current.dmId, text: capReply(text) })) d.audit("peer.dm_reply", `pairing ${l.peerId}: an agent replied`);
    },
    turnEnded(conversationId, agentId) {
      const k = byConversation.get(conversationId);
      const l = k !== undefined ? lines.get(k) : undefined;
      if (k !== undefined && l?.current && l.agentId === agentId) finish(k, l);
    },
    busy: (conversationId) => byConversation.has(conversationId),
    drop(peerId, agentId) {
      const out: string[] = [];
      for (const [k, l] of lines) {
        if (l.peerId !== peerId || (agentId !== undefined && l.agentId !== agentId)) continue;
        if (l.current?.conversationId !== undefined) { byConversation.delete(l.current.conversationId); out.push(l.current.conversationId); }
        lines.delete(k);
      }
      if (agentId === undefined) { recent.delete(peerId); refusals.delete(peerId); abuseAt.delete(peerId); }
      return out;
    },
  };
}
