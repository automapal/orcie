// D78: the choice of what a new member may do. It starts with nothing ticked (read only, no rooms); the owner ticks each
// room. D88: a room grant alone decides who an agent answers there, and a member may DM any agent, so there is no agent list. Used for approving a request and for an invite, so both ask the same way.
import { useId, useState } from "react";
import type { ApproveBody } from "./contract";
import { OrgTreeList, withPeople } from "./OrgTreeList";
import { useT } from "./i18n";
import { moveInChecklist } from "./checklistKeys";

/** D115: "owner" makes a co-owner, offered only to the first owner on an invite or a single-use link. */
export type GrantChoice = "viewer" | "member" | "owner";
type Named = { id: string; title?: string; name?: string };

export interface GrantsState { choice: GrantChoice; rooms: ReadonlySet<string>; agents: ReadonlySet<string> }
/** D116: the agents a member may DM. HR is never offered (the server refuses it). */
/** `org` (the manager) puts it in the org tree; HR and host agents are never in the list, so one under them sits at the top. */
export type GrantAgent = { id: string; name: string; org?: { manager?: unknown } | undefined };

/** `initial` is what is ticked first: read only for an approval, "read and send" for an invite (the owner invites someone to talk). Rooms always start empty. */
/** D116: the agents a member may be let DM: workers only, never HR or a host agent (D114: it runs as the owner on the Mac). */
export const grantableAgents = (all: readonly { id: string; name: string; role?: string; providerId?: string; host?: unknown; org?: { manager?: unknown } | undefined }[]): GrantAgent[] =>
  all.filter((a) => a.role !== "hr" && a.providerId !== "host" && a.host === undefined).map((a) => ({ id: a.id, name: a.name, ...(a.org ? { org: { manager: a.org.manager } } : {}) }));

export function useGrants(initial: GrantChoice = "viewer", from?: { choice: GrantChoice; rooms: readonly string[]; agents?: readonly string[] }, opts: { agents?: boolean } = {}): { state: GrantsState; set: (s: GrantsState) => void; body: () => ApproveBody } {
  const [state, set] = useState<GrantsState>({ choice: from?.choice ?? initial, rooms: new Set(from?.rooms ?? []), agents: new Set(from?.agents ?? []) });
  // An owner's reach is not a grant list: no rooms or canSend go with it (the server refuses them).
  // D116: `agents` goes only where the picker offers agents; left out, the server keeps what was granted.
  const body = (): ApproveBody => (state.choice === "owner" ? { role: "owner", rooms: [] }
    : { role: state.choice, ...(state.choice === "member" ? { canSend: true } : {}), rooms: [...state.rooms], ...(opts.agents ? { agents: [...state.agents] } : {}) });
  return { state, set, body };
}

const toggle = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

/** Picker a11y [automapal-orcie-fe]: `busy` (the approval or invite is being sent) leaves every choice focusable but
 * aria-disabled, and ignores changes until it settles. The room and agent lists answer the arrow keys (see checklistKeys). */
