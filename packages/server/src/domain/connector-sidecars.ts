// #642 slice 3 (design docs/design/agent-skills-mcp.md §2.2 and §6, lead #219). Author: [automapal-orcie-be-2]
//
// An agent's connector sidecar runs its local (stdio) MCP servers. Like the browser sidecar (D62) it starts per turn, not with
// the agent, and is removed once it has been idle for `idleMs`.
//
// - A turn that has stdio connectors leases the sidecar for its length. Turns that arrive together share one start.
// - The sidecar is started again when the pinned servers or their vault values change (the fingerprint): the runtime then
//   compares its HMAC label and recreates the container. The fingerprint is kept here only as a SHA-256.
// - If the start fails, the turn goes on without the stdio tools and the agent is told why once, until the next good start.
import { createHash } from "node:crypto";
import type { Clock } from "../ports.js";

/** What the manager needs from the containers (AgentContainers implements these). */
export interface ConnectorSidecarPort {
  startConnectors(agentId: string, fingerprint: Readonly<Record<string, string>>): Promise<void>;
  removeConnectors(agentId: string): Promise<void>;
}

export interface ConnectorLease {
  readonly ok: boolean;
  readonly release: () => void;
  /** Set once after a failed start (until the next good one): the words the agent is told. */
  readonly note?: string;
}

export interface ConnectorSidecars {
  /** For one turn: whether the agent's stdio connectors can run. Call `release` when the turn ends, whatever happened. */
  lease(agentId: string, fingerprint: Readonly<Record<string, string>>): Promise<ConnectorLease>;
  /** One idle-stop pass at the clock's current time. */
  sweep(): Promise<void>;
  /** Removes the sidecar now (laid off, connectors removed); waits for a start in progress. */
  remove(agentId: string): Promise<void>;
  running(): string[];
}

export const CONNECTORS_IDLE_MS_DEFAULT = 10 * 60_000;
export const CONNECTORS_FAILED_NOTE = "Your local connectors are not available in this turn: their sidecar could not start. Their tools are left out; tell the owner if you need them.";

const hashOf = (fp: Readonly<Record<string, string>>) =>
  createHash("sha256").update(JSON.stringify(Object.keys(fp).sort().map((k) => [k, fp[k]]))).digest("hex");

export function createConnectorSidecars(d: { port: ConnectorSidecarPort; clock: Clock; idleMs?: number }): ConnectorSidecars {
  const idleMs = d.idleMs ?? CONNECTORS_IDLE_MS_DEFAULT;
  type S = { running: boolean; leases: number; lastUsed: number; hash?: string; starting?: Promise<boolean>; startingHash?: string; removing?: Promise<void>; told: boolean };
  const all = new Map<string, S>();
  const now = () => d.clock.now().getTime();
  const of = (id: string) => { let s = all.get(id); if (!s) { s = { running: false, leases: 0, lastUsed: now(), told: false }; all.set(id, s); } return s; };

  const removeNow = (id: string, s: S): Promise<void> => {
    if (s.removing) return s.removing;
    s.removing = (async () => {
      try { await d.port.removeConnectors(id); } catch (e) { console.error("connector sidecar removal failed:", e instanceof Error ? e.message : "unknown error"); }
      s.running = false; s.hash = undefined;
    })().finally(() => { s.removing = undefined; });
    return s.removing;
  };

  const start = (id: string, s: S, fp: Readonly<Record<string, string>>, hash: string): Promise<boolean> => {
    if (s.starting && s.startingHash === hash) return s.starting;
    const before = s.starting;
    const p: Promise<boolean> = (async () => {
      if (before) await before.catch(() => false);
      if (s.removing) await s.removing;
      try {
        await d.port.startConnectors(id, fp);
      } catch (e) {
        s.running = false; s.hash = undefined;
        console.error("connector sidecar start failed:", e instanceof Error ? e.message : "unknown error");
        return false;
      }
      s.running = true; s.hash = hash; s.told = false; s.lastUsed = now();
      return true;
    })().finally(() => { if (s.starting === p) { s.starting = undefined; s.startingHash = undefined; } });
    s.starting = p; s.startingHash = hash;
    return p;
  };

  return {
    async lease(id, fp) {
      const s = of(id);
      s.leases++;
      let released = false;
      const release = () => { if (released) return; released = true; s.leases--; s.lastUsed = now(); };
      const hash = hashOf(fp);
      if (s.running && !s.removing && !s.starting && s.hash === hash) { s.lastUsed = now(); return { ok: true, release }; }
      const ok = await start(id, s, fp, hash);
      if (ok) return { ok, release };
      if (s.told) return { ok, release };
      s.told = true;
      return { ok, release, note: CONNECTORS_FAILED_NOTE };
    },
    async sweep() {
      const t = now();
      for (const [id, s] of all) {
        if (!s.running || s.starting) continue;
        if (s.leases > 0) { s.lastUsed = t; continue; }
        if (t - s.lastUsed >= idleMs) await removeNow(id, s);
      }
    },
    async remove(id) {
      const s = all.get(id);
      if (!s) { await d.port.removeConnectors(id).catch(() => undefined); return; }
      if (s.starting) await s.starting.catch(() => false);
      await removeNow(id, s);
      all.delete(id);
    },
    running: () => [...all].filter(([, s]) => s.running).map(([id]) => id),
  };
}
