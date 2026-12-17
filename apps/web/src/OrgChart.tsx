// The org chart page (web-ui-parity U3). Layout and wording adapted from the earlier Orcie web UI (D38): plain JSX,
// CSS classes only (no inline styles, no innerHTML), so it stays within the CSP. The owner sets an agent's team,
// manager and responsibilities with Edit on its card (PATCH /api/agents/:id {org}).
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, type ManagerConfirmView } from "./api";
import { Avatar } from "./Avatar";
import { ORG_LIMITS, type AgentOrg } from "./contract";
import { buildOrgTree, type OrgAgent, type OrgNode } from "./orgTree";
import { uiStatus } from "./status";
import { forbiddenText } from "./notEncrypted";

export interface OrgChartAgent extends OrgAgent {
  readonly status: string;
  readonly dmId: string;
  readonly workingIn?: readonly string[];
  readonly org?: { readonly team?: unknown; readonly manager?: unknown; readonly responsibilities?: unknown; readonly managerPerson?: unknown };
  readonly kind?: string;
  readonly host?: unknown;
  readonly sharedRooms?: false;
  /** D125: a person node on the chart (an approved member who manages agents), not an agent. */
  readonly person?: true;
}
/** D125: an approved member the owner may pick as an agent's manager. */
export interface OrgPerson { readonly id: string; readonly name: string }

/** `confirmAgents`: D125, the ids the owner confirmed from a 409 `manager_confirm`. */
type SaveOrg = (agentId: string, org: Partial<AgentOrg>, confirmAgents?: readonly string[]) => Promise<void>;
const PERSON = "person:";
/** D125: who may report to a person: a worker agent that isn't HR, on this Mac, external, or kept out of shared rooms. */
// Only a container agent: kind is the server's word for "external" or "host" (QA: a stray host field alone must not decide it).
export const personManageable = (a: OrgChartAgent) => a.role !== "hr" && (a.kind === undefined || a.kind === "container") && a.host === undefined && a.sharedRooms !== false;

const chars = (s: string) => [...s].length;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Text for a refused save, written here; the server's words are never shown. */
export function orgErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_manager") return "That manager can't be used. Pick another agent, and not one that reports to this agent.";
    if (e.code === "bad_manager_person") return "That person can't manage this agent. Only an approved member can, and not of HR, an agent on this Mac, an external agent or one kept out of shared rooms.";
    if (e.status === 400) return "The server did not accept that. Team can be up to 60 characters and responsibilities 1,000.";
    if (e.status === 404) return "That agent was not found.";
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return "Could not save. Try again.";
}

/** Everyone under `id`, so the manager list never offers a choice the server would refuse as a loop. */
function reportsOf(agents: readonly OrgChartAgent[], id: string): Set<string> {
  const out = new Set<string>();
  const walk = (m: string) => { for (const a of agents) if (str(a.org?.manager) === m && !out.has(a.id)) { out.add(a.id); walk(a.id); } };
  walk(id);
  return out;
}

