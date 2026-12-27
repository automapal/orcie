// Owner request (2026-12-16, widened): every place that lists agents shows the org chart's hierarchy. One component for it:
// indent by manager, a fold per manager kept in this browser, names sorted within a level (sidebarTree, on the org chart's own
// buildOrgTree, so a missing, archived or looping manager puts the agent at the top level, as D126 says).
// D125: a person can manage agents. `withPeople` adds them as nodes, and the agents that name them as `managerPerson` hang under them.
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./Icons";
import { useT } from "./i18n";
import type { OrgAgent } from "./orgTree";
import { sidebarTree } from "./sidebarTree";

/** The fold button on a manager's row: the arrow, and the whole left edge (indent included) as its hit area. Folded, its name
 * also says how many unread messages the fold hides: the dot alone told only sighted owners (a11y pass #232). */
export function OrgToggle({ open, under, name, unreadUnder = 0, agentId, controls, onToggle }: {
  open: boolean; under: number; name: string; unreadUnder?: number; agentId?: string | undefined;
  /** #455 [automapal-orcie-fe-4]: the id of the list of reports it shows, while open (a folded list isn't in the page). */
  controls?: string | undefined; onToggle: () => void;
}) {
  const tr = useT();
  return (
    <button type="button" className="tree-toggle" data-testid="org-toggle" data-agent={agentId} aria-expanded={open}
      aria-controls={open ? controls : undefined} aria-label={tr(open ? "orgtree.hide" : "orgtree.show", { count: under, name }) + (!open && unreadUnder > 0 ? tr("orgtree.unreadHidden", { count: unreadUnder }) : "")}
      title={open ? tr("orgtree.hideTitle") : tr("orgtree.showTitle", { count: under })} onClick={onToggle}>
      <Icon name="caret" />
      {!open && unreadUnder > 0 ? <span className="tree-unread" data-testid="org-hidden-unread" aria-hidden="true" /> : null}
    </button>
  );
}

/** The indent of a row at this depth, as the CSS variable the toggle and the spacer read. */
export const treeIndent = (depth: number): CSSProperties | undefined =>
  depth > 0 ? ({ "--tree-indent": `${Math.min(depth, 6) * 14}px` } as CSSProperties) : undefined;

// The lists' folds, apart from the sidebar's (which keeps them with its section toggles): "<scope>:<id>" -> folded.
const FOLDS_KEY = "orcie.orgtree.folds";
function readFolds(): Record<string, boolean> {
  try { const v: unknown = JSON.parse(window.localStorage.getItem(FOLDS_KEY) ?? "{}"); return v && typeof v === "object" ? v as Record<string, boolean> : {}; } catch { return {}; }
}
function writeFolds(v: Record<string, boolean>) {
  try { window.localStorage.setItem(FOLDS_KEY, JSON.stringify(v)); } catch { /* storage may be unavailable */ }
}

/** A person who manages agents (D125). Their node id is `person:<id>`, so it can't clash with an agent's. */
export interface OrgPerson { readonly id: string; readonly name: string }
export type OrgItem<A extends OrgAgent> = { readonly kind: "agent"; readonly id: string; readonly name: string; readonly agent: A; readonly org: { readonly manager: string } }
  | { readonly kind: "person"; readonly id: string; readonly name: string; readonly person: OrgPerson; readonly org: { readonly manager: string } };

const managerOf = (a: OrgAgent): string => { const m = a.org?.manager; return typeof m === "string" ? m : ""; };
const managerPersonOf = (a: OrgAgent): string => { const m = (a.org as { managerPerson?: unknown } | undefined)?.managerPerson; return typeof m === "string" ? m : ""; };

/** The agents, and any people who manage some of them, as tree items: an agent with `managerPerson` hangs under that person. */
export function withPeople<A extends OrgAgent>(agents: readonly A[], people: readonly OrgPerson[] = []): OrgItem<A>[] {
  const known = new Set(people.map((p) => p.id));
  const used = new Set(agents.map(managerPersonOf).filter((id) => known.has(id)));
  return [
    ...people.filter((p) => used.has(p.id)).map((p): OrgItem<A> => ({ kind: "person", id: `person:${p.id}`, name: p.name, person: p, org: { manager: "" } })),
    ...agents.map((a): OrgItem<A> => {
      const p = managerPersonOf(a);
      return { kind: "agent", id: a.id, name: a.name, agent: a, org: { manager: p && known.has(p) ? `person:${p}` : managerOf(a) } };
    }),
  ];
}