export function GrantsPicker({ name, rooms, state, onChange: change, allowOwner = false, agents, busy = false, errorId }: {
  name: string;
  /** #251 [automapal-orcie-fe]: the id of the caller's message saying the save failed, while it shows; every choice is described by it. */
  errorId?: string | undefined;
  /** The choice is on its way to the server: nothing here changes until it lands or fails. */
  busy?: boolean;
  /** D116: agents to offer for a DM; leave out to offer none. */
  agents?: readonly GrantAgent[] | undefined;
  /** D115: offer "Co-owner" (the first owner, on an invite or a link). */
  allowOwner?: boolean;
  rooms: readonly { id: string; title: string }[];
  state: GrantsState;
  onChange: (s: GrantsState) => void;
}) {
  const tr = useT();
  const nothing = state.rooms.size === 0;
  const onChange = (s: GrantsState) => { if (!busy) change(s); };
  const off = busy || undefined;
  // #251 [automapal-orcie-fe]: each room and agent box is described by what ticking it grants (read, or read and post, as the
  // role chosen says; or a DM), then by a failed save while one shows. Hidden text still counts for aria-describedby.
  const uid = useId();
  const roomWhatId = `${uid}-room`, agentWhatId = `${uid}-agent`;
  const describe = (what: string) => [what, errorId].filter(Boolean).join(" ");
  const roleDesc = errorId || undefined;
  // Board #232 [automapal-orcie-fe-4]: the warning a choice brings up (co-owner, or agents ticked) is said when it shows: an
  // always-mounted status holds it, and the visible copy is hidden from screen readers so it isn't read twice.
  const warning = state.choice === "owner" ? tr("grants.ownerNote") : agents && state.agents.size > 0 ? tr(state.agents.size === 1 ? "grants.agentNote.one" : "grants.agentNote.many") : "";
  return (
    <>
      <fieldset>
        <legend>{tr("grants.legend.role")}</legend>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-viewer" checked={state.choice === "viewer"} aria-disabled={off} aria-describedby={roleDesc} onChange={() => onChange({ ...state, choice: "viewer" })} /> {tr("grants.role.viewer")}</label>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-member" checked={state.choice === "member"} aria-disabled={off} aria-describedby={roleDesc} onChange={() => onChange({ ...state, choice: "member" })} /> {tr("grants.role.member")}</label>
        {allowOwner ? <label><input type="radio" name={`role-${name}`} data-testid="access-role-owner" checked={state.choice === "owner"} aria-disabled={off} aria-describedby={roleDesc} onChange={() => onChange({ ...state, choice: "owner" })} /> {tr("grants.role.owner")}</label> : null}
      </fieldset>
      {state.choice === "owner" ? <p className="req-meta warn" aria-hidden="true" data-testid="access-owner-note">{tr("grants.ownerNote")}</p> : <>
      <fieldset onKeyDown={moveInChecklist}>
        <legend>{tr("grants.legend.rooms")}</legend>
        <span hidden id={roomWhatId}>{tr(state.choice === "member" ? "grants.room.what.member" : "grants.room.what.viewer")}</span>
        {rooms.length === 0 ? <p className="admin-sub">{tr("grants.noRooms")}</p> : rooms.map((c) => (
          <label key={c.id}><input type="checkbox" data-testid="access-room" checked={state.rooms.has(c.id)} aria-disabled={off} aria-describedby={describe(roomWhatId)} onChange={() => onChange({ ...state, rooms: toggle(state.rooms, c.id) })} /> {c.title}</label>
        ))}
      </fieldset>
      {agents ? (
        <fieldset onKeyDown={moveInChecklist}>
          <legend>{tr("grants.legend.agents")}</legend>
          <span hidden id={agentWhatId}>{tr("grants.agent.what")}</span>
          {agents.length === 0 ? <p className="admin-sub">{tr("grants.noAgents")}</p> : (
            // Owner request: agents in the org chart's order, each one's reports indented under it, with a fold per manager.
            <OrgTreeList items={withPeople(agents)} scope="grants" keepOpen={state.agents} renderItem={(it) => it.kind === "agent" ? (
              <label><input type="checkbox" data-testid="access-agent" checked={state.agents.has(it.id)} aria-disabled={off} aria-describedby={describe(agentWhatId)} onChange={() => onChange({ ...state, agents: toggle(state.agents, it.id) })} /> {it.name}</label>
            ) : <span>{it.name}</span>} />
          )}
          {state.agents.size > 0 ? <p className="req-meta warn" aria-hidden="true" data-testid="access-agent-note">{tr(state.agents.size === 1 ? "grants.agentNote.one" : "grants.agentNote.many")}</p> : null}
        </fieldset>
      ) : null}
      {nothing && state.agents.size === 0 ? <p className="req-meta" data-testid="access-nothing">{tr("grants.nothing")}</p> : null}
      </>}
      <span className="sr-only" role="status" data-testid="access-warning-live">{warning}</span>
    </>
  );
}
export type { Named };
