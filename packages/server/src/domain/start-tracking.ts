// GET /api/doctor: which agents' containers failed to start. Wraps AgentContainers so every start (ensure) and restart
// (recreate) records its outcome, wherever in the server it is called from; a later success, a halt or a lay-off clears it.
import type { AgentContainers } from "./agent-containers.js";

export interface StartTracking {
  readonly containers: AgentContainers;
  /** Agent ids whose last start or restart failed, oldest first. */
  failed(): string[];
}

export function trackStarts(inner: AgentContainers): StartTracking {
  const failed = new Set<string>();
  const watch = <T>(agentId: string, p: Promise<T>): Promise<T> =>
    p.then((v) => { failed.delete(agentId); return v; }, (e: unknown) => { failed.add(agentId); throw e; });
  const containers = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "ensure") return (agentId: string) => watch(agentId, target.ensure(agentId));
      if (prop === "recreate") return (agentId: string) => watch(agentId, target.recreate(agentId));
      if (prop === "retire" || prop === "halt") {
        return (agentId: string) => { failed.delete(agentId); return target[prop](agentId); };
      }
      const v: unknown = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { containers, failed: () => [...failed] };
}
