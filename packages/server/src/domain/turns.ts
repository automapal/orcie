import { flatten, neutralize } from "./memory-block.js";

export const NO_REPLY = "NO_REPLY";
const ACK_PHRASES = ["ok", "okay", "thanks", "thank you", "got it", "noted", "will do", "sounds good", "agreed"];

export interface Delivered { readonly seq: number; readonly senderId: string; readonly senderName: string; readonly senderRole: "owner" | "member" | "agent" | "system"; readonly text: string }

/** A message as the agent sees it: the real author tag (the owner is `user`), text neutralised so it cannot imitate a speaker line. */
export function messageLine(m: Delivered): string {
  const who = m.senderRole === "owner" ? "user" : neutralize(flatten(m.senderName)).slice(0, 60);
  const body = neutralize(m.text).replace(/\r?\n/g, "\n    "); // continuation lines are indented: no line of text can start like a speaker line
  return `#${m.seq} ${who}: ${body}`;
}

/** The platform's note at the top of every turn: why the agent was woken and where its answer goes (spec 01.3). */
export function wakeNote(input: { agentName: string; conversationTitle: string; kind: "owner-dm" | "room" | "agent-pair"; asked: boolean }): string {
  const where = input.kind === "room" ? `the room "${neutralize(flatten(input.conversationTitle)).slice(0, 80)}"` : input.kind === "owner-dm" ? "your direct message with the owner" : "your chat with another agent";
  const why = input.asked
    ? `You were asked something in ${where}. Your reply is posted there.`
    : `New messages arrived in ${where}; nobody asked you directly. Your reply is posted there. If you have nothing useful to add, reply with exactly ${NO_REPLY}.`;
  return `[platform note for ${neutralize(flatten(input.agentName)).slice(0, 60)}] ${why}`;
}

export function buildTurnPrompt(parts: { note: string; memoryBlock: string; messages: readonly Delivered[] }): string {
  return [parts.note, parts.memoryBlock, "New messages:", parts.messages.map(messageLine).join("\n")].filter((s) => s !== "").join("\n\n");
}

const strip = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * What to post. Nothing for the reserved word, an empty reply, or an acknowledgement: the agent was not asked, did no tool
 * work, and said at most five words drawn from the list (spec 01.4).
 */
export function replyToPost(reply: string, ctx: { asked: boolean; usedTools: boolean }): string | undefined {
  const text = reply.trim();
  if (text === "" || text === NO_REPLY) return undefined;
  if (!ctx.asked && !ctx.usedTools) {
    const s = strip(text);
    if (s.split(" ").length <= 5 && s.split(" ").every((w) => ACK_PHRASES.some((a) => a.split(" ").includes(w)))) return undefined;
  }
  return text;
}
