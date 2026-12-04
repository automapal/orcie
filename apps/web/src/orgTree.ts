// The org chart's tree (web-ui-parity U3): You at the top, each agent under its manager.
// Adapted from the earlier Orcie web UI's renderOrg (D38), rewritten as a pure function so it can be tested.
//
// The manager and team come from AgentView.org (contract 51faa23): manager is another agent's id, "" for the owner.
// The server refuses self, unknown and looping managers, but the tree still reads them defensively: a missing,
// unknown, self or looping manager puts the agent directly under You, and the tree is always finite.

export interface OrgAgent {
  readonly id: string;
  readonly name: string;
  readonly role?: string;
  readonly profile?: { readonly role?: string };
  readonly org?: { readonly team?: unknown; readonly manager?: unknown };
}

export interface OrgNode<A extends OrgAgent = OrgAgent> {
  readonly agent: A;
  readonly team: string | undefined;
  readonly children: readonly OrgNode<A>[];
}

function text(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** The agent's manager as one of the given agents, by id. Never the agent itself. */
function managerOf<A extends OrgAgent>(a: A, byId: ReadonlyMap<string, A>): A | undefined {
  const m = text(a.org?.manager);
  if (m === undefined) return undefined;
  const hit = byId.get(m);
  return hit && hit.id !== a.id ? hit : undefined;
}

/** The top-level nodes under You. Agents keep their given order among siblings. */
export function buildOrgTree<A extends OrgAgent>(agents: readonly A[]): OrgNode<A>[] {
  const byId = new Map(agents.map((a) => [a.id, a]));

  // An agent inside a manager loop (A -> B -> A) is shown at the top, so the loop is cut and nothing hangs. An agent
  // whose manager is in a loop it is not part of stays under that manager.
  const parent = new Map<string, string>();
  for (const a of agents) {
    const m = managerOf(a, byId);
    if (!m) continue;
    const seen = new Set<string>([a.id]);
    let cur: A | undefined = m;
    let loops = false;
    while (cur) {
      if (seen.has(cur.id)) { loops = cur.id === a.id; break; }
      seen.add(cur.id);
      cur = managerOf(cur, byId);
    }
    if (!loops) parent.set(a.id, m.id);
  }

  const kids = new Map<string, A[]>();
  const roots: A[] = [];
  for (const a of agents) {
    const p = parent.get(a.id);
    if (p === undefined) roots.push(a);
    else (kids.get(p) ?? kids.set(p, []).get(p)!).push(a);
  }
  const placed = new Set<string>();
  const node = (a: A): OrgNode<A> => {
    placed.add(a.id);
    return { agent: a, team: text(a.org?.team), children: (kids.get(a.id) ?? []).filter((k) => !placed.has(k.id)).map(node) };
  };
  return roots.map(node);
}
