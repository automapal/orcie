// D91 clear rule (owner, 2026-12-07; amended the same day). Pure logic over ReviewSource; no storage of its own.
//
// - Untrusted lines at or before the latest local-owner message count as reviewed: a plain owner post clears members' lines,
//   and an agent's tainted line whose `taint_orgs` is empty (narrow form: it counts as a member line).
// - A peer line (another Orcie's, `senderOrg`) and an agent line with `taint_orgs` count as reviewed for an agent only when a later
//   local-owner post @mentions that agent by name. "@all", "@here", "@everyone" and bare names don't count.
// - `tainting` is per agent and feeds the router. `clearable` and `peerPending` are per room, for the owner's marker; both are
//   false / [] on a mirror (the owner there can't clear the host's lines).

import type { ReviewSource } from "../ports.js";
import { namedWithAt, type Member } from "./addressing.js";

/** How many owner posts are read back looking for the latest @mention of an agent; past that, nothing older counts (fail safe). */
export const REVIEW_SCAN = 2000;

export interface ReviewDeps {
  readonly src: ReviewSource;
  /** The agent's current name, for its @mention; undefined for an unknown agent (then only the owner's plain posts clear anything). */
  agentName(agentId: string): string | undefined;
  /** Our agents in the room now (the peer marker is pending while any of them hasn't been @mentioned since). */
  members(conversationId: string): readonly Member[];
  isMirror(conversationId: string): boolean;
  /** Trusted rooms (request #87): when its lines are pulled into another conversation, the members' lines count as reviewed. */
  trusted?(conversationId: string): boolean;
  /** Our local label for a peer id (kept after the pairing is cut); undefined if we never had one. */
  peerLabel(peerId: string): string | undefined;
}

export interface Review {
  /** True if the agent's turn here is tainted by unreviewed lines (with `among`, by those of the listed seqs only); `orgs` are the peer ids among them (for `taint_orgs`). */
  /** `plugin` (#1601 §3.3): an unreviewed line is a plugin's post, so the taint isn't only this room's members'. */
  tainting(conversationId: string, agentId: string, among?: readonly number[], pulled?: boolean): { tainted: boolean; orgs: string[]; plugin?: boolean };
  /** Seq of the latest local-owner post that @mentions the agent (0 if none). */
  mentionSeq(conversationId: string, agentId: string): number;
  /** Members' lines after the owner's latest post: the owner can clear them by posting. Always false on a mirror. */
  clearable(conversationId: string): boolean;
  /** Our labels for the orgs whose lines are still pending for some agent of ours in the room; [] when none, and on a mirror. */
  peerPending(conversationId: string): string[];
}

export function createReview(d: ReviewDeps): Review {
  function mentionSeqs(conversationId: string, agents: readonly Member[]): Map<string, number> {
    const out = new Map<string, number>(agents.map((a) => [a.id, 0]));
    if (agents.length === 0) return out;
    let left = agents.length;
    for (const p of d.src.ownerPostsDesc(conversationId, REVIEW_SCAN)) {
      for (const id of namedWithAt(p.text, agents)) if (out.get(id) === 0) { out.set(id, p.seq); left--; }
      if (left === 0) break;
    }
    return out;
  }
  const memberOf = (agentId: string): Member[] => { const name = d.agentName(agentId); return name ? [{ id: agentId, name }] : []; };
  const labelOf = (key: string) => key.startsWith("label:") ? key.slice(6) || "another Orcie" : d.peerLabel(key) ?? "another Orcie";
  return {
    mentionSeq: (c, a) => mentionSeqs(c, memberOf(a)).get(a) ?? 0,
    tainting(conversationId, agentId, among, pulled) {
      // `pulled`: the lines are shown in another conversation. A trusted room's member lines then count as reviewed; web-tainted
      // agent lines and peer lines (another Orcie's, or carrying taint_orgs) still taint. The room's own turns are never affected.
      const webOnly = pulled === true && !d.isMirror(conversationId) && d.trusted?.(conversationId) === true;
      // `among`: only these lines count (the ones a turn is shown from another conversation); the rule for "reviewed" is the same.
      const last = d.src.lastOwnerSeq(conversationId);
      const members = d.src.memberLineAfter(conversationId, last, among, webOnly);
      const orgs = d.src.peerKeysAfter(conversationId, mentionSeqs(conversationId, memberOf(agentId)).get(agentId) ?? 0, among);
      const plugin = members && d.src.pluginLineAfter?.(conversationId, last, among) === true;
      return { tainted: members || orgs.length > 0, orgs, ...(plugin ? { plugin } : {}) };
    },
    clearable(conversationId) {
      if (d.isMirror(conversationId)) return false;
      return d.src.memberLineAfter(conversationId, d.src.lastOwnerSeq(conversationId));
    },
    peerPending(conversationId) {
      if (d.isMirror(conversationId)) return [];
      const agents = d.members(conversationId);
      // With no agent of ours in the room, a peer line is pending until any owner post: nobody it could taint is here.
      const from = agents.length === 0 ? d.src.lastOwnerSeq(conversationId) : Math.min(...mentionSeqs(conversationId, agents).values());
      return [...new Set(d.src.peerKeysAfter(conversationId, from).map(labelOf))].sort((a, b) => a.localeCompare(b));
    },
  };
}
