// D62 part 2, the sidecar manager on its own: the cases QA's #118 left as it.todo (a live view, the owner holding control and an
// open help request each keep a sidecar up), plus reset and the readiness limit, without a server around it.
import { describe, expect, it } from "vitest";
import { createBrowserSidecars, type SidecarPort } from "../../src/domain/browser-sidecars.js";

function world(o: { free?: number; stateMs?: number } = {}) {
  let now = 1_000_000;
  const up = new Set<string>(); const starts: string[] = []; const removed: string[] = [];
  const busy = new Set<string>();
  const port: SidecarPort = {
    startBrowser: async (id) => { starts.push(id); up.add(id); },
    removeBrowser: async (id) => { removed.push(id); up.delete(id); },
    browserControl: async (id) => { if (o.stateMs) await new Promise((r) => setTimeout(r, o.stateMs)); return up.has(id) ? { running: true } : undefined; },
    freeMemoryMb: async () => o.free,
  };
  const notices: string[] = [];
  const m = createBrowserSidecars({ port, clock: { now: () => new Date(now) }, max: 2, idleMs: 600_000, readyMs: 100, busy: (id) => busy.has(id), onNoCapacity: (id) => notices.push(id) });
  return { m, starts, removed, busy, notices, advance: (ms: number) => { now += ms; } };
}

describe("browser sidecars (D62)", () => {
  it("a live view, the owner holding control or an open help request (busy) keeps a sidecar past the idle time", async () => {
    const w = world();
    (await w.m.lease("a")).release();
    w.busy.add("a");
    w.advance(3_600_000); await w.m.sweep();
    expect(w.removed).toEqual([]);
    w.busy.delete("a");
    await w.m.sweep();
    expect(w.removed, "#635: busy was use; idle counts from its end").toEqual([]);
    w.advance(600_000); await w.m.sweep();
    expect(w.removed).toEqual(["a"]);
    expect(w.m.status("a")).toBe("stopped");
  });
  it("#635: the owner holds the browser past the idle time and hands it back; the sweep right after keeps it for the resumed turn", async () => {
    const w = world();
    (await w.m.lease("a")).release(); // the help turn ends while the owner signs in
    w.busy.add("a");
    w.advance(15 * 60_000);
    w.busy.delete("a"); w.m.touch("a"); // hand-back, between two sweeps
    w.advance(30_000); await w.m.sweep();
    expect(w.removed, "the sign-in is in this browser").toEqual([]);
    const next = await w.m.lease("a");
    expect(next.ok).toBe(true);
    expect(w.starts, "the resumed turn uses the same browser, not a fresh one").toEqual(["a"]);
    next.release();
    w.advance(600_000); await w.m.sweep();
    expect(w.removed, "a full idle time after the turn, it goes").toEqual(["a"]);
  });
  it("#635: touch alone restarts the idle time; it never starts or keeps a stopped sidecar", async () => {
    const w = world();
    (await w.m.lease("a")).release();
    w.advance(590_000); w.m.touch("a");
    w.advance(20_000); await w.m.sweep();
    expect(w.removed).toEqual([]);
    w.advance(600_000); await w.m.sweep();
    expect(w.removed).toEqual(["a"]);
    w.m.touch("a"); w.m.touch("never");
    expect(w.m.status("a")).toBe("stopped");
    expect(w.m.running()).toEqual([]);
  });
  it("a busy sidecar is never evicted for capacity; an idle one is, oldest first", async () => {
    const w = world();
    (await w.m.lease("a")).release(); w.advance(1_000);
    (await w.m.lease("b")).release(); w.advance(1_000);
    w.busy.add("a");
    const c = await w.m.lease("c");
    expect(c.ok).toBe(true);
    expect(w.removed, "b is idle; a is busy").toEqual(["b"]);
    c.release();
  });
  it("all busy: no_capacity, told once until the next successful start", async () => {
    const w = world();
    const a = await w.m.lease("a"), b = await w.m.lease("b");
    expect((await w.m.lease("c")).ok).toBe(false);
    expect((await w.m.lease("c")).ok).toBe(false);
    expect(w.m.status("c")).toBe("no_capacity");
    expect(w.notices).toEqual(["c"]);
    a.release(); b.release();
    expect((await w.m.lease("c")).ok).toBe(true);
    expect(w.m.status("c")).toBe("running");
  });
  it("free memory: 1 GB per running sidecar plus 1 GB for the new one", async () => {
    const w = world({ free: 1024 });
    const a = await w.m.lease("a");
    expect(a.ok).toBe(true);
    expect((await w.m.lease("b")).ok, "1 GB free holds one").toBe(false);
  });
  it("a sidecar that doesn't answer state in time is removed and the lease is refused (start_failed)", async () => {
    const w = world({ stateMs: 300 });
    const l = await w.m.lease("a");
    expect(l.ok).toBe(false);
    expect(w.m.status("a")).toBe("start_failed");
    expect(w.removed).toEqual(["a"]);
  });
  it("reset (the owner switched it off and on) forgets wrong_profile, so the next turn tries again", async () => {
    let wrong = true;
    const starts: string[] = [];
    const m = createBrowserSidecars({ clock: { now: () => new Date() }, port: {
      startBrowser: async (id) => { starts.push(id); if (wrong) throw Object.assign(new Error("x"), { code: "wrong_profile", removal: "removed" }); },
      removeBrowser: async () => undefined, browserControl: async () => ({ running: true }), freeMemoryMb: async () => undefined } });
    expect((await m.lease("a")).ok).toBe(false);
    expect((await m.lease("a")).ok).toBe(false);
    expect(starts).toEqual(["a"]);
    wrong = false;
    await m.reset("a");
    expect((await m.lease("a")).ok).toBe(true);
    expect(starts).toEqual(["a", "a"]);
  });
});
