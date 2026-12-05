export interface ExternalStore {
    /** A new token for the agent (replacing any older one, which stops at once). Returns the token, to be shown once. */
    issue(agentId: string, now: Date): string;
    revoke(agentId: string): boolean;
    hasToken(agentId: string): boolean;
    /** The agent a token belongs to, or undefined. */
    agentFor(token: string): string | undefined;
    /** The text holds a token that is live now (any agent's). Tokens have a fixed shape, so only candidates are hashed. */
    containsLiveToken(text: string): boolean;
    deny(agentId: string): string[];
    setDeny(agentId: string, ids: readonly string[]): void;
    touch(agentId: string, now: Date): void;
    lastSeen(agentId: string): string | undefined;
}
export declare function openSqliteExternal(dataDir: string, workspaceId: string): ExternalStore & {
    close(): void;
};
