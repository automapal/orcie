// D62 part 2 (design agreed in #automapal, QA's tests in #118): an agent's browser sidecar starts per turn, not with the agent,
// and is removed (never paused) once it has been idle for `idleMs`. Its profile folder stays on disk.
//
// - A turn leases the sidecar for its length. Turns that arrive together share one start and one profile check (one start
//   promise per agent), and nothing removes a sidecar while it starts or while it is leased.
// - Capacity: at most `max` sidecars, and the engine's free memory must leave 1 GB per running sidecar plus 1 GB for the new
//   one. When full, the longest-idle sidecar that isn't busy is removed first; only when every running one is busy does the
//   agent get `no_capacity`, and its turn goes on without the browser.
// - Busy: leased by a turn, or `busy(agentId)` from the server (an open live view, the owner holding control, a help request).
// - Readiness: the sidecar must answer `state` within `readyMs`; past it the start counts as failed and the sidecar goes.
// - wrong_profile is not retried on every turn; it is kept for this server run only, so a restart tries again once.
import type { BrowserOff, Clock } from "../ports.js";

/** docker-runtime's WrongProfileError and BrowserStartFailedError, by their fixed code (the domain doesn't import an adapter). */
const offOf = (e: unknown): BrowserOff | undefined => {
  if (typeof e !== "object" || e === null) return undefined;
  const { code, removal } = e as { code?: unknown; removal?: unknown };
  if ((code !== "wrong_profile" && code !== "browser_start_failed") || (removal !== "removed" && removal !== "killed" && removal !== "kill_failed")) return undefined;
  return { code, removal };
};

export type SidecarStatus = "running" | "stopped" | "wrong_profile" | "start_failed" | "no_capacity";

