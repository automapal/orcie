// The org chart page (web-ui-parity U3). Layout and wording adapted from the earlier Orcie web UI (D38): plain JSX,
// CSS classes only (no inline styles, no innerHTML), so it stays within the CSP. The owner sets an agent's team,
// manager and responsibilities with Edit on its card (PATCH /api/agents/:id {org}).
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { ApiError, type ManagerConfirmView, type ScopeConfirmView } from "./api";
import { ScopeConfirm, scopeConfirmOfError, scopeIds } from "./ScopeConfirm";
import { Avatar } from "./Avatar";
import { ORG_LIMITS, type AgentOrg } from "./contract";
import { buildOrgTree, type OrgAgent, type OrgNode } from "./orgTree";
import { uiStatus } from "./status";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { trapTab, useReturnFocus } from "./modalFocus";
import { useFocusAfter } from "./focusAfter";
import { sameWord } from "./sameWord";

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
// D153: `confirmScope` is the scope_confirm ids; a move may need both confirms (manager_confirm is asked first).
type SaveOrg = (agentId: string, org: Partial<AgentOrg>, confirmAgents?: readonly string[], confirmScope?: readonly string[]) => Promise<void>;
const PERSON = "person:";
/** D125: who may report to a person: a worker agent that isn't HR, on this Mac, external, or kept out of shared rooms. */
// Only a container agent: kind is the server's word for "external" or "host" (QA: a stray host field alone must not decide it).
export const personManageable = (a: OrgChartAgent) => a.role !== "hr" && (a.kind === undefined || a.kind === "container") && a.host === undefined && a.sharedRooms !== false;

const chars = (s: string) => [...s].length;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Text for a refused save, written here; the server's words are never shown. */
export function orgErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_manager") return t("org.err.badManager");
    if (e.code === "bad_manager_person") return t("org.err.badManagerPerson");
    if (e.status === 400) return t("org.err.bad", { team: ORG_LIMITS.team, responsibilities: ORG_LIMITS.responsibilities.toLocaleString("en") });
    if (e.status === 404) return t("org.err.notFound");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return t("org.err.save");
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
  const tr = useT();
  const nameOf = (pid: string) => people.find((p) => p.id === pid)?.name ?? tr("org.confirm.aPerson");
  const agentName = (id: string) => confirm.agents.find((a) => a.id === id)?.name ?? tr("org.confirm.anAgent");
  const count = confirm.agents.length;
  const who = confirm.gains.length > 0 ? confirm.gains.map((g) => nameOf(g.personId)) : [];
  return (
    <div className="confirm-card" data-testid="org-confirm">
      {/* #298 [automapal-orcie-fe-3]: the alert is the words only; a live region around the buttons reads them out too. */}
      <div className="confirm-text" role="alert" data-testid="org-confirm-text">
        <p>{who.length > 0 ? tr(count === 1 ? "org.confirm.namedOne" : "org.confirm.namedMany", { count, names: who.join(tr("org.listSep")) })
          : tr(count === 1 ? "org.confirm.anyoneOne" : "org.confirm.anyoneMany", { count })} {tr("org.confirm.why")}</p>
        <ul className="org-confirm-list" data-testid="org-confirm-agents">{confirm.agents.map((a) => <li key={a.id}>{a.name}</li>)}</ul>
        {confirm.moves.length > 0 ? <p data-testid="org-confirm-moves">{tr("org.confirm.moves", { list: confirm.moves.map((m) => tr("org.confirm.move", { agent: agentName(m.id), person: nameOf(m.from) })).join(tr("org.moveSep")) })}</p> : null}
      </div>
      <div className="modal-actions">
        <button type="button" data-testid="org-confirm-no" onClick={onCancel} disabled={busy}>{tr("common.cancel")}</button>
        <button type="button" className="primary" data-testid="org-confirm-yes" onClick={onConfirm} disabled={busy}>{busy ? tr("org.saving") : tr("org.confirm.yes")}</button>
      </div>
    </div>
  );
}

