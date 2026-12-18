// C4 guest side: the `restricted` hook for a mirror room. A guest agent's turn there is chat-only and always tainted (it answers
// text from another Orcie): no platform tool at all, no session kept, no memory block. If the agent's software can't run it
// restricted, nothing runs and nothing falls back to a normal turn: the room gets a one-line notice, the owner a note in their DM
// with the agent. Neither line is ever sent to the host as a room message (both are stored system messages).
import type { NoticeReasonOf } from "../ports.js";

export const GUEST_ROOM_NOTICE = (agent: string) => `${agent} can't answer here right now. Nothing was run.`;
export const GUEST_OWNER_NOTICE = (agent: string, room: string) => `${agent} couldn't answer in ${room}. It can't give chat-only replies on this Orcie yet, so nothing was run.`;

export interface GuestRestrictedDeps {
  /** The mirror for a conversation, or undefined if it isn't one. */
  mirror(conversationId: string): { roomName: string } | undefined;
  agentName(agentId: string): string | undefined;
  /** A stored system message in a conversation (never forwarded to the host). */
  say(conversationId: string, text: string, reason: NoticeReasonOf): void;
  /** A stored system message in the owner's DM with the agent. */
  tellOwner(agentId: string, text: string, reason: NoticeReasonOf): void;
}

export function guestRestricted(d: GuestRestrictedDeps) {
  return (conversationId: string, agentId: string): { tools: readonly string[]; tainted: true; refused: () => void } | undefined => {
    const m = d.mirror(conversationId);
    if (!m) return undefined;
    return {
      tools: [], tainted: true,
      refused: () => {
        const name = d.agentName(agentId) ?? "The agent";
        d.say(conversationId, GUEST_ROOM_NOTICE(name), ["guest.cannot_answer", { agent: name }]);
        d.tellOwner(agentId, GUEST_OWNER_NOTICE(name, m.roomName), ["guest.owner_cannot_answer", { agent: name, room: m.roomName }]);
      },
    };
  };
}
