/** One serial worker per (agent, conversation): turns for the same pair never overlap, different pairs run in parallel (spec 01.3). */
export interface Scheduler {
  /** Asks for a turn. A wake that arrives while a turn runs is folded into one follow-up turn. */
  wake(agentId: string, conversationId: string, asked: boolean): void;
  /** Resolves when nothing is running or queued (for tests and shutdown). */
  idle(): Promise<void>;
  /** Drops the agent's queued follow-up turns in every conversation (Stop, spec 01.9). Running turns are not touched here. */
  cancel(agentId: string): void;
}

export function createScheduler(run: (agentId: string, conversationId: string, asked: boolean) => Promise<void>, onError: (e: unknown, agentId: string, conversationId: string) => void): Scheduler {
  const state = new Map<string, { agentId: string; running: boolean; again: boolean; asked: boolean }>();
  const active = new Set<Promise<void>>();
  const key = (a: string, c: string) => JSON.stringify([a, c]);
  async function drain(agentId: string, conversationId: string, k: string) {
    const s = state.get(k)!;
    try {
      while (s.again) {
        s.again = false;
        const asked = s.asked; s.asked = false;
        try { await run(agentId, conversationId, asked); } catch (e) { onError(e, agentId, conversationId); }
      }
    } finally { state.delete(k); }
  }
  return {
    wake(agentId, conversationId, asked) {
      const k = key(agentId, conversationId);
      const s = state.get(k);
      if (s) { s.again = true; s.asked ||= asked; return; }
      state.set(k, { agentId, running: true, again: true, asked });
      const p: Promise<void> = drain(agentId, conversationId, k).finally(() => active.delete(p));
      active.add(p);
    },
    cancel(agentId) { for (const s of state.values()) if (s.agentId === agentId) { s.again = false; s.asked = false; } },
    async idle() { while (active.size > 0) await Promise.all([...active]); },
  };
}