function OrgForm({ agent, agents, people, ownerNames, onSave, onDone }: { agent: OrgChartAgent; agents: readonly OrgChartAgent[]; people: readonly OrgPerson[];
  ownerNames?: ReadonlyMap<string, string> | undefined; onSave: SaveOrg; onDone: () => void }) {
  const tr = useT();
  useReturnFocus();
  const mp = str(agent.org?.managerPerson);
  const was = { team: str(agent.org?.team), manager: mp ? `${PERSON}${mp}` : str(agent.org?.manager), responsibilities: str(agent.org?.responsibilities) };
  // D125 manager_confirm, then (D153) scope_confirm: `confirmAgents` keeps the first answer while the second is asked.
  const [confirm, setConfirm] = useState<{ view: ManagerConfirmView; change: Partial<AgentOrg> }
    | { scope: ScopeConfirmView; change: Partial<AgentOrg>; confirmAgents?: readonly string[] } | undefined>(undefined);
  const [team, setTeam] = useState(was.team);
  const [manager, setManager] = useState(was.manager);
  const [resp, setResp] = useState(was.responsibilities);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const first = useRef<HTMLSelectElement>(null);
  // #293 [automapal-orcie-fe-3]: Save and the confirm's buttons turn disabled or go while saving, which drops focus on <body>.
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(box);
  const below = reportsOf(agents, agent.id);
  const choices = agents.filter((a) => a.id !== agent.id && !below.has(a.id));
  const offerPeople = personManageable(agent) && people.length > 0;
  // Teams already in use, offered as suggestions so the same team is not typed three ways.
  const teams = [...new Set(agents.map((a) => str(a.org?.team).trim()).filter(Boolean))].sort();
  const tooLong = chars(team) > ORG_LIMITS.team || chars(resp) > ORG_LIMITS.responsibilities;
  const changed = team !== was.team || manager !== was.manager || resp !== was.responsibilities;
  const done = useRef(onDone); done.current = onDone;
  const busy = useRef(saving); busy.current = saving;
  // #324 [automapal-orcie-fe-2]: Escape with the manager confirm shown is its Cancel (focus back on Save); the whole dialog
  // closes only on the next one. A key something inside already handled (preventDefault) is left alone.
  const cancelConfirm = () => { setConfirm(undefined); focusAfter({ testid: "org-save" }); };
  const escConfirm = useRef<(() => void) | undefined>(undefined); escConfirm.current = confirm ? cancelConfirm : undefined;
  useEffect(() => {
    first.current?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || busy.current) return;
      e.preventDefault();
      if (escConfirm.current) escConfirm.current(); else done.current();
    };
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
    await save(change);
  }
  /** Saves, or shows the confirm a 409 asks for (again, with the new list, if the chart changed in between). */
  async function save(change: Partial<AgentOrg>, confirmAgents?: readonly string[], confirmScope?: readonly string[]) {
    setSaving(true); setError(undefined);
    try {
      await (confirmScope ? onSave(agent.id, change, confirmAgents, confirmScope) : confirmAgents ? onSave(agent.id, change, confirmAgents) : onSave(agent.id, change));
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "manager_confirm" && err.extra?.confirm) { setConfirm({ view: err.extra.confirm, change }); setSaving(false); focusAfter({ testid: "org-confirm-no" }); return; }
      const scope = scopeConfirmOfError(err);
      if (scope) { setConfirm({ scope, change, ...(confirmAgents ? { confirmAgents } : {}) }); setSaving(false); focusAfter({ testid: "scope-confirm-no" }); return; }
      setConfirm(undefined); setError(orgErrorText(err)); setSaving(false); focusAfter({ testid: "org-save" });
    }
  }
  async function confirmed() {
    if (!confirm || saving) return;
    if ("view" in confirm) await save(confirm.change, confirm.view.agents.map((a) => a.id));
    else await save(confirm.change, confirm.confirmAgents, scopeIds(confirm.scope));
  }
  // A counter shows only near the limit, so an empty field is not a row of "0/60"s.
  const count = (n: number, max: number, id: string) => n >= max * 0.8 ? <small className={n > max ? "count over" : "count"} id={id}>{n}/{max}</small> : null;
  const titleId = `org-title-${agent.id}`;
  // #324: each field is named by its label alone; the hint and the counter are its description (else the name changes per key).
  const fid = { manager: `${titleId}-manager`, managerHint: `${titleId}-manager-hint`, team: `${titleId}-team`, teamCount: `${titleId}-team-count`,
    resp: `${titleId}-resp`, respCount: `${titleId}-resp-count` };
  const teamCount = count(chars(team), ORG_LIMITS.team, fid.teamCount), respCount = count(chars(resp), ORG_LIMITS.responsibilities, fid.respCount);
  return (
    <div className="modal-backdrop" data-testid="org-dialog" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onDone(); }}>
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it is a column like the box (.modal-form). */}
      <div ref={box} className="modal org-modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby={titleId}>
      <form className="modal-form" data-testid="org-form" onSubmit={(e) => void submit(e)}>
        <div className="org-modal-head">
          <Avatar name={agent.name} />
          <div>
            <h2 id={titleId}>{agent.name}</h2>
            <p>{tr("org.form.lead")}</p>
          </div>
        </div>
        <div className="org-field">
          <label htmlFor={fid.manager}>{tr("org.form.reportsTo")}</label>
          <select ref={first} id={fid.manager} aria-describedby={fid.managerHint} data-testid="org-manager" value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">{tr("org.you")}</option>
            {offerPeople ? (
              <optgroup label={tr("org.form.people")}>{people.map((p) => <option key={p.id} value={`${PERSON}${p.id}`}>{p.name}</option>)}</optgroup>
            ) : null}
            {offerPeople ? <optgroup label={tr("org.form.agents")}>{choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>
              : choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <span className="field-hint" id={fid.managerHint}>{manager.startsWith(PERSON) ? tr("org.form.personHint") : tr("org.form.agentHint")}</span>
        </div>
        <div className="org-field">
          <label htmlFor={fid.team}>{tr("org.form.team")}</label>
          <input id={fid.team} aria-describedby={teamCount ? fid.teamCount : undefined} data-testid="org-team" value={team} onChange={(e) => setTeam(e.target.value)} placeholder={tr("org.form.teamPh")} list={teams.length > 0 ? `${titleId}-teams` : undefined} autoComplete="off" />
          {teams.length > 0 ? <datalist id={`${titleId}-teams`}>{teams.map((t) => <option key={t} value={t} />)}</datalist> : null}
          {teamCount}
        </div>
        <div className="org-field">
          <label htmlFor={fid.resp}>{tr("org.form.responsibilities")}</label>
          <textarea id={fid.resp} aria-describedby={respCount ? fid.respCount : undefined} data-testid="org-responsibilities" rows={3} value={resp} onChange={(e) => setResp(e.target.value)} placeholder={tr("org.form.responsibilitiesPh")} />
          {respCount}
        </div>
        {error ? <p className="error" role="alert" data-testid="org-error">{error}</p> : null}
        {confirm && "view" in confirm ? <ConfirmManagers confirm={confirm.view} people={people} busy={saving} onConfirm={() => void confirmed()} onCancel={cancelConfirm} /> : null}
        {confirm && "scope" in confirm ? <ScopeConfirm view={confirm.scope} nameOf={(pid) => ownerNames?.get(pid)} busy={saving} onConfirm={() => void confirmed()} onCancel={cancelConfirm} /> : null}
        {confirm ? null : <div className="modal-actions">
          <button type="button" data-testid="org-cancel" onClick={onDone} disabled={saving}>{tr("common.cancel")}</button>
          <button type="submit" className="primary" data-testid="org-save" disabled={tooLong || saving || !changed} title={!changed ? tr("org.form.unchanged") : undefined}>{saving ? tr("org.saving") : tr("org.save")}</button>
        </div>}
      </form>
      </div>
    </div>
  );
}

