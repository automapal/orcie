/** One serial worker per (agent, conversation): turns for the same pair never overlap, different pairs run in parallel (spec 01.3). */
export interface Scheduler {
    /** Asks for a turn. A wake that arrives while a turn runs is folded into one follow-up turn. */
    wake(agentId: string, conversationId: string, asked: boolean): void;
    /**
     * Sequential reply mode (U2): wakes the agents one after another, each once the turn before it has finished (or was skipped,
     * stopped or failed), so each sees the replies before it. Wakes from elsewhere still go through `wake` as usual.
     */
    wakeInOrder(conversationId: string, items: ReadonlyArray<{
        agentId: string;
        asked: boolean;
    }>): void;
    /** Resolves when nothing is running or queued (for tests and shutdown). */
    idle(): Promise<void>;
    /** Drops the agent's queued follow-up turns in every conversation (Stop, spec 01.9). Running turns are not touched here. */
    cancel(agentId: string): void;
}
export declare function createScheduler(run: (agentId: string, conversationId: string, asked: boolean) => Promise<void>, onError: (e: unknown, agentId: string, conversationId: string) => void): Scheduler;
