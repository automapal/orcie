// D78: the choice of what a new member may do. It starts with nothing ticked (read only, no rooms, no agents); the owner ticks each
// room and agent. Used for approving a request and for an invite, so both ask the same way.
import { useState } from "react";
import type { ApproveBody } from "./contract";

export type GrantChoice = "viewer" | "member";
type Named = { id: string; title?: string; name?: string };

export interface GrantsState { choice: GrantChoice; rooms: ReadonlySet<string>; agents: ReadonlySet<string> }

/** `initial` is what is ticked first: read only for an approval, "read and send" for an invite (the owner invites someone to talk). Rooms and agents always start empty. */
export function useGrants(initial: GrantChoice = "viewer", from?: { choice: GrantChoice; rooms: readonly string[]; agents: readonly string[] }): { state: GrantsState; set: (s: GrantsState) => void; body: () => ApproveBody } {
  const [state, set] = useState<GrantsState>({ choice: from?.choice ?? initial, rooms: new Set(from?.rooms ?? []), agents: new Set(from?.agents ?? []) });
  const body = (): ApproveBody => ({ role: state.choice, ...(state.choice === "member" ? { canSend: true } : {}), rooms: [...state.rooms], agents: [...state.agents] });
  return { state, set, body };
}

const toggle = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

export function GrantsPicker({ name, rooms, agents, state, onChange }: {
  name: string;
  /** `agentIds`: the agents in the room, ticked along with it (the owner can untick them). */
  rooms: readonly { id: string; title: string; agentIds?: readonly string[] }[];
  agents: readonly { id: string; name: string }[];
  state: GrantsState;
  onChange: (s: GrantsState) => void;
}) {
  const nothing = state.rooms.size === 0 && state.agents.size === 0;
  const tickRoom = (c: { id: string; agentIds?: readonly string[] }) => {
    const on = !state.rooms.has(c.id);
    onChange({ ...state, rooms: toggle(state.rooms, c.id), agents: on ? new Set([...state.agents, ...(c.agentIds ?? [])]) : state.agents });
  };
  // A ticked room whose agents are all unticked wakes nobody for them: say so.
  const silent = rooms.filter((c) => state.rooms.has(c.id) && (c.agentIds ?? []).length > 0 && (c.agentIds ?? []).every((a) => !state.agents.has(a)));
  return (
    <>
      <fieldset>
        <legend>What they can do</legend>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-viewer" checked={state.choice === "viewer"} onChange={() => onChange({ ...state, choice: "viewer" })} /> Read only</label>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-member" checked={state.choice === "member"} onChange={() => onChange({ ...state, choice: "member" })} /> Read and send messages</label>
      </fieldset>
      <fieldset>
        <legend>Rooms they can see</legend>
        {rooms.length === 0 ? <p className="admin-sub">No rooms yet.</p> : rooms.map((c) => (
          <label key={c.id}><input type="checkbox" data-testid="access-room" checked={state.rooms.has(c.id)} onChange={() => tickRoom(c)} /> {c.title}</label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Agents they can talk to</legend>
        {agents.length === 0 ? <p className="admin-sub">No agents yet.</p> : agents.map((a) => (
          <label key={a.id}><input type="checkbox" data-testid="access-agent" checked={state.agents.has(a.id)} onChange={() => onChange({ ...state, agents: toggle(state.agents, a.id) })} /> {a.name}</label>
        ))}
      </fieldset>
      {silent.map((c) => <p key={c.id} className="req-meta" data-testid="access-silent-room">Agents in {c.title} won't answer them unless you tick them.</p>)}
      {nothing ? <p className="req-meta" data-testid="access-nothing">Nothing is ticked, so they can sign in but see nothing.</p> : null}
    </>
  );
}
export type { Named };