type MenuFor = (a: OrgChartAgent) => ReactNode;

function Node({ node, onOpen, onEdit, menuFor, parentTeam }: { node: OrgNode<OrgChartAgent>; parentTeam?: string | undefined; onOpen: (dmId: string) => void; onEdit?: ((id: string) => void) | undefined; menuFor?: MenuFor | undefined }) {
  const tr = useT();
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
            <span className="onode-text"><b>{a.name}</b><small>{tr("org.person.manages", { count: all })}</small></span>
          </span>
        </span>
        {node.children.length > 0 ? <ul>{node.children.map((c) => <Node key={c.agent.id} node={c} onOpen={onOpen} onEdit={onEdit} menuFor={menuFor} parentTeam={parentTeam} />)}</ul> : null}
      </li>
    );
  }
  const status = a.workingIn && a.workingIn.length > 0 ? "working" : uiStatus(a.status);
  // Owner #498: the team shows once, on the first card of it; reports in the same team don't repeat it under every name.
  const showTeam = node.team && node.team !== parentTeam;
  const sub = [a.profile?.role, showTeam ? tr("org.teamOf", { team: node.team }) : undefined].filter(Boolean).join(" · ");
  const resp = str(a.org?.responsibilities);
  const noDm = !a.dmId && !a.person;
  const nodeId = useId();
  return (
    <li>
      <span className="onode-card">
        {/* #279 nit [automapal-orcie-frontend]: an agent with no chat for you (a member's agent with no DM yet) says so and opens nothing. */}
        <button type="button" className="onode" data-testid="org-node" data-id={a.id} onClick={() => { if (!noDm) onOpen(a.dmId); }}
          aria-disabled={noDm || undefined} aria-describedby={noDm ? `${nodeId}-nodm` : undefined}
          title={resp || (noDm ? tr("org.noDm", { name: a.name }) : tr("org.openDm", { name: a.name }))}>
          <Avatar name={a.name} size="sm" status={status} />
          <span className="onode-text">
            <b>{a.name}</b>
            {sub ? <small>{sub}</small> : null}
            {/* PR 136 / #480 [automapal-orcie-fe-2]: an HR agent already named "HR" gets no second HR tag. */}
            {a.role === "hr" && !sameWord(a.name, tr("org.hr")) ? <span className="onode-tag" data-testid="org-tag">{tr("org.hr")}</span> : null}
            {noDm ? <small id={`${nodeId}-nodm`} data-testid="org-nodm">{tr("org.noDm", { name: a.name })}</small> : null}
          </span>
        </button>
        {onEdit || menuFor ? (
          <span className="onode-actions">
            {onEdit ? <button type="button" className="onode-edit" data-testid="org-edit" aria-label={tr("org.editLabel", { name: a.name })} onClick={() => onEdit(a.id)}>{tr("org.edit")}</button> : null}
            {menuFor ? menuFor(a) : null}
          </span>
        ) : null}
      </span>
      {node.children.length > 0 ? (
        <ul>{node.children.map((c) => <Node key={c.agent.id} node={c} onOpen={onOpen} onEdit={onEdit} menuFor={menuFor} parentTeam={node.team} />)}</ul>
      ) : null}
    </li>
  );
}