/**
 * A list of agents (and the people who manage them) as the org tree. `scope` names the list for its folds, which stay in this
 * browser. While `filtering` (a search has text), or for an item in `keepOpen`, a fold hides nothing: a fold never hides
 * what the owner is looking for. `renderItem` draws the row's own content (a checkbox, a button), as plain text only.
 */
export function OrgTreeList<A extends OrgAgent>({ items, scope, renderItem, filtering = false, keepOpen, className, testId, labelledBy, id }: {
  items: readonly OrgItem<A>[];
  scope: string;
  renderItem: (item: OrgItem<A>) => ReactNode;
  filtering?: boolean;
  keepOpen?: ReadonlySet<string> | undefined;
  className?: string | undefined;
  testId?: string | undefined;
  /** The id of the heading that names the list, for screen readers. */
  labelledBy?: string | undefined;
  /** The list's id, for a filter box that controls it (aria-controls). */
  id?: string | undefined;
}) {
  const [folds, setFolds] = useState<Record<string, boolean>>(readFolds);
  const uid = useId();
  const subId = (agentId: string) => `${uid}-sub-${agentId}`;
  const key = (id: string) => `${scope}:${id}`;
  const rows = sidebarTree(items);
  const anyManager = rows.some((r) => r.under > 0);
  const open = new Set<string>();
  for (const r of rows) if (keepOpen?.has(r.agent.id)) for (const id of [r.agent.id, ...r.above]) open.add(id);
  const shown = rows.filter((r) => filtering || open.has(r.agent.id) || !r.above.some((id) => folds[key(id)]));
  const flip = (id: string) => setFolds(() => { const next = { ...readFolds(), [key(id)]: !folds[key(id)] }; writeFolds(next); return next; });
  // a11y pass #344 [automapal-orcie-fe-2]: the indent was the only sign of who reports to whom, so a screen reader heard one flat
  // list (WCAG 1.3.1). Each manager's reports are now a list inside its item, so "list, nesting level 2" says the same thing.
  // A shown row's manager is always shown too (a fold opens for a kept-open row's managers), so the rows nest by `above[0]`.
  const kids = new Map<string, typeof shown>();
  for (const r of shown) { const up = r.above[0] ?? ""; kids.set(up, [...(kids.get(up) ?? []), r]); }
  const branch = (up: string): ReactNode => (kids.get(up) ?? []).map((r) => {
    const sub = kids.get(r.agent.id);
    return (
      <li key={r.agent.id} className="tree-li" data-depth={r.depth} data-kind={r.agent.kind} style={treeIndent(r.depth)}>
        <div className="tree-row">
          {r.under > 0 && !filtering
            ? <OrgToggle open={!folds[key(r.agent.id)]} under={r.under} name={r.agent.name} agentId={r.agent.id} controls={sub ? subId(r.agent.id) : undefined} onToggle={() => flip(r.agent.id)} />
            : anyManager || r.depth > 0 ? <span className="tree-spacer" aria-hidden="true" /> : null}
          <div className="tree-item">{renderItem(r.agent)}</div>
        </div>
        {sub ? <ul className="tree-sub" id={subId(r.agent.id)}>{branch(r.agent.id)}</ul> : null}
      </li>
    );
  });
  return (
    <ul className={`org-tree-list${className ? ` ${className}` : ""}`} id={id} data-testid={testId} aria-labelledby={labelledBy}>
      {branch("")}
    </ul>
  );
}

/**
 * A <select> can't hold a tree or a fold, so its options come in the tree's order with each one indented by depth (non-breaking
 * spaces, as plain text): the same order and nesting as everywhere else.
 */
export function orgOptions<A extends OrgAgent>(agents: readonly A[]): { readonly agent: A; readonly depth: number; readonly label: string }[] {
  return sidebarTree(agents).map((r) => ({ agent: r.agent, depth: r.depth, label: `${"\u00a0\u00a0\u00a0".repeat(Math.min(r.depth, 6))}${r.agent.name}` }));
}
