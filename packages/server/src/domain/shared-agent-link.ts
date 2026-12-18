// C3 (D82) part 2: the list frames over the peer link (docs/design/c3-shared-agents.md §4, §6). Owner side: `agents.list` from a
// pairing is answered with `agents.listed`, only the agents shared with that pairing and only {ref, name, role}; a share or unshare
// sends `agents.changed`. Asker side: GET /api/peers/:id/agents asks and waits briefly; the answer is kept SHARED_AGENT_LIMITS.listCacheMs
// and `agents.changed` makes it stale. The sender of every frame is the pairing it came through, never anything the frame says.
// Author: automapal-orcie-be.
import { parseSharedAgentFrame, SHARED_AGENT_LIMITS, type SharedAgentRef, type SharedAgentsView } from "@orcie/contract";
import type { PeerFrameContext, PeerLink } from "../adapters/peer-link.js";

export interface SharedAgentLinkDeps {
  readonly peers: Pick<PeerLink, "register" | "sendFrame">;
  /** The pairing's state, read again for every frame. */
  readonly peerState: (peerId: string) => string | undefined;
  /** What this instance shares with the pairing, as the peer may see it. */
  readonly sharedWith: (peerId: string) => readonly SharedAgentRef[];
  readonly audit: (kind: string, detail: string) => void;
  /** Milliseconds, from the injected clock. */
  readonly now: () => number;
  /** How long GET /api/peers/:id/agents waits for `agents.listed`. */
  readonly answerWaitMs?: number;
}

export interface SharedAgentLink {
  /** What the pairing shares with us. Asks when the kept answer is missing, older than listCacheMs or made stale by `agents.changed`. */
  list(peerId: string): Promise<SharedAgentsView>;
  /** Tell the pairing that what we share with it changed. */
  changed(peerId: string): void;
  /** A cut pairing: forget what it shared. */
  peerCut(peerId: string): void;
}

export function createSharedAgentLink(d: SharedAgentLinkDeps): SharedAgentLink {
  const known = new Map<string, { agents: readonly SharedAgentRef[]; at: number; stale: boolean }>();
  const waiting = new Map<string, Array<() => void>>();
  const refuse = (ctx: PeerFrameContext, type: string, why: string) => d.audit("peer.refused", `pairing ${ctx.peerId}: ${type} refused: ${why}`);
  const take = (ctx: PeerFrameContext, type: string) => {
    if (d.peerState(ctx.peerId) !== "active") { refuse(ctx, type, "pairing_not_active"); return undefined; }
    const f = parseSharedAgentFrame(ctx.frame);
    if (!f || f.t !== type) { refuse(ctx, type, "bad_frame"); return undefined; }
    return f;
  };
  const wake = (peerId: string) => { for (const w of waiting.get(peerId) ?? []) w(); waiting.delete(peerId); };

  d.peers.register("agents.list", (ctx) => {
    if (!take(ctx, "agents.list")) return;
    d.peers.sendFrame(ctx.peerId, "agents.listed", { agents: d.sharedWith(ctx.peerId).map((a) => ({ ref: a.ref, name: a.name, role: a.role })) });
  });
  d.peers.register("agents.listed", (ctx) => {
    const f = take(ctx, "agents.listed");
    if (!f || f.t !== "agents.listed") return;
    known.set(ctx.peerId, { agents: f.agents.map((a) => ({ ref: a.ref, name: a.name, role: a.role })), at: d.now(), stale: false });
    wake(ctx.peerId);
  });
  d.peers.register("agents.changed", (ctx) => {
    if (!take(ctx, "agents.changed")) return;
    const k = known.get(ctx.peerId);
    if (k) known.set(ctx.peerId, { ...k, stale: true });
  });

  return {
    async list(peerId) {
      const k = known.get(peerId);
      if (d.peerState(peerId) !== "active") return { agents: k?.agents ?? [], stale: true };
      if (k && !k.stale && d.now() - k.at < SHARED_AGENT_LIMITS.listCacheMs) return { agents: k.agents, stale: false };
      if (!d.peers.sendFrame(peerId, "agents.list", {})) return { agents: k?.agents ?? [], stale: true };
      await new Promise<void>((ok) => {
        const t = setTimeout(ok, d.answerWaitMs ?? 3000); t.unref?.();
        waiting.set(peerId, [...(waiting.get(peerId) ?? []), () => { clearTimeout(t); ok(); }]);
      });
      const got = known.get(peerId);
      return got && got !== k ? { agents: got.agents, stale: false } : { agents: k?.agents ?? [], stale: true };
    },
    changed(peerId) { d.peers.sendFrame(peerId, "agents.changed", {}); },
    peerCut(peerId) { known.delete(peerId); wake(peerId); },
  };
}