export function OrgChart({ agents, people = [], ownerNames, onOpen, onBack, onSave, menuFor, member = false }: {
  agents: readonly OrgChartAgent[]; onOpen: (dmId: string) => void; onBack?: () => void;
  /** D125, owner only: approved members, offered as managers and shown on the chart over the agents they manage. */
  people?: readonly OrgPerson[];
  /** D153, owner only: owners' names by person id, for who a scope_confirm says gains the agents. */
  ownerNames?: ReadonlyMap<string, string> | undefined;
  /** Owner only: save an agent's org fields. Without it the chart is read-only. */
  onSave?: SaveOrg | undefined;
  /** Owner only: the agent menu (U4) on each card. */
  menuFor?: MenuFor | undefined;
  /** #279 [automapal-orcie-frontend]: a member's chart, read-only: the agents that report to them (GET /api/org), worded for them. */
  member?: boolean;
}) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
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
    <section className="admin org-page" data-testid="org-chart" aria-label={tr("org.title")}>
      <h1 className="org-title" ref={titleRef} tabIndex={-1} data-testid="org-page-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("org.back")}>‹</button> : null}
        {tr("org.title")}
      </h1>
      <p className={agents.length === 0 ? "admin-note" : "admin-sub page-lead"} data-testid="org-sub">
        {agents.length === 0
          ? tr(member ? "org.memberNone" : "org.none")
          : member ? tr("org.memberLead") : onSave
            ? tr("org.leadOwner")
            : tr("org.lead")}
      </p>
      {target && onSave ? <OrgForm key={target.id} agent={target} agents={agents} people={people} ownerNames={ownerNames} onSave={onSave} onDone={() => setEditing(undefined)} /> : null}
      <div className="org">
        <ul>
          <li>
            <div className="onode onode-you" data-testid="org-you">
              <Avatar name={tr("org.you")} size="sm" />
              <span className="onode-text"><b>{tr("org.you")}</b><small>{tr("common.agents", { count: agents.length })}</small></span>
            </div>
            {roots.length > 0 ? <ul>{roots.map((n) => <Node key={n.agent.id} node={n} onOpen={onOpen} onEdit={onSave ? setEditing : undefined} menuFor={menuFor} />)}</ul> : null}
          </li>
        </ul>
      </div>
    </section>
  );
}
