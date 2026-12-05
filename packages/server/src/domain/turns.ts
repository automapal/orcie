import { flatten, neutralize, normalizeText } from "./memory-block.js";

export const NO_REPLY = "NO_REPLY";
const ACK_PHRASES = ["ok", "okay", "thanks", "thank you", "got it", "noted", "will do", "sounds good", "agreed"];

export interface Delivered { readonly seq: number; readonly senderId: string; readonly senderName: string; readonly senderRole: "owner" | "member" | "agent" | "system"; readonly text: string }

const RESERVED = ["user", "owner", "system", "platform", "you", "me", "everyone", "here"];
const nameKey = (n: string) => n.toLowerCase().replace(/[\s_-]+/g, " ").trim();
export const IMITATION_PLACEHOLDER = "[line removed: it imitated a speaker tag]";
/** A line that looks like one of our speaker tags: "#12 name: ..." or a bare role label, even indented or with invisible characters. */
const IMITATES = /^\s*(#\s*\d+\b|\[?\s*(user|owner|system|platform|assistant|human|you|me)\s*\]?\s*:|\[platform note)/i;

/**
 * A message as the agent sees it: the real author tag (the owner is `user`; an agent whose name collides with a reserved word is
 * tagged by id). Owner text goes in as written (spec 04.7: only member and agent text is neutralised). Other text is normalised
 * (every line-break kind, no control or invisible characters), neutralised, and any line imitating a speaker tag is replaced.
 * Continuation lines carry a visible marker so no line of text can start like a speaker line.
 */
export function messageLine(m: Delivered): string {
  const reserved = RESERVED.includes(nameKey(m.senderName)) || RESERVED.includes(nameKey(m.senderName).replace(/ /g, ""));
  const who = m.senderRole === "owner" ? "user" : reserved ? `agent:${flatten(m.senderId).slice(0, 40)}` : neutralize(flatten(m.senderName)).slice(0, 60);
  const text = normalizeText(m.text);
  const lines = text.split("\n").map((l) => (m.senderRole === "owner" ? l : IMITATES.test(l) ? IMITATION_PLACEHOLDER : neutralize(l)));
  return `#${m.seq} ${who}: ${lines.join("\n    | ")}`;
}

/** The platform's note at the top of every turn: why the agent was woken and where its answer goes (spec 01.3). */
/** `retry` (G4): the server's retry line, built by retryLine() from quoted data, placed first so the agent reads it before anything. */
export function wakeNote(input: { agentName: string; conversationTitle: string; kind: "owner-dm" | "room" | "agent-pair"; asked: boolean; retry?: string }): string {
  const where = input.kind === "room" ? `the room "${neutralize(flatten(input.conversationTitle)).slice(0, 80)}"` : input.kind === "owner-dm" ? "your direct message with the owner" : "your chat with another agent";
  const why = input.asked
    ? `You were asked something in ${where}. Your reply is posted there.`
    : `New messages arrived in ${where}; nobody asked you directly. Your reply is posted there. If you have nothing useful to add, reply with exactly ${NO_REPLY}.`;
  // In a chat with another agent, its answer stays there: say how to reach the owner, and that small talk is not needed.
  const pair = input.kind === "agent-pair" ? " The owner does not read this chat as you work: to tell them something, use send_message to your direct message with the owner. Don't reply only to thank or say goodbye." : "";
  // Wake rule (Test Room bug): agents named another agent without @ and the chain stopped after one message each.
  const wake = input.kind === "owner-dm" ? "" : " To get another agent to answer, write @name (or begin with \"name,\"); a name without @ does not wake them. A reply to an agent that asked you wakes it.";
  const note = `[platform note for ${neutralize(flatten(input.agentName)).slice(0, 60)}] ${why}${wake}${pair}`;
  return input.retry ? `${input.retry}\n\n${note}` : note;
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
