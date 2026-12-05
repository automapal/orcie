export declare const NO_REPLY = "NO_REPLY";
export interface Delivered {
    readonly seq: number;
    readonly senderId: string;
    readonly senderName: string;
    readonly senderRole: "owner" | "member" | "agent" | "system";
    readonly text: string;
}
export declare const IMITATION_PLACEHOLDER = "[line removed: it imitated a speaker tag]";
/**
 * A message as the agent sees it: the real author tag (the owner is `user`; an agent whose name collides with a reserved word is
 * tagged by id). Owner text goes in as written (spec 04.7: only member and agent text is neutralised). Other text is normalised
 * (every line-break kind, no control or invisible characters), neutralised, and any line imitating a speaker tag is replaced.
 * Continuation lines carry a visible marker so no line of text can start like a speaker line.
 */
export declare function messageLine(m: Delivered): string;
/** The platform's note at the top of every turn: why the agent was woken and where its answer goes (spec 01.3). */
/** `retry` (G4): the server's retry line, built by retryLine() from quoted data, placed first so the agent reads it before anything. */
export declare function wakeNote(input: {
    agentName: string;
    conversationTitle: string;
    kind: "owner-dm" | "room" | "agent-pair";
    asked: boolean;
    retry?: string;
}): string;
export declare function buildTurnPrompt(parts: {
    note: string;
    memoryBlock: string;
    messages: readonly Delivered[];
}): string;
/**
 * What to post. Nothing for the reserved word, an empty reply, or an acknowledgement: the agent was not asked, did no tool
 * work, and said at most five words drawn from the list (spec 01.4).
 */
export declare function replyToPost(reply: string, ctx: {
    asked: boolean;
    usedTools: boolean;
}): string | undefined;
