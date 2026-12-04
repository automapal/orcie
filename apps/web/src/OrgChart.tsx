// The org chart page (web-ui-parity U3). Layout and wording adapted from the earlier Orcie web UI (D38): plain JSX,
// CSS classes only (no inline styles, no innerHTML), so it stays within the CSP.
import { Avatar } from "./Avatar";
import { buildOrgTree, type OrgAgent, type OrgNode } from "./orgTree";
import { uiStatus } from "./status";

export interface OrgChartAgent extends OrgAgent {
  readonly status: string;
  readonly dmId: string;
  readonly workingIn?: readonly string[];
}

function Node({ node, onOpen }: { node: OrgNode<OrgChartAgent>; onOpen: (dmId: string) => void }) {
  const a = node.agent;
  const status = a.workingIn && a.workingIn.length > 0 ? "working" : uiStatus(a.status);
  const sub = [a.profile?.role, node.team ? `team ${node.team}` : undefined].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" className="onode" data-testid="org-node" data-id={a.id} onClick={() => onOpen(a.dmId)}
        title={`Open your direct message with ${a.name}`}>
        <Avatar name={a.name} size="sm" status={status} />
        <span className="onode-text">
          <b>{a.name}</b>
          {sub ? <small>{sub}</small> : null}
          {a.role === "hr" ? <span className="onode-tag" data-testid="org-tag">HR</span> : null}
        </span>
      </button>
      {node.children.length > 0 ? (
        <ul>{node.children.map((c) => <Node key={c.agent.id} node={c} onOpen={onOpen} />)}</ul>
      ) : null}
    </li>
  );
}

export function OrgChart({ agents, onOpen, onBack }: { agents: readonly OrgChartAgent[]; onOpen: (dmId: string) => void; onBack?: () => void }) {
  // HR first, like the sidebar; everyone else keeps the server's order.
  const roots = buildOrgTree([...agents.filter((a) => a.role === "hr"), ...agents.filter((a) => a.role !== "hr")]);
  return (
    <section className="admin org-page" data-testid="org-chart" aria-label="Org chart">
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
        Org chart
      </h1>
      <p className="admin-note" data-testid="org-sub">
        {agents.length === 0
          ? "No agents yet."
          : "Who reports to whom. Set an agent's manager and team in its profile. Click an agent to open its direct message."}
      </p>
      <div className="org">
        <ul>
          <li>
            <div className="onode onode-you" data-testid="org-you">
              <Avatar name="You" size="sm" />
              <span className="onode-text"><b>You</b><small>{agents.length} {agents.length === 1 ? "agent" : "agents"}</small></span>
            </div>
            {roots.length > 0 ? <ul>{roots.map((n) => <Node key={n.agent.id} node={n} onOpen={onOpen} />)}</ul> : null}
          </li>
        </ul>
      </div>
    </section>
  );
}
