// QA on the D69 hold: while a password is held, a page from another site could still show from Chromium's HTTP cache or from a
// service worker registered before the hold (the egress proxy never sees it), take the typed password into its own storage, and
// send it once the hold lifts. So while held, every tab (and every tab opened later) gets its own DevTools session from this
// process with Network.setCacheDisabled and Network.setBypassServiceWorker on; both go off, and the sessions close, when the hold
// ends. These are per-session overrides: the agent's own session can't turn ours off.

/** Targets whose loads the overrides cover: tabs and out-of-process frames. */
export const COVERED = new Set(["page", "iframe"]);

/**
 * `open(targetId)` gives a session on that target ({ send(method, params), close() }); `targets()` lists the current targets
 * ({ targetId, type }). Both come from the caller: the sidecar's CDP pipe, or Playwright in the tests.
 */
export function createCacheHold({ open, targets }) {
  let held = false;
  /** targetId -> Promise of its session (undefined once it failed: the target went away). */
  const sessions = new Map();

  async function cover(targetId) {
    const s = await open(targetId);
    await s.send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
    await s.send("Network.setCacheDisabled", { cacheDisabled: true });
    await s.send("Network.setBypassServiceWorker", { bypass: true });
    return s;
  }
  /** Covers one target while held; resolves once its overrides are on (or it couldn't be: it is gone). */
  function add(targetId, type = "page") {
    if (!held || !COVERED.has(type)) return Promise.resolve();
    let p = sessions.get(targetId);
    if (!p) {
      p = cover(targetId).catch(() => { sessions.delete(targetId); return undefined; });
      sessions.set(targetId, p);
    }
    return p.then(() => undefined);
  }
  async function sweep() {
    if (!held) return;
    let list = [];
    try { list = await targets(); } catch { return; }
    await Promise.all(list.map((t) => add(t.targetId, t.type)));
  }
  return {
    held: () => held,
    add,
    sweep,
    /** The hold starts: every tab now. */
    async on() { held = true; await sweep(); },
    /** The hold ends: both overrides off, then the sessions close. */
    async off() {
      held = false;
      const all = [...sessions.values()];
      sessions.clear();
      await Promise.all(all.map(async (p) => {
        const s = await p;
        if (!s) return;
        try {
          await s.send("Network.setCacheDisabled", { cacheDisabled: false });
          await s.send("Network.setBypassServiceWorker", { bypass: false });
          await s.send("Network.disable", {});
        } catch { /* the tab closed */ }
        try { await s.close(); } catch { /* already gone */ }
      }));
    },
    /** Chromium restarted: its sessions are gone, the hold isn't. */
    reset() { sessions.clear(); },
    /** A target went away. */
    gone(targetId) { sessions.delete(targetId); },
    size: () => sessions.size,
  };
}