/** What the manager needs from the containers (AgentContainers implements these). */
export interface SidecarPort {
  startBrowser(agentId: string): Promise<void>;
  removeBrowser(agentId: string): Promise<void>;
  browserControl(agentId: string, command: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
  freeMemoryMb(): Promise<number | undefined>;
}

export interface BrowserSidecars {
  /** For one turn: whether the agent has its browser for it. Call `release` when the turn ends, whatever happened. */
  lease(agentId: string): Promise<{ ok: boolean; release: () => void }>;
  /** One idle-stop pass at the clock's current time. */
  sweep(): Promise<void>;
  /** The sidecar was just in use without a turn (the owner handed it back): its idle time starts now (#635). */
  touch(agentId: string): void;
  /** Removes the agent's sidecar now (pause, browser switched off, laid off); waits for a start in progress. */
  remove(agentId: string): Promise<void>;
  /** The owner switched the browser off or on again: the sidecar goes, and a wrong_profile or no-room mark is forgotten. */
  reset(agentId: string): Promise<void>;
  /** The page's status for an agent with its browser on (contract AgentBrowserStatus, without "off"). */
  status(agentId: string): SidecarStatus;
  running(): string[];
}

export const BROWSER_MAX_DEFAULT = 10;
export const BROWSER_IDLE_MS_DEFAULT = 10 * 60_000;
export const BROWSER_READY_MS_DEFAULT = 20_000;
/** Memory counted per sidecar for the capacity rule (a Chromium uses roughly 300 to 700 MB). */
export const SIDECAR_MB = 1024;

export function createBrowserSidecars(d: {
  port: SidecarPort; clock: Clock;
  max?: number; idleMs?: number; readyMs?: number;
  /** An open live view, the owner holding control or a help request: the sidecar is in use even without a turn. */
  busy?: (agentId: string) => boolean;
  /** A start that left the browser off (fixed words; notice and audit, as #106); undefined after a clean start. */
  onOff?: (agentId: string, off: BrowserOff | undefined) => void;
  /** No room: told once per agent until its next successful start. */
  onNoCapacity?: (agentId: string) => void;
  onStatus?: (agentId: string) => void;
  /** The sidecar has started and answered: files saved before a crash can be picked up now (#568). */
  onReady?: (agentId: string) => void;
}): BrowserSidecars {
  const max = d.max ?? BROWSER_MAX_DEFAULT, idleMs = d.idleMs ?? BROWSER_IDLE_MS_DEFAULT, readyMs = d.readyMs ?? BROWSER_READY_MS_DEFAULT;
  type S = { running: boolean; leases: number; lastUsed: number; starting?: Promise<boolean>; removing?: Promise<void>; off?: "wrong_profile" | "start_failed" | "no_capacity"; told?: boolean };
  const all = new Map<string, S>();
  const of = (id: string) => { let s = all.get(id); if (!s) { s = { running: false, leases: 0, lastUsed: d.clock.now().getTime() }; all.set(id, s); } return s; };
  const set = (id: string, s: S, patch: Partial<S>) => { const before = statusOf(s); Object.assign(s, patch); if (statusOf(s) !== before) d.onStatus?.(id); };
  const statusOf = (s: S): SidecarStatus => s.off ?? (s.running ? "running" : "stopped");
  const isBusy = (id: string, s: S) => s.leases > 0 || s.starting !== undefined || (d.busy?.(id) ?? false);

  const removeNow = (id: string, s: S): Promise<void> => {
    if (s.removing) return s.removing;
    s.removing = (async () => {
      try { await d.port.removeBrowser(id); } catch (e) { console.error("browser sidecar removal failed:", e instanceof Error ? e.message : "unknown error"); }
      set(id, s, { running: false });
    })().finally(() => { s.removing = undefined; });
    return s.removing;
  };

  /** Room for one more: evicts the longest-idle sidecar that isn't busy until there is, or says there is none. */
  const makeRoom = async (forId: string): Promise<boolean> => {
    for (;;) {
      const up = [...all].filter(([id, s]) => id !== forId && (s.running || s.starting));
      const free = await d.port.freeMemoryMb().catch(() => undefined);
      const fits = up.length < max && (free === undefined || free >= SIDECAR_MB * (up.length + 1));
      if (fits) return true;
      const idle = up.filter(([id, s]) => s.running && !isBusy(id, s)).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (!idle) return false;
      await removeNow(idle[0], idle[1]);
    }
  };

  const ready = async (id: string): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), readyMs); });
    try {
      const st = await Promise.race([d.port.browserControl(id, { cmd: "state" }, readyMs).catch(() => undefined), late]);
      return st !== undefined && st !== null;
    } finally { clearTimeout(timer); }
  };

  const start = (id: string, s: S): Promise<boolean> => {
    if (s.starting) return s.starting;
    s.starting = (async () => {
      if (s.removing) await s.removing;
      if (!await makeRoom(id)) {
        const first = !s.told;
        set(id, s, { off: "no_capacity", told: true });
        if (first) d.onNoCapacity?.(id);
        return false;
      }
      try {
        await d.port.startBrowser(id);
      } catch (e) {
        const off = offOf(e);
        if (off) {
          set(id, s, { running: false, off: off.code === "wrong_profile" ? "wrong_profile" : "start_failed" });
          d.onOff?.(id, off);
          return false;
        }
        set(id, s, { running: false, off: "start_failed" });
        console.error("browser sidecar start failed:", e instanceof Error ? e.message : "unknown error");
        return false;
      }
      if (!await ready(id)) {
        await d.port.removeBrowser(id).catch(() => undefined);
        set(id, s, { running: false, off: "start_failed" });
        d.onOff?.(id, { code: "browser_start_failed", removal: "removed" });
        return false;
      }
      set(id, s, { running: true, off: undefined, told: false, lastUsed: d.clock.now().getTime() });
      d.onOff?.(id, undefined);
      d.onReady?.(id);
      return true;
    })().finally(() => { s.starting = undefined; });
    return s.starting;
  };

  return {
    async lease(id) {
      const s = of(id);
      s.leases++;
      let released = false;
      const release = () => { if (released) return; released = true; s.leases--; s.lastUsed = d.clock.now().getTime(); };
      // wrong_profile stays for this server run (no retry on every turn); a restart starts with a fresh map.
      if (s.off === "wrong_profile") return { ok: false, release };
      if (s.running && !s.removing) { s.lastUsed = d.clock.now().getTime(); return { ok: true, release }; }
      const ok = await start(id, s);
      return { ok, release };
    },
    async sweep() {
      const now = d.clock.now().getTime();
      for (const [id, s] of all) {
        if (!s.running) continue;
        // #635: busy counts as use. Without this, a sidecar the owner held for longer than idleMs was removed by the first pass
        // after the hand-back (idle counted from the help turn's end), and the sign-in they had just made went with it.
        if (isBusy(id, s)) { s.lastUsed = now; continue; }
        if (now - s.lastUsed >= idleMs) await removeNow(id, s);
      }
    },
    touch(id) { const s = all.get(id); if (s?.running) s.lastUsed = d.clock.now().getTime(); },
    async remove(id) {
      const s = all.get(id);
      if (!s) { await d.port.removeBrowser(id).catch(() => undefined); return; }
      if (s.starting) await s.starting;
      await removeNow(id, s);
      set(id, s, { off: s.off === "no_capacity" ? undefined : s.off });
    },
    async reset(id) {
      const s = all.get(id);
      if (s?.starting) await s.starting;
      // Like remove(): with no state here (never started by this manager, or after a server restart) the port is still told,
      // so anything kept for the old sidecar (the server's thumbnails) goes too.
      if (s) await removeNow(id, s); else await d.port.removeBrowser(id).catch(() => undefined);
      all.delete(id);
      d.onStatus?.(id);
    },
    status: (id) => { const s = all.get(id); return s ? statusOf(s) : "stopped"; },
    running: () => [...all].filter(([, s]) => s.running).map(([id]) => id),
  };
}
