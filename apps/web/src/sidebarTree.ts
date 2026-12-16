// Owner request (2026-12-16): the sidebar's Agents section follows the org chart. It reuses the org chart's own tree
// (orgTree.ts: a missing, unknown, self or looping manager puts the agent at the top), so the two never disagree.
import { buildOrgTree, type OrgAgent, type OrgNode } from "./orgTree";

export interface SidebarTreeRow<A extends OrgAgent> {
  readonly agent: A;
  readonly depth: number;
  /** Ids of every agent above it, nearest first: collapsing any of them hides it. */
  readonly above: readonly string[];
  /** How many agents sit anywhere under it. */
  readonly under: number;
}

/** The agents in tree order: reports to the owner first, each agent's reports under it, by name within a level, `first` (HR) leading the top. */
export function sidebarTree<A extends OrgAgent>(agents: readonly A[], first?: string): SidebarTreeRow<A>[] {
  const sorted = [...agents].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
  const roots = buildOrgTree(sorted);
  const lead = first === undefined ? -1 : roots.findIndex((n) => n.agent.id === first);
  if (lead > 0) roots.unshift(...roots.splice(lead, 1));
  const out: SidebarTreeRow<A>[] = [];
  const size = (n: OrgNode<A>): number => n.children.reduce((s, k) => s + 1 + size(k), 0);
  const walk = (n: OrgNode<A>, depth: number, above: readonly string[]) => {
    out.push({ agent: n.agent, depth, above, under: size(n) });
    for (const k of n.children) walk(k, depth + 1, [n.agent.id, ...above]);
  };
  for (const r of roots) walk(r, 0, []);
  return out;
}

/** The per-manager collapse key, kept with the sidebar's section toggles in this browser. */
export const orgCollapseKey = (agentId: string) => `org:${agentId}`;
