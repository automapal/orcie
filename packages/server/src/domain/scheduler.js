export function createScheduler(run, onError) {
    const state = new Map();
    const active = new Set();
    const key = (a, c) => JSON.stringify([a, c]);
    async function drain(agentId, conversationId, k) {
        const s = state.get(k);
        try {
            while (s.again) {
                s.again = false;
                const asked = s.asked;
                s.asked = false;
                try {
                    await run(agentId, conversationId, asked);
                }
                catch (e) {
                    onError(e, agentId, conversationId);
                }
            }
        }
        finally {
            state.delete(k);
        }
    }
    function wake(agentId, conversationId, asked) {
        const k = key(agentId, conversationId);
        const s = state.get(k);
        if (s) {
            s.again = true;
            s.asked ||= asked;
            return s.done;
        }
        const entry = { agentId, running: true, again: true, asked, done: Promise.resolve() };
        state.set(k, entry);
        const p = drain(agentId, conversationId, k).finally(() => active.delete(p));
        entry.done = p;
        active.add(p);
        return p;
    }
    return {
        wake(agentId, conversationId, asked) { void wake(agentId, conversationId, asked); },
        wakeInOrder(conversationId, items) {
            const chain = (async () => {
                for (const it of items)
                    await wake(it.agentId, conversationId, it.asked);
            })().finally(() => active.delete(chain));
            active.add(chain);
        },
        cancel(agentId) { for (const s of state.values())
            if (s.agentId === agentId) {
                s.again = false;
                s.asked = false;
            } },
        async idle() { while (active.size > 0)
            await Promise.all([...active]); },
    };
}
