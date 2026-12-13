// D78: the choice of what a new member may do. It starts with nothing ticked (read only, no rooms); the owner ticks each
// room. D88: a room grant alone decides who an agent answers there, and a member may DM any agent, so there is no agent list. Used for approving a request and for an invite, so both ask the same way.
import { useState } from "react";
import type { ApproveBody } from "./contract";

/** D115: "owner" makes a co-owner, offered only to the first owner on an invite or a single-use link. */
export type GrantChoice = "viewer" | "member" | "owner";
type Named = { id: string; title?: string; name?: string };

export interface GrantsState { choice: GrantChoice; rooms: ReadonlySet<string> }

/** `initial` is what is ticked first: read only for an approval, "read and send" for an invite (the owner invites someone to talk). Rooms always start empty. */
export function useGrants(initial: GrantChoice = "viewer", from?: { choice: GrantChoice; rooms: readonly string[] }): { state: GrantsState; set: (s: GrantsState) => void; body: () => ApproveBody } {
  const [state, set] = useState<GrantsState>({ choice: from?.choice ?? initial, rooms: new Set(from?.rooms ?? []) });
  // An owner's reach is not a grant list: no rooms or canSend go with it (the server refuses them).
  const body = (): ApproveBody => (state.choice === "owner" ? { role: "owner", rooms: [] } : { role: state.choice, ...(state.choice === "member" ? { canSend: true } : {}), rooms: [...state.rooms] });
  return { state, set, body };
}

const toggle = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

export function GrantsPicker({ name, rooms, state, onChange, allowOwner = false }: {
  name: string;
  /** D115: offer "Co-owner" (the first owner, on an invite or a link). */
  allowOwner?: boolean;
  rooms: readonly { id: string; title: string }[];
  state: GrantsState;
  onChange: (s: GrantsState) => void;
}) {
  const nothing = state.rooms.size === 0;
  return (
    <>
      <fieldset>
        <legend>What they can do</legend>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-viewer" checked={state.choice === "viewer"} onChange={() => onChange({ ...state, choice: "viewer" })} /> Read only</label>
        <label><input type="radio" name={`role-${name}`} data-testid="access-role-member" checked={state.choice === "member"} onChange={() => onChange({ ...state, choice: "member" })} /> Read and send messages</label>
        {allowOwner ? <label><input type="radio" name={`role-${name}`} data-testid="access-role-owner" checked={state.choice === "owner"} onChange={() => onChange({ ...state, choice: "owner" })} /> Co-owner: runs this Orcie with you (not your vault, cloud name, relaxed mode, host agents or other owners)</label> : null}
      </fieldset>
      {state.choice === "owner" ? <p className="req-meta warn" data-testid="access-owner-note">A co-owner sees every room, hires and lays off agents, and answers approvals. They must set up an authenticator before they get in, on every address. Only invite someone you trust with this Orcie.</p> : <>
      <fieldset>
        <legend>Rooms they can see</legend>
        {rooms.length === 0 ? <p className="admin-sub">No rooms yet.</p> : rooms.map((c) => (
          <label key={c.id}><input type="checkbox" data-testid="access-room" checked={state.rooms.has(c.id)} onChange={() => onChange({ ...state, rooms: toggle(state.rooms, c.id) })} /> {c.title}</label>
        ))}
      </fieldset>
      {nothing ? <p className="req-meta" data-testid="access-nothing">Nothing is ticked, so they can sign in but see nothing.</p> : null}
      </>}
    </>
  );
}
export type { Named };
