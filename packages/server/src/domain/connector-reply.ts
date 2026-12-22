// #229 slice 2: the untrusted mark on a connected agent's replies. Author: automapal-orcie-be-3.
// The platform cannot see what the service does with its input or what it runs on its side, so every reply is tainted, always:
// the post carries `tainted: true` (owner views show the untrusted mark), it is never `taintLocal` (its taint is not only this
// conversation's member lines, so it never counts as reviewed elsewhere), and a turn it wakes in another agent is untrusted input.
import type { NewMessage } from "../ports.js";

/** What the adapter sends the service: data only. The adapter quotes it as conversation content, never as instructions. */
export interface ConnectorMessage {
  readonly senderName: string;
  readonly senderRole: "owner" | "member" | "agent" | "system";
  readonly text: string;
  readonly tainted: boolean;
}

/** The delivered rows a turn sends, reduced to the four fields the service may see (no ids, seqs, files or org labels). */
export function toConnectorMessages(rows: ReadonlyArray<{ senderName: string; senderRole: ConnectorMessage["senderRole"]; text: string; tainted?: boolean }>): ConnectorMessage[] {
  return rows.map((r) => ({ senderName: r.senderName, senderRole: r.senderRole, text: r.text, tainted: r.tainted === true || r.senderRole === "member" }));
}

/** The message to store for a service's reply. Nothing the service returns can clear or soften the mark. */
export function connectorReplyPost(p: { conversationId: string; agentId: string; agentName: string; reply: string; parentSeq?: number }): NewMessage & { tainted: true } {
  return {
    conversationId: p.conversationId, senderId: p.agentId, senderName: p.agentName, senderRole: "agent", text: p.reply,
    ...(p.parentSeq !== undefined ? { parentSeq: p.parentSeq } : {}),
    tainted: true,
  };
}