/** D125: what saving a person as manager (or a move into a managed chain) gives each person, for the owner to confirm. */
function ConfirmManagers({ confirm, people, busy, onConfirm, onCancel }: {
  confirm: ManagerConfirmView; people: readonly OrgPerson[]; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const nameOf = (pid: string) => people.find((p) => p.id === pid)?.name ?? "A person";
  const agentName = (id: string) => confirm.agents.find((a) => a.id === id)?.name ?? "an agent";
  const who = confirm.gains.length > 0 ? confirm.gains.map((g) => nameOf(g.personId)) : [];
  return (
    <div className="confirm-card" role="alert" data-testid="org-confirm">
      <p>{who.length > 0 ? `${who.join(", ")} will manage` : "This change lets a person manage"} {confirm.agents.length === 1 ? "this agent" : `these ${confirm.agents.length} agents`}. A manager can message them and add them to rooms they're in, and each of these agents knows what you've told it in your direct messages.</p>
      <ul className="org-confirm-list" data-testid="org-confirm-agents">{confirm.agents.map((a) => <li key={a.id}>{a.name}</li>)}</ul>
      {confirm.moves.length > 0 ? <p data-testid="org-confirm-moves">{confirm.moves.map((m) => `${agentName(m.id)} stops being managed by ${nameOf(m.from)}`).join("; ")}.</p> : null}
      <div className="modal-actions">
        <button type="button" data-testid="org-confirm-no" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="button" className="primary" data-testid="org-confirm-yes" onClick={onConfirm} disabled={busy}>{busy ? "Saving…" : "Confirm and save"}</button>
      </div>
    </div>
  );
}

function OrgForm({ agent, agents, people, onSave, onDone }: { agent: OrgChartAgent; agents: readonly OrgChartAgent[]; people: readonly OrgPerson[]; onSave: SaveOrg; onDone: () => void }) {
  const mp = str(agent.org?.managerPerson);
  const was = { team: str(agent.org?.team), manager: mp ? `${PERSON}${mp}` : str(agent.org?.manager), responsibilities: str(agent.org?.responsibilities) };
  const [confirm, setConfirm] = useState<{ view: ManagerConfirmView; change: Partial<AgentOrg> } | undefined>(undefined);
  const [team, setTeam] = useState(was.team);
  const [manager, setManager] = useState(was.manager);
  const [resp, setResp] = useState(was.responsibilities);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const first = useRef<HTMLSelectElement>(null);
  const below = reportsOf(agents, agent.id);
  const choices = agents.filter((a) => a.id !== agent.id && !below.has(a.id));
  const offerPeople = personManageable(agent) && people.length > 0;
  // Teams already in use, offered as suggestions so the same team is not typed three ways.
  const teams = [...new Set(agents.map((a) => str(a.org?.team).trim()).filter(Boolean))].sort();
  const tooLong = chars(team) > ORG_LIMITS.team || chars(resp) > ORG_LIMITS.responsibilities;
  const changed = team !== was.team || manager !== was.manager || resp !== was.responsibilities;
  const done = useRef(onDone); done.current = onDone;
  const busy = useRef(saving); busy.current = saving;
  useEffect(() => {
    first.current?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy.current) done.current(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (tooLong || saving) return;
    const change: { -readonly [K in keyof AgentOrg]?: string } = {};
    if (team !== was.team) change.team = team;
    // D125: a person is sent as `managerPerson`; the server clears `manager` (and the other way round).
    if (manager !== was.manager) { if (manager.startsWith(PERSON)) change.managerPerson = manager.slice(PERSON.length); else change.manager = manager; }
    if (resp !== was.responsibilities) change.responsibilities = resp;
    if (Object.keys(change).length === 0) { onDone(); return; }
    setSaving(true); setError(undefined);
    try { await onSave(agent.id, change); onDone(); } catch (err) {
      if (err instanceof ApiError && err.code === "manager_confirm" && err.extra?.confirm) { setConfirm({ view: err.extra.confirm, change }); setSaving(false); return; }
      setError(orgErrorText(err)); setSaving(false);
    }
  }
  async function confirmed() {
    if (!confirm || saving) return;
    setSaving(true); setError(undefined);
    try { await onSave(agent.id, confirm.change, confirm.view.agents.map((a) => a.id)); onDone(); } catch (err) {
      // The chart changed in between: the server sends the new list to confirm.
      if (err instanceof ApiError && err.code === "manager_confirm" && err.extra?.confirm) { setConfirm({ view: err.extra.confirm, change: confirm.change }); setSaving(false); return; }
      setConfirm(undefined); setError(orgErrorText(err)); setSaving(false);
    }
  }
  // A counter shows only near the limit, so an empty field is not a row of "0/60"s.
  const count = (n: number, max: number) => n >= max * 0.8 ? <small className={n > max ? "count over" : "count"}>{n}/{max}</small> : null;
  const titleId = `org-title-${agent.id}`;
  return (
    <div className="modal-backdrop" data-testid="org-dialog" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onDone(); }}>
      <form className="modal org-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="org-form" onSubmit={(e) => void submit(e)}>
        <div className="org-modal-head">
          <Avatar name={agent.name} />
          <div>
            <h2 id={titleId}>{agent.name}</h2>
            <p>Where it sits in your organisation. All optional.</p>
          </div>
        </div>
        <label>Reports to
          <select ref={first} data-testid="org-manager" value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">You</option>
            {offerPeople ? (
              <optgroup label="People">{people.map((p) => <option key={p.id} value={`${PERSON}${p.id}`}>{p.name}</option>)}</optgroup>
            ) : null}
            {offerPeople ? <optgroup label="Agents">{choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>
              : choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <span className="field-hint">{manager.startsWith(PERSON) ? "That person manages this agent and every agent under it." : "Its card moves under this agent on the chart."}</span>
        </label>
        <label>Team
          <input data-testid="org-team" value={team} onChange={(e) => setTeam(e.target.value)} placeholder="e.g. Engineering" list={teams.length > 0 ? `${titleId}-teams` : undefined} autoComplete="off" />
          {teams.length > 0 ? <datalist id={`${titleId}-teams`}>{teams.map((t) => <option key={t} value={t} />)}</datalist> : null}
          {count(chars(team), ORG_LIMITS.team)}
        </label>
        <label>Responsibilities
          <textarea data-testid="org-responsibilities" rows={3} value={resp} onChange={(e) => setResp(e.target.value)} placeholder="e.g. Owns the website and its releases." />
          {count(chars(resp), ORG_LIMITS.responsibilities)}
        </label>
        {error ? <p className="error" role="alert" data-testid="org-error">{error}</p> : null}
        {confirm ? <ConfirmManagers confirm={confirm.view} people={people} busy={saving} onConfirm={() => void confirmed()} onCancel={() => setConfirm(undefined)} /> : null}
        {confirm ? null : <div className="modal-actions">
          <button type="button" data-testid="org-cancel" onClick={onDone} disabled={saving}>Cancel</button>
          <button type="submit" className="primary" data-testid="org-save" disabled={tooLong || saving || !changed} title={!changed ? "Nothing changed yet" : undefined}>{saving ? "Saving…" : "Save"}</button>
        </div>}
      </form>
    </div>
  );
}

type MenuFor = (a: OrgChartAgent) => ReactNode;

function Node({ node, onOpen, onEdit, menuFor }: { node: OrgNode<OrgChartAgent>; onOpen: (dmId: string) => void; onEdit?: ((id: string) => void) | undefined; menuFor?: MenuFor | undefined }) {
  const a = node.agent;
  if (a.person) {
    const size = (n: OrgNode<OrgChartAgent>): number => n.children.reduce((t, k) => t + 1 + size(k), 0);
    const all = size(node);
    // D125: a person who manages agents; their agents hang under them. Not a DM: people are reached from People.
    return (
      <li>
        <span className="onode-card">
          <span className="onode onode-person" data-testid="org-person" data-id={a.id.slice(PERSON.length)}>
            <Avatar name={a.name} size="sm" />
            <span className="onode-text"><b>{a.name}</b><small>person · manages {all === 1 ? "1 agent" : `${all} agents`}</small></span>
          </span>
        </span>
        {node.children.length > 0 ? <ul>{node.children.map((c) => <Node key={c.agent.id} node={c} onOpen={onOpen} onEdit={onEdit} menuFor={menuFor} />)}</ul> : null}
      </li>
    );
  }
  const status = a.workingIn && a.workingIn.length > 0 ? "working" : uiStatus(a.status);
  const sub = [a.profile?.role, node.team ? `team ${node.team}` : undefined].filter(Boolean).join(" · ");
  const resp = str(a.org?.responsibilities);
  return (
    <li>
      <span className="onode-card">
        <button type="button" className="onode" data-testid="org-node" data-id={a.id} onClick={() => onOpen(a.dmId)}
          title={resp || `Open your direct message with ${a.name}`}>
          <Avatar name={a.name} size="sm" status={status} />
          <span className="onode-text">
            <b>{a.name}</b>
            {sub ? <small>{sub}</small> : null}
            {a.role === "hr" ? <span className="onode-tag" data-testid="org-tag">HR</span> : null}
          </span>
        </button>
        {onEdit || menuFor ? (
          <span className="onode-actions">
            {onEdit ? <button type="button" className="onode-edit" data-testid="org-edit" aria-label={`Edit ${a.name}'s team and manager`} onClick={() => onEdit(a.id)}>Edit</button> : null}
            {menuFor ? menuFor(a) : null}
          </span>
        ) : null}
      </span>
      {node.children.length > 0 ? (
        <ul>{node.children.map((c) => <Node key={c.agent.id} node={c} onOpen={onOpen} onEdit={onEdit} menuFor={menuFor} />)}</ul>
      ) : null}
    </li>
  );
}

export function OrgChart({ agents, people = [], onOpen, onBack, onSave, menuFor }: {
  agents: readonly OrgChartAgent[]; onOpen: (dmId: string) => void; onBack?: () => void;
  /** D125, owner only: approved members, offered as managers and shown on the chart over the agents they manage. */
  people?: readonly OrgPerson[];
  /** Owner only: save an agent's org fields. Without it the chart is read-only. */
  onSave?: SaveOrg | undefined;
  /** Owner only: the agent menu (U4) on each card. */
  menuFor?: MenuFor | undefined;
}) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  // HR first, like the sidebar; everyone else keeps the server's order.
  // D125: an agent that reports to a person hangs under that person's node; a person nobody reports to isn't drawn.
  const known = new Set(people.map((p) => p.id));
  const mpOf = (a: OrgChartAgent) => { const m = str(a.org?.managerPerson); return m && known.has(m) ? m : ""; };
  const placed = agents.map((a) => (mpOf(a) ? { ...a, org: { ...a.org, manager: `${PERSON}${mpOf(a)}` } } : a));
  const managers = people.filter((p) => agents.some((a) => mpOf(a) === p.id))
    .map((p): OrgChartAgent => ({ id: `${PERSON}${p.id}`, name: p.name, status: "", dmId: "", person: true }));
  const roots = buildOrgTree([...placed.filter((a) => a.role === "hr"), ...managers, ...placed.filter((a) => a.role !== "hr")]);
  const target = editing ? agents.find((a) => a.id === editing) : undefined;
  return (
    <section className="admin org-page" data-testid="org-chart" aria-label="Org chart">
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
        Org chart
      </h1>
      <p className={agents.length === 0 ? "admin-note" : "admin-sub page-lead"} data-testid="org-sub">
        {agents.length === 0
          ? "No agents yet."
          : onSave
            ? "Who reports to whom. Use Edit on a card to set its team, manager and responsibilities. Click an agent to open its direct message."
            : "Who reports to whom. Click an agent to open its direct message."}
      </p>
      {target && onSave ? <OrgForm key={target.id} agent={target} agents={agents} people={people} onSave={onSave} onDone={() => setEditing(undefined)} /> : null}
      <div className="org">
        <ul>
          <li>
            <div className="onode onode-you" data-testid="org-you">
              <Avatar name="You" size="sm" />
              <span className="onode-text"><b>You</b><small>{agents.length} {agents.length === 1 ? "agent" : "agents"}</small></span>
            </div>
            {roots.length > 0 ? <ul>{roots.map((n) => <Node key={n.agent.id} node={n} onOpen={onOpen} onEdit={onSave ? setEditing : undefined} menuFor={menuFor} />)}</ul> : null}
          </li>
        </ul>
      </div>
    </section>
  );
}
