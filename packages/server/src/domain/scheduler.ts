/** One serial worker per (agent, conversation): turns for the same pair never overlap, different pairs run in parallel (spec 01.3). */
export interface Scheduler {
  /** Asks for a turn. A wake that arrives while a turn runs is folded into one follow-up turn. */
  wake(agentId: string, conversationId: string, asked: boolean): void;
  /**
   * Sequential reply mode (U2): wakes the agents one after another, each once the turn before it has finished (or was skipped,
   * stopped or failed), so each sees the replies before it. Wakes from elsewhere still go through `wake` as usual.
   */
  wakeInOrder(conversationId: string, items: ReadonlyArray<{ agentId: string; asked: boolean }>): void;
  /** Resolves when nothing is running or queued (for tests and shutdown). */
  idle(): Promise<void>;
  /** Drops the agent's queued follow-up turns in every conversation (Stop, spec 01.9). Running turns are not touched here. */
  cancel(agentId: string): void;
  /** Drops the agent's queued follow-up turn in one conversation only. */
  cancelIn(agentId: string, conversationId: string): void;
  /** #453: drain mode. On: no turn starts and no queued follow-up runs; turns already running finish. Wakes are dropped (the messages stay unseen for the start-up wake). */
  setDraining(on: boolean): void;
  draining(): boolean;
  /** #453: the turns running right now. */
  running(): Array<{ agentId: string; conversationId: string }>;
}

export function createScheduler(run: (agentId: string, conversationId: string, asked: boolean) => Promise<void>, onError: (e: unknown, agentId: string, conversationId: string) => void, onDrainChange?: () => void): Scheduler {
  const state = new Map<string, { agentId: string; running: boolean; again: boolean; asked: boolean; done: Promise<void> }>();
  const active = new Set<Promise<void>>();
  let draining = false;
  const key = (a: string, c: string) => JSON.stringify([a, c]);
  async function drain(agentId: string, conversationId: string, k: string) {
    const s = state.get(k)!;
    try {
      while (s.again && !draining) {
        s.again = false;
        const asked = s.asked; s.asked = false;
        try { await run(agentId, conversationId, asked); } catch (e) { onError(e, agentId, conversationId); }
      }
    } finally { state.delete(k); if (draining) onDrainChange?.(); }
  }
  function wake(agentId: string, conversationId: string, asked: boolean): Promise<void> {
    const k = key(agentId, conversationId);
    const s = state.get(k);
    if (draining) return s ? s.done : Promise.resolve();
    if (s) { s.again = true; s.asked ||= asked; return s.done; }
    const entry = { agentId, running: true, again: true, asked, done: Promise.resolve() };
    state.set(k, entry);
    const p: Promise<void> = drain(agentId, conversationId, k).finally(() => active.delete(p));
    entry.done = p;
    active.add(p);
    return p;
  }
  return {
    wake(agentId, conversationId, asked) { void wake(agentId, conversationId, asked); },
    wakeInOrder(conversationId, items) {
      const chain: Promise<void> = (async () => {
        for (const it of items) await wake(it.agentId, conversationId, it.asked);
      })().finally(() => active.delete(chain));
      active.add(chain);
    },
    cancel(agentId) { for (const s of state.values()) if (s.agentId === agentId) { s.again = false; s.asked = false; } },
    cancelIn(agentId, conversationId) { const s = state.get(key(agentId, conversationId)); if (s) { s.again = false; s.asked = false; } },
    setDraining(on) { draining = on; onDrainChange?.(); },
    draining: () => draining,
    running: () => [...state.entries()].map(([k, s]) => ({ agentId: s.agentId, conversationId: (JSON.parse(k) as string[])[1]! })),
    async idle() { while (active.size > 0) await Promise.all([...active]); },
  };
}
