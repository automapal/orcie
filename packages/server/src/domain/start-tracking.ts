// GET /api/doctor: which agents' containers failed to start. Wraps AgentContainers so every start (ensure) and restart
// (recreate) records its outcome, wherever in the server it is called from; a later success, a halt or a lay-off clears it.
// D121 head 4: it also keeps the host block's part (Docker Desktop): a start still running is "waiting for host block", and a
// start that failed with host_block_failed or host_reachable says which, so doctor and `orcie status` can name it.
import type { AgentContainers } from "./agent-containers.js";

/** Where an agent's host block stands, when it isn't simply done. */
export type HostBlockState = "waiting" | "failed" | "reachable";

export interface StartTracking {
  readonly containers: AgentContainers;
  /** Agent ids whose last start or restart failed, oldest first. */
  failed(): string[];
  /** D121: agents not (yet) blocked from the host: a start in progress, or one the host block failed or found the host reachable. */
  hostBlock(agentId: string): HostBlockState | undefined;
}

const codeOf = (e: unknown): unknown => (e && typeof e === "object" ? (e as { code?: unknown }).code : undefined);

export function trackStarts(inner: AgentContainers): StartTracking {
  const failed = new Set<string>();
  const why = new Map<string, "failed" | "reachable">();
  const running = new Map<string, number>(); // starts in flight per agent
  const done = (agentId: string) => { const n = (running.get(agentId) ?? 1) - 1; if (n > 0) running.set(agentId, n); else running.delete(agentId); };
  const watch = <T>(agentId: string, p: Promise<T>): Promise<T> => {
    running.set(agentId, (running.get(agentId) ?? 0) + 1);
    return p.then((v) => { done(agentId); failed.delete(agentId); why.delete(agentId); return v; }, (e: unknown) => {
      done(agentId); failed.add(agentId);
      const c = codeOf(e);
      if (c === "host_reachable") why.set(agentId, "reachable"); else if (c === "host_block_failed") why.set(agentId, "failed"); else why.delete(agentId);
      throw e;
    });
  };
  const containers = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "ensure") return (agentId: string) => watch(agentId, target.ensure(agentId));
      if (prop === "recreate") return (agentId: string) => watch(agentId, target.recreate(agentId));
      if (prop === "retire" || prop === "halt") {
        return (agentId: string) => { failed.delete(agentId); why.delete(agentId); return target[prop](agentId); };
      }
      const v: unknown = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return {
    containers, failed: () => [...failed],
    hostBlock: (agentId) => why.get(agentId) ?? (running.has(agentId) ? "waiting" : undefined),
  };
}
