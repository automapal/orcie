export interface Member {
    readonly id: string;
    readonly name: string;
}
export interface Addressing {
    readonly asked: ReadonlySet<string>;
    readonly mentioned: ReadonlySet<string>;
}
/**
 * Owner: a name as a whole word, `@name`, or "name," / "name:" at the start asks that agent. Agents: only `@name` or a leading
 * "name," / "name:" asks; a bare name is a mention in passing. "@here", "everyone", "each of you" ask every member.
 * `atOnly` is the per-conversation "ask only with @" switch (default off, owner messages only).
 */
export declare function addressing(text: string, from: "owner" | "agent", members: readonly Member[], opts?: {
    atOnly?: boolean;
}): Addressing;
/**
 * Who a new message wakes. An owner message naming agents wakes only them; one naming nobody wakes every member. An agent
 * message wakes only the agents it asks (never itself). Everyone else sees it on their next turn.
 */
export declare function wakeTargets(msg: {
    text: string;
    senderId: string;
    senderRole: "owner" | "member" | "agent" | "system";
}, members: readonly Member[], opts?: {
    atOnly?: boolean;
}): {
    woken: string[];
    asked: ReadonlySet<string>;
};
